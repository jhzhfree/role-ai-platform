import type { PoolClient } from 'pg';
import { check, type Actor } from './common';
import { CHANGE, EXPENSE } from './packs';
import { approvalJoins, approvalState } from './approval-progress';

const fields = `c.id,c.pack,c.source_id,c.stage,c.revision,c.version,c.updated_at,
  c.data #>> '{delivery,status}' AS delivery_status,
  COALESCE(c.data #>> '{intake,problem}', c.data #>> '{plan,goal}') AS goal,
  ${approvalState} AS approval_progress`;

const scope = `FROM cases c ${approvalJoins}
  WHERE c.project=$1 AND ($2::text='owner'
    OR ($2='finance' AND c.pack='${EXPENSE}')
    OR ($2='requester' AND c.data #>> '{intake,requester}'=$3))`;

// This is a routing hint. Each command still checks the current case and authority.
const action = `CASE
  WHEN c.data->>'active' IS DISTINCT FROM 'true' THEN NULL
  WHEN $2='requester' AND c.stage='INTAKE_SUPPLEMENT' THEN '补充材料'
  WHEN $2='finance' AND c.stage='AWAITING_ACCEPTANCE' THEN '复核费用'
  WHEN $2<>'owner' THEN NULL
  WHEN c.data->>'intake_owner' <> $3 THEN NULL
  WHEN c.stage='INTAKE_REVIEW' THEN '评估需求'
  WHEN c.stage='INTAKE_PLANNING' THEN '编制立项方案'
  WHEN c.stage='RECEIVED' THEN '确认办理目标'
  WHEN c.stage='NEEDS_REVISION' OR (${approvalState})='EXPIRED' THEN '修订方案'
  WHEN c.stage='ANALYZING' AND c.data->>'hold' IS NULL
    AND (c.pack='${CHANGE}' OR jsonb_array_length(c.data #> '{review,exceptions}')>0)
    AND (c.data->'analysis' IS NULL OR (
      c.data #>> '{analysis,blocked}' IS DISTINCT FROM 'true'
      AND c.data #> '{analysis,drafts,architect}' IS NOT NULL
      AND c.data #> '{analysis,drafts,qa_designer}' IS NOT NULL)) THEN '提交 OA 请示'
  WHEN c.stage='AWAITING_ACCEPTANCE' AND c.pack='${CHANGE}' THEN '核对验收'
  WHEN c.stage='ACCEPTED' AND c.pack='${CHANGE}' THEN
    CASE COALESCE(c.data #>> '{delivery,status}', 'READY')
      WHEN 'READY' THEN '核对上线回执'
      WHEN 'OBSERVING' THEN '登记上线观察'
      WHEN 'INCIDENT' THEN '跟踪上线异常'
      WHEN 'ROLLED_BACK' THEN '核对再次发布'
      WHEN 'AWAITING_CLOSURE' THEN '办理移交结项'
    END
  END`;

const pageSize = 12;
export async function caseDirectory(
  db: PoolClient,
  actor: Actor,
  query: URLSearchParams,
) {
  const identity = [actor.project, actor.role, actor.id];
  if (query.get('view') !== 'workbench') {
    return (
      await db.query(
        `SELECT ${fields} ${scope} ORDER BY c.updated_at DESC,c.id LIMIT 200`,
        identity,
      )
    ).rows;
  }
  const queue = query.get('queue') ?? 'all';
  const page = Number(query.get('page') ?? 1);
  const search = (query.get('q') ?? '').trim();
  check(
    (['all', 'action', 'finished'].includes(queue) ||
      (queue === 'claimed' && actor.role === 'owner')) &&
      Number.isSafeInteger(page) &&
      page >= 1 &&
      search.length <= 1000,
    400,
    'INVALID_DIRECTORY_FILTER',
  );
  // One statement gives totals and the selected page the same snapshot. Clamp the
  // page when other users complete the last few cases during polling.
  const result = await db.query(
    `WITH visible AS (
      SELECT ${fields}, ${action} AS next_action, c.data->>'intake_owner' AS intake_owner,
        (c.stage='CANCELED' OR COALESCE(c.data #>> '{delivery,status}','')='CLOSED'
          OR (c.stage='ACCEPTED' AND c.pack='${EXPENSE}')) AS finished
      ${scope}
    ), matched AS (
      SELECT * FROM visible WHERE $4='' OR strpos(lower(goal),lower($4))>0 OR strpos(lower(source_id),lower($4))>0
    ), totals AS (
      SELECT count(*)::int AS all_count, count(next_action)::int AS action_count,
        count(*) FILTER (WHERE finished)::int AS finished_count,
        count(*) FILTER (WHERE intake_owner=$3 AND $2='owner')::int AS claimed_count FROM matched
    ), paging AS (
      SELECT *, greatest(1,ceil((CASE $5 WHEN 'action' THEN action_count WHEN 'claimed' THEN claimed_count WHEN 'finished' THEN finished_count ELSE all_count END)::numeric/$7::int)::int) AS pages FROM totals
    ), selected AS (
      SELECT * FROM matched WHERE $5='all' OR ($5='action' AND next_action IS NOT NULL) OR ($5='finished' AND finished) OR ($5='claimed' AND intake_owner=$3)
      ORDER BY updated_at DESC,id
      LIMIT $7::int OFFSET (SELECT (least($6::numeric,pages)-1)::bigint*$7::int FROM paging)
    )
    SELECT json_build_object('all',all_count,'action',action_count,'finished',finished_count) AS counts, claimed_count,
      least($6::numeric,pages)::int AS page, pages,
      COALESCE((SELECT json_agg(to_jsonb(s)-'finished' ORDER BY updated_at DESC,id) FROM selected s),'[]') AS items FROM paging`,
    [...identity, search, queue, page, pageSize],
  );
  return result.rows[0];
}
