import type { PoolClient } from 'pg';
import type { Row } from './common';

// These identifiers are the complete employee-visible vocabulary. Raw history
// also contains approval snapshots, provider receipts and technical evidence.
const labels: Record<string, string> = {
  ApprovalRequested: '已提交 OA 请示',
  'oa.request': 'OA 已受理请示',
  'DecisionObserved.APPROVED': 'OA 已批准',
  'DecisionObserved.REJECTED': 'OA 已驳回',
  'DecisionObserved.REVOKED': 'OA 已撤销批准',
  PlanRevised: '方案已修订',
  'project.create': '项目包已建立',
  'project.amend': '项目包已更新',
  Leasecomplete: '开发节点已提交补丁',
  'git.draft': '代码草稿已登记',
  IndependentCIObserved: '已登记独立测试结果',
  'IndependentCIObserved.PASSED': '独立测试通过，等待验收',
  'IndependentCIObserved.REWORK': '独立测试未通过，已退回开发',
  'HumanAcceptance.ACCEPTED': '负责人已签收',
  'HumanAcceptance.RETURNED': '负责人已退回返工',
  'project.attach': '验收证据已回填项目',
  'DeliveryProgressed.OBSERVING': '已上线，进入观察期',
  'DeliveryProgressed.INCIDENT': '上线观察发现异常',
  'DeliveryProgressed.ROLLED_BACK': '生产版本已回滚',
  'DeliveryProgressed.AWAITING_CLOSURE': '观察达标，等待结项',
  'DeliveryProgressed.CLOSED': '已移交并结项',
  ApplicantFeedback: '发起人已反馈使用效果',
};

export async function intakeMilestones(db: PoolClient, c: Row) {
  const { rows } = await db.query(
    `SELECT version, occurred_at, code FROM (
       SELECT version, occurred_at, CASE kind
         WHEN 'ActionConfirmed' THEN detail #>> '{receipt,kind}'
         WHEN 'DecisionObserved' THEN kind || '.' || (detail #>> '{observation,status}')
         WHEN 'HumanAcceptance' THEN kind || '.' || (detail->>'outcome')
         WHEN 'DeliveryProgressed' THEN kind || '.' || (detail->>'status')
         WHEN 'IndependentCIObserved' THEN concat_ws('.', kind, detail->>'outcome')
         ELSE kind END AS code
       FROM history WHERE tenant_id=$1 AND case_id=$2
     ) AS milestones WHERE code=ANY($3::text[]) ORDER BY version DESC`,
    [c.tenant_id, c.id, Object.keys(labels)],
  );
  return rows.map((row) => ({ ...row, label: labels[row.code] }));
}
