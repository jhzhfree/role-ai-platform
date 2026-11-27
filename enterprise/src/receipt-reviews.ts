import type { PoolClient } from 'pg';
import {
  check,
  event,
  str,
  uuid,
  type Actor,
  type Data,
  type Row,
} from './common';

const needsLookup = `(a.status='UNKNOWN' OR
  (a.status='DISPATCHING' AND a.deadline <= statement_timestamp()))`;

// A claim or a lookup belongs to the original external action across plan revisions.
const reviewEvents = `
  LEFT JOIN LATERAL (
    SELECT kind, actor, occurred_at, detail FROM history h
    WHERE (h.tenant_id,h.case_id)=(a.tenant_id,a.case_id)
      AND h.detail->>'action'=a.id::text AND kind IN ('ReceiptClaimed','ReceiptReleased')
    ORDER BY version DESC LIMIT 1
  ) claim ON true
  LEFT JOIN LATERAL (
    SELECT actor, occurred_at, detail FROM history h
    WHERE (h.tenant_id,h.case_id)=(a.tenant_id,a.case_id)
      AND h.detail->>'action'=a.id::text AND kind IN ('ReceiptLookupRequested','ReceiptLookupFinished')
    ORDER BY version DESC LIMIT 1
  ) lookup ON true`;
const reviewFields = `
  a.id AS action_id,a.kind,a.target,a.revision,a.status,
  CASE WHEN claim.kind='ReceiptClaimed' THEN claim.actor END AS assignee,
  claim.detail->>'note' AS note,lookup.detail->>'result' AS lookup_result,
  lookup.detail->>'request_id' AS request_id, lookup.occurred_at AS checked_at`;

export async function receiptQueue(
  db: PoolClient,
  project: string,
  query: URLSearchParams,
) {
  const search = (query.get('q') ?? '').trim();
  const offset = Number(query.get('offset') ?? 0);
  check(
    search.length <= 200 &&
      Number.isSafeInteger(offset) &&
      offset >= 0 &&
      offset <= 2147483647,
    400,
    'INVALID_QUEUE_QUERY',
  );
  const limit = 30;
  const result = await db.query(
    `SELECT ${reviewFields},c.id AS case_id,c.source_id,
      c.data->'plan'->>'goal' AS goal,c.version,a.deadline
    FROM cases c JOIN actions a ON (a.tenant_id,a.case_id)=(c.tenant_id,c.id)
    ${reviewEvents}
    WHERE c.project=$1 AND ${needsLookup}
      AND ($2='' OR strpos(lower(concat_ws(' ',c.source_id,c.data->'plan'->>'goal',a.id::text,a.target)),lower($2))>0)
    ORDER BY a.deadline ASC NULLS LAST,a.id LIMIT $3 OFFSET $4`,
    [project, search, limit + 1, offset],
  );
  return {
    items: result.rows.slice(0, limit),
    next_offset: result.rows.length > limit ? offset + limit : null,
  };
}

export async function caseReviews(db: PoolClient, caseId: string) {
  return (
    await db.query(
      `SELECT ${reviewFields} FROM actions a ${reviewEvents}
    WHERE a.case_id=$1 AND ${needsLookup} ORDER BY a.deadline,a.id`,
      [caseId],
    )
  ).rows;
}

export async function handleReceipt(
  db: PoolClient,
  c: Row,
  actor: Actor,
  b: Data,
) {
  const review = (await caseReviews(db, c.id)).find(
    (r) => r.action_id === b.action_id,
  );
  check(review, 409, 'RECEIPT_NO_LONGER_PENDING');
  const action = review.action_id;
  if (b.operation === 'claim') {
    check(!review.assignee, 409, 'RECEIPT_ALREADY_CLAIMED');
    await event(db, c, 'ReceiptClaimed', actor.id, {
      action,
      note: str(b.note, 'NOTE', 500),
    });
    return;
  }
  check(review.assignee === actor.id, 409, 'RECEIPT_CLAIM_REQUIRED');
  if (b.operation === 'release') {
    await event(db, c, 'ReceiptReleased', actor.id, {
      action,
      note: str(b.note, 'NOTE', 500),
    });
    return;
  }
  check(b.operation === 'lookup', 400, 'INVALID_REVIEW_OPERATION');
  check(review.lookup_result !== 'PENDING', 409, 'LOOKUP_ALREADY_PENDING');
  await event(db, c, 'ReceiptLookupRequested', actor.id, {
    action,
    request_id: uuid(),
    result: 'PENDING',
  });
}

export async function pendingLookup(
  db: PoolClient,
  caseId: string,
  action: string,
): Promise<string | undefined> {
  const r = await db.query(
    `SELECT detail FROM history WHERE case_id=$1 AND detail->>'action'=$2
    AND kind IN ('ReceiptLookupRequested','ReceiptLookupFinished') ORDER BY version DESC LIMIT 1`,
    [caseId, action],
  );
  const last = r.rows[0]?.detail;
  return last?.result === 'PENDING' ? last.request_id : undefined;
}

export async function finishLookup(
  db: PoolClient,
  c: Row,
  action: string,
  result: string,
  started?: string,
) {
  const pending = await pendingLookup(db, c.id, action);
  if (!pending) return;
  // A confirmed receipt settles any active inquiry. An older, inconclusive read cannot settle a newer request.
  if (
    !['CONFIRMED', 'FAILED_NO_EFFECT'].includes(result) &&
    pending !== started
  )
    return;
  await event(db, c, 'ReceiptLookupFinished', 'connector-worker', {
    action,
    request_id: pending,
    result,
  });
}
