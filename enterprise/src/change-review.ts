import type { PoolClient } from 'pg';
import { digest, type Data } from './common';

export function checkResults(required: string[], results: unknown) {
  const observed = Array.isArray(results) ? results : [];
  return required.map((name) => {
    const matches = observed.filter((row) => row?.name === name);
    let result: 'MISSING' | 'AMBIGUOUS' | 'PASSED' | 'FAILED';
    if (!matches.length) result = 'MISSING';
    else if (matches.length !== 1) result = 'AMBIGUOUS';
    else result = matches[0].passed === true ? 'PASSED' : 'FAILED';
    return { name, result };
  });
}

// A projection over the same frozen evidence used by acceptance and export.
export async function changeReview(
  db: PoolClient,
  bundle: Data,
  decision?: Data,
) {
  const { approval, draft, ci, artifact, project_receipt: receipt } = bundle;
  const frozen = decision?.snapshot,
    plan = frozen?.plan;
  const problems: string[] = [];
  if (
    !frozen ||
    decision?.id !== approval?.id ||
    decision?.digest !== approval?.digest ||
    digest('approval', frozen) !== decision.digest ||
    approval?.observation?.status !== 'APPROVED' ||
    approval.observation.digest !== decision.digest ||
    approval.instance !== decision.instance ||
    approval.observation.instance !== decision.instance
  )
    problems.push('OA 结论与冻结快照无法对应');
  if (
    !plan ||
    frozen.plan_revision !== bundle.plan_revision ||
    frozen.case_id !== bundle.case_id ||
    frozen.project !== bundle.project ||
    digest('plan', plan) !== frozen.plan_digest ||
    digest('plan', bundle.plan) !== frozen.plan_digest
  )
    problems.push('候选方案与批准版本不一致');
  const {
    rows: [action],
  } = await db.query(
    `SELECT kind,target,payload,digest,receipt_id FROM actions
    WHERE case_id=$1 AND revision=$2 AND id::text=$3 AND kind IN ('project.create','project.amend') AND status='CONFIRMED'`,
    [bundle.case_id, bundle.plan_revision, receipt?.key ?? null],
  );
  const sent = action?.payload?.plan;
  if (
    !receipt?.external_id ||
    !action ||
    action.receipt_id !== receipt.external_id ||
    action.target !== receipt.target ||
    action.kind !== receipt.kind ||
    action.digest !== receipt.digest ||
    digest('action', {
      kind: action.kind,
      target: action.target,
      payload: action.payload,
    }) !== action.digest
  )
    problems.push('项目包回执与该版本动作账本不一致');
  if (
    !sent ||
    !frozen ||
    action.payload.approval?.digest !== decision?.digest ||
    action.payload.project !== bundle.project ||
    digest('plan', sent) !== frozen.plan_digest
  )
    problems.push('项目发令条款与批准方案不一致');
  if (
    !plan?.repository ||
    draft?.target !== plan.repository ||
    ci?.repository !== plan.repository
  )
    problems.push('交付仓库与批准仓库不一致');
  if (
    !plan?.base_commit ||
    artifact?.base_commit !== plan.base_commit ||
    draft?.base_commit !== plan.base_commit
  )
    problems.push('交付基线与批准基线不一致');
  if (!artifact?.sha256 || artifact.sha256 !== draft?.artifact_sha256)
    problems.push('节点补丁与草稿 PR 的摘要不一致');
  if (!draft?.external_id || !draft?.commit || ci?.commit !== draft.commit)
    problems.push('CI 检出的提交与草稿 PR 不一致');
  const required = Array.isArray(plan?.checks) ? plan.checks : [];
  const checks = checkResults(required, ci?.checks);
  if (
    ci?.config !== (process.env.GITLAB_CONTROL_SHA ?? 'protected/pilot@1') ||
    !ci?.run_id ||
    ci.status !== 'PASSED' ||
    !/^[a-f0-9]{64}$/.test(ci?.artifact_sha256 ?? '') ||
    !checks.length ||
    checks.some((c) => c.result !== 'PASSED')
  )
    problems.push('冻结检查集缺少有效的独立 CI 证明');
  return { problems, checks, project_terms: sent ?? null };
}
