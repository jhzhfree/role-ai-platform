import React, { useState } from 'react';
import { states } from './delivery';
type TransferTarget = { id: string; name: string };
type Obj = Record<string, any>;

export const intakeStages: Record<string, string> = {
  INTAKE_REVIEW: '待评估',
  INTAKE_SUPPLEMENT: '待发起人补充',
  INTAKE_DEFERRED: '已暂缓',
  INTAKE_PLANNING: '待编制立项方案',
};
const outcomes: Record<string, string> = {
  RECOMMEND: '建议立项',
  SUPPLEMENT: '要求补充',
  DEFER: '暂缓',
  REJECT: '拒绝',
};
export function IntakeForm({
  initialIssue,
  busy,
  save,
}: {
  busy: boolean;
  initialIssue: string;
  save: (b: Obj) => void;
}) {
  return (
    <form
      className="editor"
      onSubmit={(e) => {
        e.preventDefault();
        save(Object.fromEntries(new FormData(e.currentTarget)));
      }}
    >
      <h1>发起需求</h1>
      {location.pathname.startsWith('/api/companies/') && (
        <label>
          关联本人创建的 Paperclip 任务 UUID（可选）
          <input name="issue_id" defaultValue={initialIssue} />
        </label>
      )}
      <label>
        遇到什么问题
        <textarea name="problem" required maxLength={1000} />
      </label>
      <label>
        影响哪些人或业务
        <textarea name="impact" required maxLength={1000} />
      </label>
      <label>
        期望达到什么结果
        <textarea name="expected" required maxLength={1000} />
      </label>
      <button disabled={busy}>提交需求</button>
    </form>
  );
}

export function IntakeDetails({
  item,
  role,
  user,
  busy,
  stage,
  next,
  act,
  prepare,
  loadOwners,
}: {
  item: Obj;
  role: string;
  user: string;
  busy: boolean;
  stage: string;
  next?: string;
  act: (op: string, b: Obj) => Promise<void>;
  prepare: () => void;
  loadOwners: () => Promise<TransferTarget[]>;
}) {
  const [outcome, choose] = useState('RECOMMEND');
  const [targets, setTargets] = useState<TransferTarget[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');
  async function openTransfer() {
    setLoading(true);
    setLoadError('');
    try {
      setTargets(await loadOwners());
    } catch (error) {
      setLoadError(
        error instanceof Error ? error.message : '读取负责人失败，请重试。',
      );
    } finally {
      setLoading(false);
    }
  }
  const intake = item.intake;
  const claimedBy = item.intake_owner;
  const isOwner = role === 'owner' && item.active;
  const canHandle = isOwner && (!claimedBy || claimedBy === user);
  const takingIntakes = item.stage.startsWith('INTAKE_');
  const evaluate =
    canHandle && ['INTAKE_REVIEW', 'INTAKE_DEFERRED'].includes(item.stage);
  const supplement = role === 'requester' && item.stage === 'INTAKE_SUPPLEMENT';
  const recordNames: Record<string, string> = {
    IntakeClaimed: '负责人认领',
    IntakeReleased: '负责人释放',
    IntakeTransferred: '转交需求',
    IntakeSupplemented: '发起人补充',
    IntakeHandedOff: '已提交立项请示',
  };
  const steps: Record<string, string> = {
    INTAKE_REVIEW: '项目负责人评估影响和实施价值。',
    INTAKE_DEFERRED: '项目负责人可重新评估，已有意见保留。',
    INTAKE_SUPPLEMENT: '发起人查看评估意见后补充材料。',
    INTAKE_PLANNING: '项目负责人填写实施范围、试算和验收条款后提交 OA。',
    CANCELED: '办理已结束。',
  };
  return (
    <section>
      <small>{item.source_id}</small>
      {intake.source_issue && (
        <p>
          来源任务 {intake.source_issue.identifier} ·{' '}
          {intake.source_issue.title}
        </p>
      )}
      <h2>{intake.problem}</h2>
      {item.delivery_progress?.applicant_feedback && (
        <p>发起人反馈 · {item.delivery_progress.applicant_feedback.note}</p>
      )}
      {role === 'requester' &&
        item.delivery_progress?.status === 'CLOSED' &&
        !item.delivery_progress.applicant_feedback && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void act(
                'feedback',
                Object.fromEntries(new FormData(e.currentTarget)),
              );
            }}
          >
            <label>
              实际使用效果
              <textarea name="note" required maxLength={2000} />
            </label>
            <button disabled={busy}>提交交付反馈</button>
          </form>
        )}
      {item.delivery_progress && (
        <p>
          生产交付 · {states[item.delivery_progress.status]}{' '}
          {item.delivery_progress.feedback}
        </p>
      )}
      <div className="ribbon">
        <strong>
          {item.stage === 'CANCELED' &&
          item.updates?.at(-1)?.detail?.outcome === 'REJECT'
            ? '评估已拒绝'
            : stage}
        </strong>
      </div>
      <p className="next">
        {item.paused && !['NEEDS_REVISION', 'CANCELED'].includes(item.stage)
          ? '办理已暂停，项目负责人核实后继续。'
          : (steps[item.stage] ?? next)}
      </p>
      {takingIntakes && (
        <div className="intakeClaim">
          <div>
            <small>需求办理人</small>
            <strong>
              {claimedBy === user
                ? '我已认领'
                : (claimedBy ?? '待项目负责人认领')}
            </strong>
          </div>
          {canHandle && (
            <button
              className="secondary"
              disabled={busy}
              onClick={() =>
                void act('intake-claim', {
                  operation: claimedBy ? 'release' : 'claim',
                })
              }
            >
              {claimedBy ? '释放认领' : '认领需求'}
            </button>
          )}
          {isOwner &&
            claimedBy === user &&
            (targets === null ? (
              <button
                className="secondary"
                disabled={busy || loading}
                onClick={() => void openTransfer()}
              >
                {loading ? '正在读取负责人…' : '转交给同事'}
              </button>
            ) : (
              <form
                className="intakeTransfer"
                onSubmit={(e) => {
                  e.preventDefault();
                  const to = new FormData(e.currentTarget).get('to');
                  if (to)
                    void act('intake-claim', { operation: 'transfer', to });
                }}
              >
                {targets.length ? (
                  <label>
                    接收负责人
                    <select name="to" required defaultValue="">
                      <option value="" disabled>
                        选择接收人
                      </option>
                      {targets.map(({ id, name }) => (
                        <option key={id} value={id}>
                          {name === id ? id : name + ' · ' + id}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : (
                  <p role="status">当前项目没有其他可接收的负责人。</p>
                )}
                <div className="controls">
                  {targets.length > 0 && (
                    <button disabled={busy}>确认转交</button>
                  )}
                  <button
                    type="button"
                    className="secondary"
                    disabled={busy}
                    onClick={() => setTargets(null)}
                  >
                    取消
                  </button>
                </div>
              </form>
            ))}
          {loadError && <p role="alert">{loadError}</p>}
        </div>
      )}
      <dl>
        <dt>发起人</dt>
        <dd>{intake.requester}</dd>
        <dt>业务影响</dt>
        <dd>{intake.impact}</dd>
        <dt>期望结果</dt>
        <dd>{intake.expected}</dd>
        {item.project_package && (
          <>
            <dt>项目包</dt>
            <dd>{item.project_package}</dd>
          </>
        )}
      </dl>
      {!!item.updates?.length && (
        <>
          <h3>需求办理记录</h3>
          <ol>
            {item.updates.map((u: Obj) => (
              <li key={u.version}>
                <strong>
                  {u.kind === 'IntakeAssessed'
                    ? outcomes[u.detail.outcome]
                    : recordNames[u.kind]}
                </strong>
                {' · '}
                {u.actor}
                {' · '}
                {new Date(u.occurred_at).toLocaleString('zh-CN')}
                {u.kind === 'IntakeTransferred' && (
                  <p>接收人 · {u.detail.to}</p>
                )}
                {(u.detail.note || u.detail.goal) && (
                  <p>{u.detail.note ?? u.detail.goal}</p>
                )}
              </li>
            ))}
          </ol>
        </>
      )}
      {(evaluate || supplement) && (
        <form
          className="editor"
          onSubmit={async (e) => {
            e.preventDefault();
            const note = String(new FormData(e.currentTarget).get('note'));
            await act(
              evaluate ? 'assessments' : 'supplements',
              evaluate ? { outcome, note } : { note },
            );
          }}
        >
          {evaluate && (
            <label>
              评估结论
              <select value={outcome} onChange={(e) => choose(e.target.value)}>
                {Object.entries(outcomes).map(([key, name]) => (
                  <option key={key} value={key}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label>
            {evaluate ? '评估意见' : '补充说明'}
            <textarea name="note" required maxLength={2000} />
          </label>
          <button disabled={busy}>{evaluate ? '登记评估' : '提交补充'}</button>
        </form>
      )}
      {canHandle && item.stage === 'INTAKE_PLANNING' && (
        <button disabled={busy} onClick={prepare}>
          编制立项方案
        </button>
      )}
    </section>
  );
}
