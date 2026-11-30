import type { PoolClient } from 'pg';
import { check, type Actor } from './common';

export async function intakeResponses(
  db: PoolClient,
  actor: Actor,
  query: URLSearchParams,
) {
  check(actor.role === 'owner', 403, 'OWNER_REQUIRED');
  const group = query.get('group') ?? 'pending';
  const page = Number(query.get('page') ?? 1);
  check(
    ['pending', 'answered'].includes(group) &&
      Number.isSafeInteger(page) &&
      page >= 1,
    400,
    'INVALID_RESPONSE_FILTER',
  );

  // The first assessment by event version is stable across supplements and handoffs.
  // Compute the totals and page from one snapshot, including already closed responses.
  const { rows } = await db.query(
    `WITH intakes AS (
       SELECT c.id, c.source_id, c.data #>> '{intake,problem}' AS problem,
         c.data->>'intake_owner' AS intake_owner, submitted.occurred_at AS submitted_at,
         first_reply.occurred_at AS answered_at,
         greatest(0,extract(epoch FROM (coalesce(first_reply.occurred_at,now()) - submitted.occurred_at))) AS seconds
       FROM cases c
       JOIN history submitted ON (submitted.tenant_id,submitted.case_id)=(c.tenant_id,c.id)
         AND submitted.version=1 AND submitted.kind='CaseCreated'
       LEFT JOIN LATERAL (
         SELECT occurred_at FROM history h WHERE (h.tenant_id,h.case_id)=(c.tenant_id,c.id)
           AND h.kind='IntakeAssessed' ORDER BY h.version LIMIT 1
       ) first_reply ON true
       WHERE c.tenant_id=$1 AND c.project=$2 AND c.source_system='employee-intake' AND c.data ? 'intake'
         AND (first_reply.occurred_at IS NOT NULL OR (c.stage='INTAKE_REVIEW' AND c.data->>'active'='true'))
     ), totals AS (
       SELECT count(*) FILTER (WHERE answered_at IS NULL)::int AS pending,
         count(answered_at)::int AS answered,
         percentile_cont(0.5) WITHIN GROUP (ORDER BY seconds) FILTER (WHERE answered_at IS NOT NULL) AS median_seconds
       FROM intakes
     ), paging AS (
       SELECT *, greatest(1,ceil((CASE WHEN $3='pending' THEN pending ELSE answered END)::numeric/12)::int) AS pages
       FROM totals
     ), selected AS (
       SELECT id,source_id,problem,intake_owner,submitted_at,answered_at, floor(seconds) AS elapsed_seconds
       FROM intakes WHERE (answered_at IS NULL)=($3='pending')
       ORDER BY CASE WHEN $3='pending' THEN submitted_at END ASC, answered_at DESC, id
       LIMIT 12 OFFSET (SELECT (least($4::numeric,pages)-1)::bigint * 12 FROM paging)
     )
     SELECT pending, answered, median_seconds, pages, least($4::numeric,pages)::int AS page, now() AS as_of,
       coalesce((SELECT json_agg(s ORDER BY CASE WHEN $3='pending' THEN submitted_at END ASC, answered_at DESC, id) FROM selected s),'[]') AS items
     FROM paging`,
    [actor.tenant, actor.project, group, page],
  );
  return rows[0];
}
