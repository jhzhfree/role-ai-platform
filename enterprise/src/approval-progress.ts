import type { PoolClient } from 'pg';
import type { Row } from './common';

// Read only the current revision. Both list and detail use the same public projection.
export const approvalJoins = `
  LEFT JOIN approvals d ON c.stage='AWAITING_DECISION'
    AND (d.tenant_id,d.case_id,d.revision)=(c.tenant_id,c.id,c.revision)
  LEFT JOIN actions a ON (a.tenant_id,a.case_id,a.revision)=(d.tenant_id,d.case_id,d.revision)
    AND a.kind='oa.request' AND a.slot='oa/' || d.revision`;
export const approvalState = `CASE
  WHEN c.stage <> 'AWAITING_DECISION' THEN NULL
  WHEN a.status='UNKNOWN' OR (a.status='DISPATCHING' AND a.deadline <= now()) THEN 'VERIFYING'
  WHEN (d.snapshot->>'valid_until')::timestamptz <= now() THEN 'EXPIRED'
  WHEN a.status='CONFIRMED' AND d.instance IS NOT NULL THEN 'DELIVERED'
  WHEN a.status='PREPARED' THEN 'QUEUED'
  WHEN a.status='DISPATCHING' AND a.deadline > now() THEN 'SENDING'
  ELSE 'VERIFYING' END`;

export async function approvalProgress(db: PoolClient, c: Row) {
  if (c.stage !== 'AWAITING_DECISION') return null;
  const r = await db.query(
    `SELECT ${approvalState} AS state FROM cases c ${approvalJoins}
    WHERE c.tenant_id=$1 AND c.id=$2`,
    [c.tenant_id, c.id],
  );
  return r.rows[0]?.state ?? null;
}
