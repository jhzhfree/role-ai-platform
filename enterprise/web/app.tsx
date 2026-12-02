import { approvalSteps } from './approval-steps';
import { ApprovalDispatch } from './approval-dispatch';
import { ReworkReport } from './rework-report';
import { IntakeResponses } from './intake-responses';
import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './style.css';
import { readEntry } from '../shared/entry.mjs';
import { Milestones } from './milestones';
import { MobileEntry } from './mobile';
import {
  Overview,
  PageNav,
  type Directory,
  actionLabel,
  type QueueFilter,
} from './overview';
import { Criteria, Delivery, states } from './delivery';
import { IntakeDetails, IntakeForm, intakeStages } from './intake';
import {
  ChangeEvidence,
  AcceptanceForm,
  ReworkHistory,
  formatCny,
} from './acceptance';
import { ExpenseReview, InvoiceEditor, invoiceInputs } from './expenses';
import {
  actionNames as actions,
  ReceiptCard,
  ReceiptQueue,
  reviewEvents,
  lookupResult,
} from './receipt-reviews';
type Obj = Record<string, any>;
const CHANGE = 'software_change@1.0.0',
  EXPENSE = 'expense_precheck@1.0.0';
const phases: Record<string, string> = {
  ...intakeStages,
  RECEIVED: '已受理',
  ANALYZING: '分析与预审',
  AWAITING_DECISION: '等待 OA 审批',
  IMPLEMENTING: '执行中',
  AWAITING_ACCEPTANCE: '待真人验收',
  FINALIZING: '等待回执',
  ACCEPTED: '已办结',
  CANCELED: '已取消',
  NEEDS_REVISION: '待修订',
};
const names: Record<string, string> = {
  [CHANGE]: '需求变更评估与验收',
  [EXPENSE]: '费用报销预审',
};
const tasks: Record<string, string> = {
  RECEIVED: '由项目负责人确认目标和来源。',
  ANALYZING: '核对方案条款或预审例外后，提交 OA 请示。',
  AWAITING_DECISION: '由 OA 审批人办理，平台将回查正式结论。',
  IMPLEMENTING: '由连接器及执行节点处理草稿，等待独立 CI 核验。',
  AWAITING_ACCEPTANCE: '核对当前候选证据，填写验收或退回意见。',
  FINALIZING: '等待外部系统确认交付回执。',
  ACCEPTED: '已取得交付回执，案件已办结。',
  NEEDS_REVISION: '根据退回意见修订后重新提交。',
};
function productionStatus(item: Obj) {
  if (
    item.stage !== 'ACCEPTED' ||
    !(item.pack === CHANGE || item.work_pack_version === CHANGE || item.intake)
  )
    return null;
  return (
    item.delivery?.status ??
    item.delivery_progress?.status ??
    item.delivery_status ??
    'READY'
  );
}
function stage(item: Obj) {
  if (
    item.stage === 'AWAITING_DECISION' &&
    approvalSteps[item.approval_progress]
  )
    return approvalSteps[item.approval_progress][0];
  const status = productionStatus(item);
  return status
    ? status === 'READY'
      ? '已签收 · 待上线'
      : states[status]
    : (phases[item.stage] ?? item.stage);
}
function nextTask(item: Obj) {
  if (
    item.stage === 'AWAITING_DECISION' &&
    approvalSteps[item.approval_progress]
  )
    return approvalSteps[item.approval_progress][1];
  const status = productionStatus(item);
  const instructions: Record<string, string> = {
    READY: '项目已签收，发布后核对生产部署编号与制品。',
    OBSERVING: '记录本次上线的技术指标和业务结果。',
    INCIDENT: '跟踪事故并核对发布系统的回滚回执。',
    ROLLED_BACK: '生产已恢复至上一版本，可核对再次发布的回执。',
    AWAITING_CLOSURE: '观察达标，请登记移交、遗留事项和业务结果。',
    CLOSED: '移交已完成，发起人可以补充实际使用反馈。',
  };
  return status ? instructions[status] : tasks[item.stage];
}
const embedded = /^\/api\/companies\/[^/]+\/enterprise\/$/.test(
  location.pathname,
);
let token = '';
class RequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
async function request(path: string, init: RequestInit = {}) {
  const r = await fetch(embedded ? '.' + path : path, {
    ...init,
    headers: {
      ...(embedded
        ? { 'x-enterprise-request': 'workbench' }
        : { authorization: 'Bearer ' + token }),
      ...init.headers,
    },
  });
  if (!r.ok) {
    const v = await r.json().catch(() => ({}));
    throw new RequestError(
      r.status,
      r.status === 412
        ? '案件已有新进展，请按最新版本重试。'
        : ((
            {
              CASE_NOT_FOUND: '当前账号无法查看此案件，请核对账号和入口。',
              APPROVAL_NOT_ACTIVE:
                '当前批准已失效或案件已暂停，请重新核对审批。',
              ACCEPTANCE_EVIDENCE_MISMATCH:
                '交付证据与冻结要求不一致，请核对后退回返工或修订方案。',
              CANDIDATE_CHANGED: '候选证据已更新，请核对新版本并重新填写意见。',
              RECEIPT_NO_LONGER_PENDING: '该动作已有新结果，请刷新案件。',
              TRANSFER_TARGET_UNAVAILABLE:
                '接收人目前无法办理本项目需求，请重新选择。',
              INTAKE_ALREADY_CLAIMED:
                '这笔需求已由其他负责人认领，请查看当前办理人。',
              INTAKE_CLAIM_REQUIRED: '只有当前认领人可以释放这笔需求。',
              RECEIPT_ALREADY_CLAIMED: '这笔回执已被认领。',
              RECEIPT_CLAIM_REQUIRED: '请先认领这笔回执。',
              LOOKUP_ALREADY_PENDING: '连接器正在核对，请等待结果。',
            } as Record<string, string>
          )[v.code] ??
            v.code ??
            String(r.status)),
    );
  }
  return r;
}
async function get(path: string) {
  return (await request(path)).json();
}
async function post(
  path: string,
  body: Obj,
  version?: number,
  key: string = crypto.randomUUID(),
) {
  return (
    await request(path, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'idempotency-key': key,
        ...(version === undefined ? {} : { 'if-match': '"' + version + '"' }),
      },
      body: JSON.stringify(body),
    })
  ).json();
}
async function download(path: string, name: string) {
  const url = URL.createObjectURL(await (await request(path)).blob()),
    a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function App() {
  const [me, setMe] = useState<Obj | null>(null),
    [id, select] = useState(''),
    [c, setC] = useState<Obj | null>(null);
  const [intakeKey, setIntakeKey] = useState<string>(() => crypto.randomUUID());
  const [queue, showQueue] = useState(false);
  const [editVersion, setEditVersion] = useState(0);
  const [error, err] = useState(''),
    [busy, work] = useState(false),
    [form, show] = useState(''),
    [filter, setFilter] = useState('');
  const [mobileList, setMobileList] = useState(false);
  const [share, setShare] = useState(false);
  const [queueFilter, setQueueFilter] = useState<QueueFilter>('all');
  const [page, setPage] = useState(1);
  const [revision, reload] = useState(0);
  const [result, setResult] = useState<{ url: string; data: Directory } | null>(
    null,
  );
  const directoryUrl =
    '/v1/cases?' +
    new URLSearchParams({
      view: 'workbench',
      queue: queueFilter,
      page: String(page),
      q: filter.trim(),
    });
  const directory = result?.url === directoryUrl ? result.data : null;
  function changeQueue(value: QueueFilter) {
    setPage(1);
    setQueueFilter(value);
  }
  const [intakeIssue, setIntakeIssue] = useState('');
  function enter(user: Obj) {
    setMe(user);
    const entry = readEntry(location.search);
    setIntakeIssue(embedded ? (entry.issue ?? '') : '');
    if (entry.case) select(entry.case);
    else if (entry.view === 'intake' || entry.issue) {
      if (user.role === 'requester') show('intake');
      else err('当前岗位可以查看办理进展，发起员工需求需要员工岗位。');
    }
  }
  function resetView(directory: boolean) {
    setMobileList(directory);
    setIntakeIssue('');
    showQueue(false);
    select('');
    setC(null);
    show('');
    err('');
  }
  function openCase(caseId: string) {
    showQueue(false);
    show('');
    err('');
    select(caseId);
    setMobileList(false);
  }
  useEffect(() => {
    if (embedded)
      void get('/v1/me')
        .then(enter)
        .catch((e) => err(String(e)));
  }, []);
  useEffect(() => {
    if (window.matchMedia('(max-width:700px)').matches) window.scrollTo(0, 0);
  }, [id, form, queue, mobileList, page, queueFilter]);
  useEffect(() => {
    if (!me) return;
    let live = true,
      pending = false;
    const update = async () => {
      if (pending || document.hidden) return;
      pending = true;
      try {
        const data: Directory = await get(directoryUrl);
        if (!live) return;
        setResult({ url: directoryUrl, data });
        if (data.page !== page) setPage(data.page);
        const detail = id ? await get('/v1/cases/' + id) : null;
        if (live) {
          setC(detail);
        }
      } catch (e) {
        if (live) {
          if (e instanceof RequestError && [401, 403, 404].includes(e.status))
            setC(null);
          err(e instanceof Error ? e.message : String(e));
        }
      } finally {
        pending = false;
      }
    };
    void update();
    const i = setInterval(update, 3000);
    document.addEventListener('visibilitychange', update);
    return () => {
      live = false;
      clearInterval(i);
      document.removeEventListener('visibilitychange', update);
    };
  }, [id, me, directoryUrl, revision]);
  async function run(fn: () => Promise<void>) {
    work(true);
    err('');
    try {
      await fn();
    } catch (e) {
      err(e instanceof Error ? e.message : String(e));
    } finally {
      work(false);
    }
  }
  async function command(op: string, b: Obj) {
    if (!c) return;
    await post('/v1/cases/' + c.case_id + '/' + op, b, c.version);
    setC(await get('/v1/cases/' + c.case_id));
    reload((n) => n + 1);
  }
  if (!me && embedded)
    return <p role="status">{error || '正在验证企业身份…'}</p>;
  if (!me)
    return (
      <div className="login">
        <div className="emblem">岗</div>
        <h1>项目办理台</h1>
        <p>使用项目工作区签发的员工令牌登录。</p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            void run(async () => {
              token = String(f.get('token'));
              const who = await get('/v1/me');
              if (!['owner', 'finance', 'requester'].includes(who.role))
                throw Error('请使用员工身份登录');
              enter(who);
            });
          }}
        >
          <label>
            员工令牌
            <input
              name="token"
              type="password"
              autoComplete="off"
              required
              autoFocus
            />
          </label>
          <button disabled={busy}>进入工作台</button>
        </form>
        {error && <p role="alert">{error}</p>}
      </div>
    );
  const chosen = c?.case_id === id ? c : null;
  const intakeDetails = chosen?.intake && (
    <IntakeDetails
      key={chosen.case_id + '/' + chosen.version}
      item={chosen}
      role={me.role}
      user={me.id}
      loadOwners={() => get('/v1/intake-owners')}
      busy={busy}
      stage={stage(chosen)}
      next={nextTask(chosen)}
      act={(op, b) => run(() => command(op, b))}
      prepare={() => {
        setEditVersion(chosen.version);
        show('initiation');
      }}
    />
  );
  return (
    <>
      <header>
        <button
          type="button"
          aria-label="返回办理概览"
          className="brand"
          onClick={() => resetView(false)}
        >
          <span className="mark">岗</span> 岗位 AI <i>/</i> 项目办理台
        </button>
        <div className="headerTools">
          <span className="projectName" title={me.project}>
            {me.project}
          </span>
          <button className="shareButton" onClick={() => setShare(true)}>
            手机接入
          </button>{' '}
          <button
            hidden={embedded}
            className="quiet"
            onClick={() => {
              token = '';
              setMe(null);
              setShare(false);
              setMobileList(false);
              setQueueFilter('all');
              setPage(1);
              setResult(null);
              setFilter('');
              showQueue(false);
              select('');
              setC(null);
              show('');
              err('');
            }}
          >
            退出
          </button>
        </div>
      </header>
      {share && (
        <MobileEntry
          embedded={embedded}
          destination={
            id
              ? { case: id }
              : form === 'intake'
                ? intakeIssue
                  ? { issue: intakeIssue }
                  : { view: 'intake' }
                : {}
          }
          onClose={() => setShare(false)}
        />
      )}
      <nav className="mobileNav" aria-label="工作台导航">
        <button
          aria-current={
            !mobileList && !id && !form && !queue ? 'page' : undefined
          }
          onClick={() => resetView(false)}
        >
          概览
        </button>
        <button
          aria-current={
            mobileList && !id && !form && !queue ? 'page' : undefined
          }
          onClick={() => resetView(true)}
        >
          案件列表
        </button>
        {me.role === 'requester' && (
          <button
            onClick={() => {
              resetView(false);
              show('intake');
            }}
          >
            新需求
          </button>
        )}
      </nav>
      <div
        className={
          'layout ' +
          (mobileList && !id && !form && !queue
            ? 'showDirectory'
            : 'showContent')
        }
      >
        <aside>
          <div className="sectionTitle">
            <h2>{me.role === 'requester' ? '我的需求' : '案件'}</h2>
            {me.role === 'requester' && (
              <button
                onClick={() => {
                  resetView(false);
                  show('intake');
                  err('');
                }}
              >
                发起需求
              </button>
            )}
            {me.role === 'owner' && (
              <button
                onClick={() => {
                  showQueue(false);
                  show('create');
                  select('');
                  err('');
                }}
              >
                新建
              </button>
            )}
          </div>
          {me.role === 'owner' && (
            <button
              className="queueNav"
              aria-pressed={queue}
              onClick={() => {
                showQueue(true);
                show('');
                select('');
                err('');
              }}
            >
              待核回执
            </button>
          )}
          <label className="search">
            搜索案件
            <input
              value={filter}
              maxLength={1000}
              onChange={(e) => {
                setFilter(e.target.value);
                setPage(1);
              }}
              placeholder="目标或源单号"
            />
          </label>
          <label className="queueFilter">
            办理进度
            <select
              aria-label="办理进度"
              value={queueFilter}
              onChange={(e) => changeQueue(e.target.value as QueueFilter)}
            >
              <option value="all">全部记录</option>
              <option value="action">{actionLabel(me.role)}</option>
              {me.role === 'owner' && (
                <option value="claimed">我认领的需求</option>
              )}
              <option value="finished">已结束</option>
            </select>
          </label>
          {directory?.items.map((x) => (
            <button
              key={x.id}
              className={'item ' + (x.id === id ? 'selected' : '')}
              onClick={() => openCase(x.id)}
            >
              <small>{x.source_id}</small>
              <strong>{x.goal}</strong>
              <span>{queueFilter === 'action' ? x.next_action : stage(x)}</span>
              {x.intake_owner && queueFilter !== 'claimed' && (
                <small>办理人 · {x.intake_owner}</small>
              )}
            </button>
          ))}
          {!directory && <p role="status">正在加载案件…</p>}
          {directory?.items.length === 0 && <p>没有符合条件的案件</p>}
          {directory && (
            <PageNav
              page={directory.page}
              pages={directory.pages}
              change={setPage}
            />
          )}
        </aside>
        <article>
          {error && (
            <p role="alert" className="alert">
              {error}
            </p>
          )}
          {queue ? (
            <ReceiptQueue
              load={get}
              open={(caseId) => {
                select(caseId);
                showQueue(false);
                err('');
              }}
            />
          ) : form === 'approval-dispatch' && me.role === 'owner' ? (
            <ApprovalDispatch
              load={get}
              open={openCase}
              back={() => resetView(false)}
            />
          ) : form === 'rework-report' && me.role === 'owner' ? (
            <ReworkReport
              load={get}
              open={openCase}
              back={() => resetView(false)}
            />
          ) : form === 'responses' && me.role === 'owner' ? (
            <IntakeResponses
              load={get}
              open={openCase}
              back={() => resetView(false)}
            />
          ) : form === 'intake' ? (
            <IntakeForm
              key={intakeIssue}
              initialIssue={intakeIssue}
              busy={busy}
              save={(b) =>
                run(async () => {
                  const r = await post('/v1/intakes', b, undefined, intakeKey);
                  select(r.case_id);
                  show('');
                  setIntakeKey(crypto.randomUUID());
                  setC(await get('/v1/cases/' + r.case_id));
                })
              }
            />
          ) : form ? (
            <PlanForm
              key={form + id}
              c={form === 'revise' || form === 'initiation' ? chosen : null}
              initiation={form === 'initiation'}
              project={me.project}
              busy={busy}
              close={() => show('')}
              save={async (b) => {
                await run(async () => {
                  const r =
                    form === 'initiation'
                      ? await post(
                          '/v1/cases/' + id + '/initiation',
                          {
                            plan: b.plan,
                            valid_until: new Date(
                              Date.now() + 7 * 86400000,
                            ).toISOString(),
                          },
                          editVersion,
                        )
                      : form === 'revise'
                        ? await post(
                            '/v1/cases/' + id + '/plans',
                            b,
                            editVersion,
                          )
                        : await post('/v1/cases', b);
                  select(r.case_id);
                  setC(await get('/v1/cases/' + r.case_id));
                  show('');
                  reload((n) => n + 1);
                });
              }}
            />
          ) : chosen?.intake && (me.role === 'requester' || !chosen.plan) ? (
            <>
              {intakeDetails}
              <Milestones key={chosen.case_id} items={chosen.milestones} />
            </>
          ) : chosen ? (
            <>
              <div className="kicker">
                {names[chosen.work_pack_version]} · {chosen.source_id}
              </div>
              <h1>{chosen.plan.goal}</h1>
              <div className="ribbon">
                <strong>{stage(chosen)}</strong>
                <span>
                  方案 v{chosen.plan_revision} · 记录 v{chosen.version}
                </span>
              </div>
              <p className="next">
                {chosen.hold ||
                  (chosen.receipt_reviews?.length
                    ? '连接器等待外部回执，原业务键可在下方核对。'
                    : nextTask(chosen))}
              </p>
              {chosen.receipt_reviews?.map((r: any) => (
                <ReceiptCard
                  key={r.action_id}
                  review={r}
                  user={me.id}
                  owner={me.role === 'owner'}
                  busy={busy}
                  submit={(b) => run(() => command('receipt-reviews', b))}
                />
              ))}
              <Milestones key={chosen.case_id} items={chosen.milestones} />
              {chosen.intake && (
                <details>
                  <summary>查看原始需求与评估</summary>
                  {intakeDetails}
                </details>
              )}
              <div className="controls">
                {me.role === 'owner' && chosen.stage === 'RECEIVED' && (
                  <button
                    disabled={busy}
                    onClick={() => run(() => command('start', {}))}
                  >
                    确认目标并开始
                  </button>
                )}
                {chosen.active &&
                  chosen.stage === 'ANALYZING' &&
                  chosen.work_pack_version === CHANGE &&
                  !chosen.analysis && (
                    <button
                      className="secondary"
                      disabled={busy}
                      onClick={() => run(() => command('analyses', {}))}
                    >
                      生成架构与测试岗草稿
                    </button>
                  )}
                {me.role === 'owner' &&
                  chosen.active &&
                  !chosen.hold &&
                  (!chosen.analysis || chosen.analysis.drafts.qa_designer) &&
                  chosen.stage === 'ANALYZING' &&
                  (chosen.work_pack_version === CHANGE ||
                    chosen.review?.exceptions?.length > 0) && (
                    <button
                      disabled={busy}
                      onClick={() =>
                        run(() =>
                          command('decisions', {
                            valid_until: new Date(
                              Date.now() + 7 * 86400000,
                            ).toISOString(),
                          }),
                        )
                      }
                    >
                      冻结方案并请示 OA（7 天）
                    </button>
                  )}
                {me.role === 'owner' &&
                  chosen.active &&
                  !['ACCEPTED', 'FINALIZING'].includes(chosen.stage) && (
                    <button
                      className="secondary"
                      onClick={() => {
                        setEditVersion(chosen.version);
                        show('revise');
                      }}
                    >
                      修订方案
                    </button>
                  )}
                {chosen.stage === 'ACCEPTED' && (
                  <button
                    onClick={() =>
                      run(() =>
                        download(
                          '/v1/cases/' + id + '/evidence',
                          '验收证据.json',
                        ),
                      )
                    }
                  >
                    下载最终证据包
                  </button>
                )}
              </div>
              <section>
                <h2>方案与来源</h2>
                <dl>
                  <dt>源单版本</dt>
                  <dd>
                    {chosen.source_system} / {chosen.source_id} /{' '}
                    {chosen.plan.source_version}
                  </dd>
                  {chosen.work_pack_version === CHANGE ? (
                    <>
                      <dt>交付范围</dt>
                      <dd>{chosen.plan.scope}</dd>
                      <dt>试算金额</dt>
                      <dd>
                        ¥ {formatCny(chosen.plan.amount_minor)} ·{' '}
                        {chosen.plan.hours} 小时
                      </dd>
                      <dt>交付日期</dt>
                      <dd>{chosen.plan.delivery_date}</dd>
                      <dt>验收检查</dt>
                      <dd>{chosen.plan.checks.join('、')}</dd>
                    </>
                  ) : (
                    <>
                      <dt>申请人</dt>
                      <dd>{chosen.plan.applicant}</dd>
                      <dt>票据行</dt>
                      <dd>{chosen.plan.lines.length}</dd>
                    </>
                  )}
                </dl>
              </section>
              {chosen.analysis && (
                <section>
                  <h2>岗位草稿与计量</h2>
                  <p>
                    {chosen.analysis.blocked ||
                      (!chosen.analysis.drafts.qa_designer
                        ? '岗位处理中'
                        : '待负责人核对')}
                  </p>
                  {Object.entries(chosen.analysis.drafts).map(([role, d]) => (
                    <details key={role}>
                      <summary>
                        {role === 'architect' ? '架构岗' : '测试岗'} ·{' '}
                        {(d as Obj).model}
                      </summary>
                      <pre>{JSON.stringify(d, null, 2)}</pre>
                    </details>
                  ))}
                  <pre>{JSON.stringify(chosen.usage, null, 2)}</pre>
                </section>
              )}
              {chosen.work_pack_version === EXPENSE && (
                <ExpenseReview
                  key={chosen.case_id + '/' + chosen.plan_revision}
                  lines={chosen.plan.lines}
                  review={chosen.review}
                  openCase={(related) => {
                    select(related);
                    show('');
                    err('');
                  }}
                />
              )}
              {chosen.approvals.length > 0 && (
                <section>
                  <h2>审批记录</h2>
                  {chosen.approvals.map((d: Obj) => (
                    <details key={d.id}>
                      <summary>
                        方案 v{d.revision} · {d.status} ·{' '}
                        {d.instance || '请示投递中'}
                      </summary>
                      <pre>{JSON.stringify(d, null, 2)}</pre>
                    </details>
                  ))}
                </section>
              )}
              {chosen.actions.length > 0 && (
                <section>
                  <h2>外部动作与回执</h2>
                  {chosen.actions.map((a: Obj) => (
                    <div className="log" key={a.id}>
                      <strong>{actions[a.kind]}</strong>
                      <span>{a.status}</span>
                      <code>{a.receipt?.external_id ?? '待回执'}</code>
                    </div>
                  ))}
                </section>
              )}
              {chosen.artifact && (
                <button
                  className="secondary"
                  onClick={() =>
                    run(() =>
                      download(
                        '/v1/cases/' + id + '/artifacts/' + chosen.artifact.id,
                        'change.patch',
                      ),
                    )
                  }
                >
                  下载候选补丁
                </button>
              )}
              {chosen.work_pack_version === CHANGE && (
                <>
                  {me.role === 'owner' && (
                    <ReworkHistory history={chosen.history} />
                  )}
                  <ChangeEvidence item={chosen} />
                </>
              )}
              {chosen.work_pack_version === CHANGE &&
                chosen.stage === 'ACCEPTED' &&
                me.role === 'owner' && (
                  <Delivery
                    key={chosen.case_id + '/' + chosen.version}
                    busy={busy}
                    item={chosen}
                    act={(b) => run(() => command('delivery', b))}
                    download={() =>
                      run(() =>
                        download(
                          '/v1/cases/' + chosen.case_id + '/delivery-evidence',
                          'delivery.json',
                        ),
                      )
                    }
                  />
                )}
              {chosen.candidate &&
                me.role ===
                  (chosen.work_pack_version === CHANGE
                    ? 'owner'
                    : 'finance') && (
                  <>
                    {chosen.work_pack_version === EXPENSE && (
                      <details>
                        <summary>查看候选证据和检查结果</summary>
                        <pre>{JSON.stringify(chosen.candidate, null, 2)}</pre>
                      </details>
                    )}
                    <AcceptanceForm
                      key={chosen.case_id + '/' + chosen.candidate.digest}
                      busy={busy}
                      blocked={
                        !!chosen.change_review &&
                        (!chosen.change_review.approval_active ||
                          chosen.change_review.problems.length > 0)
                      }
                      criteria={
                        chosen.work_pack_version === CHANGE
                          ? (chosen.candidate.bundle.plan.criteria ?? [])
                          : undefined
                      }
                      submit={(outcome, comment, fields) =>
                        run(() =>
                          command('acceptances', {
                            outcome,
                            comment,
                            ...fields,
                            evidence_bundle_digest: chosen.candidate.digest,
                          }),
                        )
                      }
                    />
                  </>
                )}
              <section>
                <h2>办理记录</h2>
                {chosen.history
                  .slice()
                  .reverse()
                  .map((h: Obj) => (
                    <details key={h.version}>
                      <summary>
                        <time>
                          {new Date(h.occurred_at).toLocaleString('zh-CN')}
                        </time>
                        　{reviewEvents[h.kind] ?? h.kind}
                        {h.kind === 'ReceiptLookupFinished'
                          ? ' · ' + lookupResult(h.detail.result)
                          : ''}{' '}
                        · {h.actor}
                      </summary>
                      <pre>{JSON.stringify(h.detail, null, 2)}</pre>
                    </details>
                  ))}
              </section>
            </>
          ) : id ? (
            <p role="status">{error ? '无法打开此案件。' : '正在读取案件…'}</p>
          ) : (
            <Overview
              dispatch={() => show('approval-dispatch')}
              rework={() => show('rework-report')}
              responses={() => show('responses')}
              directory={directory}
              search={filter.trim()}
              turn={setPage}
              role={me.role}
              label={stage}
              open={openCase}
              filter={queueFilter}
              change={changeQueue}
              loading={!directory}
            />
          )}
        </article>
      </div>
    </>
  );
}
function PlanForm({
  c,
  initiation,
  project,
  busy,
  close,
  save,
}: {
  c: Obj | null;
  initiation?: boolean;
  project: string;
  busy: boolean;
  close: () => void;
  save: (v: Obj) => Promise<void>;
}) {
  const [pack, setPack] = useState(c?.work_pack_version ?? CHANGE),
    p = c?.plan ?? (initiation ? { goal: c?.intake.expected } : {});
  const field = (label: string, key: string, def = '', type = 'text') => (
    <label>
      {label}
      <input name={key} required type={type} defaultValue={p[key] ?? def} />
    </label>
  );
  return (
    <form
      className="editor"
      onSubmit={(e) => {
        e.preventDefault();
        const form = new FormData(e.currentTarget);
        const f = Object.fromEntries(form) as Record<string, string>;
        let plan: Obj = { goal: f.goal, source_version: f.source_version };
        if (pack === CHANGE)
          Object.assign(plan, {
            criteria: form.getAll('criterion_id').map((id, i) => ({
              id,
              owner: form.getAll('criterion_owner')[i],
              acceptance: form.getAll('criterion_acceptance')[i],
              check: form.getAll('criterion_check')[i],
            })),
            scope: f.scope,
            recipient: f.recipient,
            hours: Number(f.hours),
            rate_minor: f.rate_minor,
            delivery_date: f.delivery_date,
            checks: f.checks.split(',').map((s) => s.trim()),
            repository: f.repository,
            base_commit: f.base_commit,
          });
        else
          Object.assign(plan, {
            applicant: f.applicant,
            lines: invoiceInputs(form),
          });
        void save(
          c
            ? { plan, reason: f.reason }
            : {
                work_pack_version: pack,
                source_system: f.system,
                source_id: f.source,
                project,
                plan,
              },
        );
      }}
    >
      <h1>{initiation ? '编制立项方案' : c ? '修订方案' : '新建案件'}</h1>
      {!c && (
        <>
          <label>
            工作包
            <select value={pack} onChange={(e) => setPack(e.target.value)}>
              {Object.entries(names).map(([k, n]) => (
                <option value={k} key={k}>
                  {n}
                </option>
              ))}
            </select>
          </label>
          {field('来源系统', 'system', 'service-desk')}
          {field('源单号', 'source')}
        </>
      )}
      {field('办理目标', 'goal')}
      {field('源单版本', 'source_version', 'v1')}
      {pack === CHANGE ? (
        <>
          <Criteria initial={p.criteria ?? []} />
          {field('交付范围', 'scope')}
          {field('接收方', 'recipient')}
          {field('工时（小时）', 'hours', '8', 'number')}
          {field('每小时费率（分）', 'rate_minor', '10000')}
          {field('交付日期', 'delivery_date', '', 'date')}
          {field('仓库', 'repository', 'pilot/repository')}
          {field('基线提交 SHA', 'base_commit')}
          <label>
            验收检查（逗号分隔）
            <input
              name="checks"
              required
              defaultValue={
                p.checks?.join(',') ?? 'message.present,message.changed'
              }
            />
          </label>
        </>
      ) : (
        <>
          {field('申请人', 'applicant')}
          <InvoiceEditor initial={p.lines} />
        </>
      )}
      {c && !initiation && field('修订原因', 'reason')}
      <div className="controls">
        <button disabled={busy}>
          {initiation
            ? '冻结并提交立项审批（7 天）'
            : c
              ? '保存方案'
              : '保存案件'}
        </button>
        <button type="button" className="secondary" onClick={close}>
          取消
        </button>
      </div>
    </form>
  );
}
createRoot(document.getElementById('root')!).render(<App />);
