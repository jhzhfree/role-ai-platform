import type { PoolClient } from 'pg';
import { check, type Actor } from './common';
import { CHANGE } from './packs';
import { reworkReasons, isReworkReason } from './rework-reasons';

export async function reworkReport(
  db: PoolClient,
  actor: Actor,
  query: URLSearchParams,
) {
  check(actor.role === 'owner', 403, 'OWNER_REQUIRED');
  const reason = query.get('reason') ?? 'ALL';
  const page = Number(query.get('page') ?? 1);
  check(
    (['ALL', 'CI', 'UNCLASSIFIED'].includes(reason) ||
      isReworkReason(reason)) &&
      Number.isSafeInteger(page) &&
      page > 0,
    400,
    'INVALID_REWORK_FILTER',
  );
  // Use the immutable event's plan revision and item, including after the case has been revised.
  const { rows } = await db.query(
    `WITH events AS (
       SELECT c.id AS case_id,c.source_id,h.version,h.occurred_at,
         CASE WHEN h.kind='IndependentCIObserved' THEN 'CI'
              WHEN h.detail->>'rework_reason'=ANY($4::text[]) THEN h.detail->>'rework_reason'
              ELSE 'UNCLASSIFIED' END AS reason,
         h.detail->>'plan_revision' AS plan_revision,h.detail->>'round' AS round,
         CASE WHEN h.kind='HumanAcceptance' THEN nullif(h.detail->>'criterion_id','') END AS criterion_id
       FROM cases c JOIN history h ON (h.tenant_id,h.case_id)=(c.tenant_id,c.id)
       WHERE c.tenant_id=$1 AND c.project=$2 AND c.pack=$3
         AND ((h.kind='IndependentCIObserved' AND h.detail->>'outcome'='REWORK')
           OR (h.kind='HumanAcceptance' AND h.detail->>'outcome'='RETURNED'))
     ), counts AS (
       SELECT coalesce(reason,'ALL') AS reason, count(*)::int AS returns,
         count(DISTINCT case_id)::int AS cases,
         count(DISTINCT (case_id,plan_revision,criterion_id))
           FILTER (WHERE criterion_id IS NOT NULL AND plan_revision IS NOT NULL)::int AS criteria
       FROM events GROUP BY GROUPING SETS ((),(reason))
     ), paging AS (
       SELECT greatest(1,ceil(coalesce((SELECT returns FROM counts WHERE reason=$5),0)::numeric / 12)::int) AS pages
     ), selected AS (
       SELECT * FROM events WHERE $5='ALL' OR reason=$5
       ORDER BY occurred_at DESC,case_id,version DESC
       LIMIT 12 OFFSET (SELECT (least(pages,$6::numeric)-1)::bigint * 12 FROM paging)
     )
     SELECT pages,least(pages,$6::numeric)::int AS page,
       (SELECT json_agg(c ORDER BY (reason='ALL') DESC,returns DESC,reason) FROM counts c) AS counts,
       coalesce((SELECT json_agg(s ORDER BY occurred_at DESC,case_id,version DESC) FROM selected s),'[]') AS items
     FROM paging`,
    [
      actor.tenant,
      actor.project,
      CHANGE,
      Object.keys(reworkReasons),
      reason,
      page,
    ],
  );
  return rows[0];
}
