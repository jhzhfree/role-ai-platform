import React, { useState } from 'react';
import { isReworkReason, reworkReasons } from '../src/rework-reasons';
type Data = Record<string, any>;
const resultNames: Record<string, string> = {
  PASSED: '通过',
  FAILED: '未通过',
  MISSING: '缺少结果',
  AMBIGUOUS: '结果重复',
};
export function formatCny(v: string) {
  const n = BigInt(v);
  return (
    (n / 100n).toLocaleString('zh-CN') + '.' + String(n % 100n).padStart(2, '0')
  );
}
export function ChangeEvidence({ item }: { item: Data }) {
  const evidence = item.candidate ?? item.acceptedBundle;
  if (!evidence || !item.change_review) return null;
  const b = evidence.bundle,
    review = item.change_review;
  const decision = item.approvals.find((d: Data) => d.id === b.approval?.id);
  const plan = decision?.snapshot?.plan;
  const sent = review.project_terms;
  const amount = (p?: Data) =>
    p?.amount_minor != null
      ? p.currency + ' ' + formatCny(p.amount_minor)
      : undefined;
  const terms = [
    ['交付范围', plan?.scope, sent?.scope],
    ['报价', amount(plan), amount(sent)],
    ['交付日期', plan?.delivery_date, sent?.delivery_date],
    ['接收方', plan?.recipient, sent?.recipient],
  ];
  const rows = [
    ['仓库', plan?.repository, b.draft?.target, b.ci?.repository],
    [
      '基线提交',
      plan?.base_commit,
      b.artifact?.base_commit,
      b.draft?.base_commit,
    ],
    ['交付提交', '以草稿 PR 的提交为准', b.draft?.commit, b.ci?.commit],
  ];
  return (
    <section className="changeEvidence">
      <h2>{item.candidate ? '交付核对' : '签收时的交付证据'}</h2>
      {plan?.criteria?.length > 0 && (
        <ul>
          {plan.criteria.map((r: Data) => (
            <li key={r.id}>
              {r.id} · {r.owner} · {r.acceptance} · {r.check} ·{' '}
              {resultNames[
                review.checks.find((c: Data) => c.name === r.check)?.result
              ] ?? '缺少结果'}
            </li>
          ))}
        </ul>
      )}
      <dl>
        <dt>OA 审批</dt>
        <dd>
          {b.approval?.instance ?? '缺少实例'} ·{' '}
          {b.approval?.observation?.approver ?? '缺少审批人'} · 方案 v
          {b.plan_revision}
        </dd>
        <dt>项目包</dt>
        <dd>
          {b.project_receipt?.object_id ??
            b.project_receipt?.external_id ??
            '缺少回执'}
        </dd>
        <dt>草稿 PR</dt>
        <dd>
          {b.draft?.merge_request_iid
            ? b.draft.target + ' !' + b.draft.merge_request_iid
            : (b.draft?.external_id ?? '缺少回执')}
        </dd>
        {b.ci?.release_artifact_sha256 && (
          <>
            <dt>待发布制品 SHA-256</dt>
            <dd>
              <code>{b.ci.release_artifact_sha256}</code>
            </dd>
          </>
        )}
        <dt>CI 运行</dt>
        <dd>
          {b.ci?.run_id ?? '缺少回执'} · {b.ci?.config ?? '缺少配置版本'}
        </dd>
      </dl>
      <div className="invoiceTable">
        <table>
          <caption>批准条款与项目发令</caption>
          <thead>
            <tr>
              <th>条款</th>
              <th>OA 冻结值</th>
              <th>已确认动作的发送值</th>
            </tr>
          </thead>
          <tbody>
            {terms.map(([label, expected, actual]) => (
              <tr key={label}>
                <th scope="row">{label}</th>
                <td>{expected ?? '缺失'}</td>
                <td>{actual ?? '缺失'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="invoiceTable">
        <table>
          <caption>批准要求与交付记录</caption>
          <thead>
            <tr>
              <th>核对项</th>
              <th>批准要求</th>
              <th>草稿 / 工件</th>
              <th>对照记录</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(([label, expected, draft, observed]) => (
              <tr key={label}>
                <th scope="row">{label}</th>
                <td>{expected ?? '缺失'}</td>
                <td>{draft ?? '缺失'}</td>
                <td>
                  {label === '基线提交' ? 'PR 回执' : 'CI'}：
                  {observed ?? '缺失'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <h3>冻结检查项</h3>
      <ul>
        {review.checks.map((c: { name: string; result: string }) => (
          <li key={c.name}>
            {c.name} · {resultNames[c.result] ?? c.result}
          </li>
        ))}
      </ul>
      {review.problems.length > 0 && (
        <ul role="alert">
          {review.problems.map((s: string) => (
            <li key={s}>{s}</li>
          ))}
        </ul>
      )}
      {item.candidate && !review.approval_active && (
        <p className="alert">当前批准已失效或案件已暂停，请核对审批记录。</p>
      )}
      {item.acceptance && (
        <p>
          签收人 {item.acceptance.by} · {item.acceptance.comment}
        </p>
      )}
      <details>
        <summary>证据摘要与完整记录</summary>
        <pre>{JSON.stringify(evidence, null, 2)}</pre>
      </details>
    </section>
  );
}
export function ReworkHistory({ history }: { history: Data[] }) {
  const returns = history
    .filter(
      (h) =>
        (h.kind === 'HumanAcceptance' && h.detail?.outcome === 'RETURNED') ||
        (h.kind === 'IndependentCIObserved' && h.detail?.outcome === 'REWORK'),
    )
    .reverse();
  if (!returns.length) return null;
  return (
    <section className="reworkHistory" aria-label="返工记录">
      <h2>返工记录（{returns.length}）</h2>
      {returns.map(({ version, kind, detail, actor, occurred_at }) => {
        const reason: unknown = detail.rework_reason;
        const ci = kind === 'IndependentCIObserved';
        const commit = ci ? detail.result?.commit : detail.commit;
        const failed =
          ci && Array.isArray(detail.result?.checks)
            ? detail.result.checks
                .filter((c: Data) => c?.passed === false)
                .map((c: Data) => c.name)
            : [];
        return (
          <div key={version}>
            <h3>
              {ci ? '独立测试退回' : '负责人验收退回'}
              {detail.round != null && ' · 第 ' + detail.round + ' 轮'}
            </h3>
            <small>
              {new Date(occurred_at).toLocaleString('zh-CN')} ·{' '}
              {ci ? 'CI' : actor}
              {detail.plan_revision != null &&
                ' · 方案 v' + detail.plan_revision}
            </small>
            {!ci && (
              <p>
                {isReworkReason(reason) && (
                  <strong>{reworkReasons[reason]} · </strong>
                )}
                {detail.comment}
              </p>
            )}
            {detail.criterion_id && <p>关联条目 {detail.criterion_id}</p>}
            {ci && (
              <p>
                {failed.length
                  ? '未通过检查：' + failed.join('、')
                  : '测试结论：' + (detail.result?.status ?? '未记录')}
              </p>
            )}
            {commit && (
              <p>
                提交 <code>{commit}</code>
              </p>
            )}
            {!ci && detail.digest && (
              <details>
                <summary>退回的候选摘要</summary>
                <code>{detail.digest}</code>
              </details>
            )}
          </div>
        );
      })}
    </section>
  );
}
export function AcceptanceForm({
  busy,
  blocked,
  criteria,
  submit,
}: {
  busy: boolean;
  blocked: boolean;
  criteria?: Data[];
  submit: (
    outcome: string,
    note: string,
    fields?: { rework_reason: string; criterion_id?: string },
  ) => Promise<void>;
}) {
  const [note, setNote] = useState('');
  const [reason, setReason] = useState('');
  const [criterion, setCriterion] = useState('');
  return (
    <section>
      <h2>真人验收</h2>
      <label>
        验收意见
        <textarea
          maxLength={500}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      </label>
      {criteria && (
        <fieldset>
          <legend>退回返工时填写</legend>
          <label>
            返工原因
            <select value={reason} onChange={(e) => setReason(e.target.value)}>
              <option value="">请选择</option>
              {Object.entries(reworkReasons).map(([code, label]) => (
                <option key={code} value={code}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          {!!criteria.length && (
            <label>
              关联需求条目
              <select
                value={criterion}
                onChange={(e) => setCriterion(e.target.value)}
              >
                <option value="">整笔交付</option>
                {criteria.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.id} · {c.acceptance}
                  </option>
                ))}
              </select>
            </label>
          )}
        </fieldset>
      )}
      <div className="controls">
        <button
          disabled={busy || blocked || !note.trim()}
          onClick={() => submit('ACCEPTED', note.trim())}
        >
          确认验收
        </button>
        <button
          className="secondary"
          disabled={busy || !note.trim() || (!!criteria && !reason)}
          onClick={() =>
            submit(
              'RETURNED',
              note.trim(),
              criteria
                ? {
                    rework_reason: reason,
                    ...(criterion ? { criterion_id: criterion } : {}),
                  }
                : undefined,
            )
          }
        >
          退回返工
        </button>
      </div>
    </section>
  );
}
