import type { PoolClient } from 'pg';
import { check, type Actor } from './common';
import { approvalJoins, approvalState } from './approval-progress';

export async function approvalDispatch(
  db: PoolClient,
  actor: Actor,
  params: URLSearchParams,
) {
  check(actor.role === 'owner', 403, 'OWNER_REQUIRED');
  const state = params.get('state') ?? 'ALL';
  const page = Number(params.get('page') ?? 1);
  check(
    ['ALL', 'QUEUED', 'SENDING', 'VERIFYING', 'EXPIRED'].includes(state) &&
      Number.isSafeInteger(page) &&
      page > 0,
    400,
    'INVALID_DISPATCH_FILTER',
  );
  const result = await db.query(
    `WITH outstanding AS (
       SELECT c.id,c.source_id,c.revision,coalesce(c.data #>> '{intake,problem}',c.data #>> '{plan,goal}') AS goal,
         ${approvalState} AS state, requested.occurred_at AS requested_at,requested.delivered_at AS notified_at,
         greatest(0,floor(extract(epoch FROM now()-requested.occurred_at))) AS age
       FROM cases c ${approvalJoins}
       LEFT JOIN LATERAL (
         SELECT h.occurred_at,h.delivered_at FROM history h
         WHERE (h.tenant_id,h.case_id)=(c.tenant_id,c.id) AND h.kind='ApprovalRequested'
           AND h.detail->>'decision_id'=d.id::text ORDER BY h.version LIMIT 1
       ) requested ON true
       WHERE c.tenant_id=$1 AND c.project=$2 AND c.stage='AWAITING_DECISION'
         AND c.data->>'active'='true' AND (a.status IS DISTINCT FROM 'CONFIRMED' OR d.instance IS NULL)
     ), counts AS (
       SELECT coalesce(state,'ALL') AS state,count(*)::int AS count
       FROM outstanding GROUP BY GROUPING SETS ((),(state))
     ), paging AS (
       SELECT greatest(1,ceil(coalesce((SELECT count FROM counts WHERE state=$3),0)::numeric / 12)::int) AS pages
     ), selected AS (
       SELECT id,source_id,revision,goal,state,requested_at,notified_at,
         CASE WHEN requested_at IS NOT NULL THEN age END AS elapsed_seconds
       FROM outstanding WHERE $3='ALL' OR state=$3
       ORDER BY requested_at NULLS LAST,id LIMIT 12
       OFFSET (SELECT (least(pages,$4::numeric)-1)::bigint * 12 FROM paging)
     )
     SELECT pages,least(pages,$4::numeric)::int AS page,now() AS as_of,
       (SELECT json_object_agg(state,count) FROM counts) AS counts,
       coalesce((SELECT json_agg(s ORDER BY requested_at NULLS LAST,id) FROM selected s),'[]') AS items
     FROM paging`,
    [actor.tenant, actor.project, state, page],
  );
  return result.rows[0];
}
