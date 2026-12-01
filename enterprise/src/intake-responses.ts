import type { PoolClient } from 'pg';
import { check, type Actor } from './common';

// Allowlisted group names match count columns; filters and ordering are fixed per group.
const groups = {
  pending: { filter: 'answered_at IS NULL', order: 'submitted_at ASC' },
  answered: { filter: 'answered_at IS NOT NULL', order: 'answered_at DESC' },
  awaiting_supplement: {
    filter: 'waiting_for_supplement',
    order: 'supplement_requested_at ASC',
  },
} as const;

export async function intakeResponses(
  db: PoolClient,
  actor: Actor,
  query: URLSearchParams,
) {
  check(actor.role === 'owner', 403, 'OWNER_REQUIRED');
  const group = query.get('group') ?? 'pending';
  const page = Number(query.get('page') ?? 1);
  check(
    Object.hasOwn(groups, group) && Number.isSafeInteger(page) && page >= 1,
    400,
    'INVALID_RESPONSE_FILTER',
  );

  const { filter, order } = groups[group as keyof typeof groups];
  // The first assessment by event version is stable across supplements and handoffs.
  // Compute the totals and page from one snapshot, including already closed responses.
  const { rows } = await db.query(
    `WITH intakes AS (
       SELECT c.id, c.source_id, c.data #>> '{intake,problem}' AS problem,
         c.data->>'intake_owner' AS intake_owner, submitted.occurred_at AS submitted_at,
         r.answered_at, r.supplement_rounds, r.supplements_received, r.supplement_requested_at,
         (c.stage='INTAKE_SUPPLEMENT' AND c.data->>'active'='true' AND r.supplement_requested_at IS NOT NULL) AS waiting_for_supplement,
         greatest(0,extract(epoch FROM (coalesce(r.answered_at,now()) - submitted.occurred_at))) AS seconds
       FROM cases c
       JOIN history submitted ON (submitted.tenant_id,submitted.case_id)=(c.tenant_id,c.id)
         AND submitted.version=1 AND submitted.kind='CaseCreated'
       LEFT JOIN LATERAL (
         SELECT (array_agg(h.occurred_at ORDER BY h.version) FILTER (WHERE h.kind='IntakeAssessed'))[1] AS answered_at,
           count(*) FILTER (WHERE h.kind='IntakeAssessed' AND h.detail->>'outcome'='SUPPLEMENT')::int AS supplement_rounds,
           count(*) FILTER (WHERE h.kind='IntakeSupplemented')::int AS supplements_received,
           (array_agg(h.occurred_at ORDER BY h.version DESC)
             FILTER (WHERE h.kind='IntakeAssessed' AND h.detail->>'outcome'='SUPPLEMENT'))[1] AS supplement_requested_at
         FROM history h WHERE (h.tenant_id,h.case_id)=(c.tenant_id,c.id)
           AND h.kind IN ('IntakeAssessed','IntakeSupplemented')
       ) r ON true
       WHERE c.tenant_id=$1 AND c.project=$2 AND c.source_system='employee-intake' AND c.data ? 'intake'
         AND (r.answered_at IS NOT NULL OR (c.stage='INTAKE_REVIEW' AND c.data->>'active'='true'))
     ), totals AS (
       SELECT count(*) FILTER (WHERE answered_at IS NULL)::int AS pending,
         count(answered_at)::int AS answered,
         count(*) FILTER (WHERE waiting_for_supplement)::int AS awaiting_supplement,
         percentile_cont(0.5) WITHIN GROUP (ORDER BY seconds) FILTER (WHERE answered_at IS NOT NULL) AS median_seconds
       FROM intakes
     ), paging AS (
       SELECT *, greatest(1,ceil(${group}::numeric/12)::int) AS pages
       FROM totals
     ), selected AS (
       SELECT id,source_id,problem,intake_owner,submitted_at,answered_at, floor(seconds) AS elapsed_seconds,
         supplement_rounds,supplements_received,supplement_requested_at,
         CASE WHEN waiting_for_supplement THEN greatest(0,floor(extract(epoch FROM now()-supplement_requested_at))) END AS supplement_wait_seconds
       FROM intakes WHERE ${filter}
       ORDER BY ${order}, id
       LIMIT 12 OFFSET (SELECT (least($3::numeric,pages)-1)::bigint * 12 FROM paging)
     )
     SELECT pending, answered, awaiting_supplement, median_seconds, pages, least($3::numeric,pages)::int AS page, now() AS as_of,
       coalesce((SELECT json_agg(s ORDER BY ${order}, id) FROM selected s),'[]') AS items
     FROM paging`,
    [actor.tenant, actor.project, page],
  );
  return rows[0];
}
