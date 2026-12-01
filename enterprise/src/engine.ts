import { execFile } from 'node:child_process';
import { join } from 'node:path';
import type { PoolClient } from 'pg';
import {
  check,
  digest,
  event,
  getCase,
  project,
  rpc,
  tenant,
  tx,
  uuid,
  type Data,
  type Row,
} from './common';
import {
  analyze,
  finishAnalysis,
  reserveAnalysis,
  type AnalysisJob,
} from './analysis';
import { pendingLookup, finishLookup } from './receipt-reviews';
import { checkResults } from './change-review';
import { prepare } from './commands';
import { CHANGE, EXPENSE } from './packs';

type Effect = {
  id: string;
  case_id: string;
  revision: number;
  kind: string;
  slot: string;
  target: string;
  payload: Data;
  digest: string;
  status: string;
  due: boolean;
};
type Job =
  | { type: 'analysis'; run: AnalysisJob }
  | { type: 'effect'; a: Effect; send: boolean; request?: string }
  | { type: 'oa'; instance: string }
  | { type: 'ci'; draft: Data }
  | { type: 'review'; plan: Data; revision: number };
const worker = 'connector-worker';
const terminal = (c: Row) => ['ACCEPTED', 'CANCELED'].includes(c.stage);
const authLive = (c: Row) =>
  c.data.approved && Date.parse(c.data.approved.valid_until) > Date.now();
async function hold(db: PoolClient, c: Row, reason: string, action?: string) {
  if (action && c.data.hold && c.data.receiptHold?.action !== action) return;
  if (c.data.hold === reason) return;
  if (action) c.data.receiptHold = { action, reason };
  else delete c.data.receiptHold;
  c.data.hold = reason;
  await event(db, c, 'AttentionRequired', worker, {
    reason,
    ...(action ? { action } : {}),
  });
}
async function next(
  db: PoolClient,
  c: Row,
  onlyId?: string,
  lookupOnly = false,
): Promise<Job | null> {
  const pending = (
    await db.query(
      `SELECT *, deadline<=clock_timestamp() AS due FROM actions WHERE case_id=$1
    AND status IN ('DISPATCHING','UNKNOWN','PREPARED') ORDER BY CASE status WHEN 'PREPARED' THEN 1 ELSE 0 END,revision,id`,
      [c.id],
    )
  ).rows as Effect[];
  const a = pending[0];
  if (onlyId && (!a || a.id !== onlyId)) return null;
  if (a && a.status !== 'PREPARED') {
    if (a.status === 'DISPATCHING' && !a.due) return null;
    if (a.status === 'DISPATCHING') {
      await db.query("UPDATE actions SET status='UNKNOWN' WHERE id=$1", [a.id]);
      await event(db, c, 'ActionUnknown', worker, { action: a.id });
    }
    return {
      type: 'effect',
      a,
      send: false,
      request: await pendingLookup(db, c.id, a.id),
    };
  }
  if (c.data.cancelRequested && !terminal(c)) {
    c.stage = 'CANCELED';
    await event(db, c, 'CancellationSettled', worker);
    return null;
  }
  if (terminal(c) || !c.data.active || c.data.hold || lookupOnly) return null;
  if (a) {
    const approved = c.data.approved;
    if (
      a.revision !== c.revision ||
      (a.kind === 'oa.request' &&
        !(Date.parse(a.payload.snapshot?.valid_until) > Date.now())) ||
      (a.kind !== 'oa.request' &&
        !(a.kind === 'finance.handoff' && !c.data.review?.exceptions.length) &&
        (!authLive(c) || !approved.permitted_actions.includes(a.kind)))
    ) {
      await db.query("UPDATE actions SET status='REVOKED' WHERE id=$1", [a.id]);
      c.stage = 'NEEDS_REVISION';
      await hold(db, c, '审批已过期或动作范围已变更，请修订方案重新请示');
      return null;
    }
    if (a.kind === 'project.attach' || a.kind === 'finance.handoff') {
      check(
        c.data.acceptance?.digest === a.payload.evidence.digest &&
          a.payload.acceptance.by === c.data.acceptance.by,
        409,
        'ACCEPTANCE_REQUIRED',
      );
    }
    await db.query(
      "UPDATE actions SET status='DISPATCHING',deadline=clock_timestamp()+interval '8 seconds' WHERE id=$1",
      [a.id],
    );
    await event(db, c, 'DispatchReserved', worker, {
      action: a.id,
      kind: a.kind,
    });
    return { type: 'effect', a, send: true };
  }
  if (onlyId) return null;
  if (
    c.pack === CHANGE &&
    c.stage === 'ANALYZING' &&
    c.data.analysis?.requested
  ) {
    const run = await reserveAnalysis(db, c);
    return run ? { type: 'analysis', run } : null;
  }
  if (c.pack === EXPENSE && c.stage === 'ANALYZING' && !c.data.review)
    return { type: 'review', plan: c.data.plan, revision: c.revision };
  if (c.stage === 'AWAITING_DECISION') {
    const d = (
      await db.query(
        'SELECT instance,snapshot FROM approvals WHERE case_id=$1 AND revision=$2',
        [c.id, c.revision],
      )
    ).rows[0];
    if (d && Date.parse(d.snapshot.valid_until) <= Date.now()) {
      await hold(db, c, 'OA 请示已到期，请修订方案');
      return null;
    }
    if (d?.instance) return { type: 'oa', instance: d.instance };
    return null;
  }
  if (c.pack === CHANGE && c.stage === 'IMPLEMENTING') {
    if (!authLive(c)) {
      await hold(db, c, '批准已到期，请修订方案重新请示');
      return null;
    }
    if (c.data.projectRevision !== c.revision) {
      const old = c.data.projectReceipt,
        kind = old ? 'project.amend' : 'project.create';
      await prepare(
        db,
        c,
        kind,
        old ? 'project.amend/' + c.revision : 'CREATE_PROJECT_PACKAGE',
        old?.object_id ?? old?.external_id ?? c.project,
        {
          project: c.project,
          prior_receipt: old ?? null,
          approval: c.data.approved,
          plan: c.data.plan,
        },
      );
      await event(db, c, 'ProjectWritePrepared', worker);
      return null;
    }
    if (!c.data.task) {
      c.data.task = { id: uuid(), generation: 0 };
      await event(db, c, 'TaskReady', worker, { task: c.data.task.id });
      return null;
    }
    if (c.data.artifact && !c.data.draft) {
      await prepare(
        db,
        c,
        'git.draft',
        'draft/' + c.revision + '/' + c.data.round,
        c.data.plan.repository,
        {
          artifact: c.data.artifact,
          base_commit: c.data.plan.base_commit,
          checks: c.data.plan.checks,
          approval: c.data.approved,
          round: c.data.round,
        },
      );
      await event(db, c, 'DraftPrepared', worker);
      return null;
    }
    if (c.data.draft && !c.data.ci) return { type: 'ci', draft: c.data.draft };
  }
  return null;
}
async function confirm(db: PoolClient, c: Row, a: Effect, r: Data) {
  const current = (
    await db.query('SELECT status FROM actions WHERE id=$1 FOR UPDATE', [a.id])
  ).rows[0];
  if (current.status === 'CONFIRMED' || current.status === 'FAILED_NO_EFFECT')
    return current.status;
  if (
    r.key !== a.id ||
    r.digest !== a.digest ||
    r.target !== a.target ||
    r.kind !== a.kind ||
    typeof r.external_id !== 'string' ||
    !r.external_id
  ) {
    await hold(db, c, '连接器回执与冻结动作不一致', a.id);
    return 'MISMATCH';
  }
  if (
    r.outcome !== 'FAILED_NO_EFFECT' &&
    a.kind === 'git.draft' &&
    (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(r.commit) ||
      r.base_commit !== a.payload.base_commit ||
      r.artifact_sha256 !== a.payload.artifact.sha256)
  ) {
    await hold(db, c, '草稿回执与提交基线不一致', a.id);
    return 'MISMATCH';
  }
  const priorHold = c.data.receiptHold;
  if (priorHold?.action === a.id) {
    if (c.data.active && c.data.hold === priorHold.reason) delete c.data.hold;
    delete c.data.receiptHold;
  }
  if (r.outcome === 'FAILED_NO_EFFECT') {
    await db.query("UPDATE actions SET status='FAILED_NO_EFFECT' WHERE id=$1", [
      a.id,
    ]);
    if (c.revision === a.revision) {
      if (a.kind === 'git.draft') {
        c.data.round++;
        for (const k of ['task', 'artifact', 'draft', 'ci']) delete c.data[k];
      } else if (c.data.active) {
        if (c.stage === 'FINALIZING') c.stage = 'NEEDS_REVISION';
        await hold(db, c, '下游已确认未受理，请修订方案');
      }
    }
    await event(db, c, 'ActionRejected', worker, { action: a.id, proof: r });
    return 'FAILED_NO_EFFECT';
  }
  await db.query(
    "UPDATE actions SET status='CONFIRMED',receipt=$2,receipt_id=$3 WHERE id=$1",
    [a.id, r, r.external_id],
  );
  if (a.kind === 'oa.request')
    await db.query('UPDATE approvals SET instance=$2 WHERE id=$1', [
      a.payload.decision_id,
      r.external_id,
    ]);
  if (a.kind === 'project.create' || a.kind === 'project.amend') {
    c.data.projectReceipt = r;
    c.data.projectRevision = a.revision;
  }
  if (c.revision === a.revision) {
    if (a.kind === 'git.draft') c.data.draft = r;
    if (a.kind === 'project.attach' || a.kind === 'finance.handoff') {
      c.data.finalReceipt = r;
      c.data.finalDigest = digest('final', {
        candidate: c.data.acceptedBundle,
        acceptance: c.data.acceptance,
        receipt: r,
      });
      c.stage = c.data.cancelRequested ? 'CANCELED' : 'ACCEPTED';
    }
  }
  await event(db, c, 'ActionConfirmed', worker, { action: a.id, receipt: r });
  return 'CONFIRMED';
}
async function observe(db: PoolClient, c: Row, instance: string, r: Data) {
  const d = (
    await db.query(
      'SELECT * FROM approvals WHERE case_id=$1 AND instance=$2 FOR UPDATE',
      [c.id, instance],
    )
  ).rows[0];
  if (!d) return;
  if (c.revision !== d.revision || d.status === 'SUPERSEDED') {
    const processed = await db.query(
      'UPDATE inbox SET processed_at=now() WHERE instance=$1 AND processed_at IS NULL',
      [instance],
    );
    if (processed.rowCount)
      await event(db, c, 'PriorDecisionObserved', worker, {
        instance,
        revision: d.revision,
        observation: r,
      });
    return;
  }
  if (r.instance !== instance || r.digest !== d.digest) {
    await hold(db, c, 'OA 回查未能绑定冻结快照');
    return;
  }
  await db.query(
    'UPDATE inbox SET processed_at=now() WHERE instance=$1 AND processed_at IS NULL',
    [instance],
  );
  if (r.status === 'PENDING') return;
  if (
    !['APPROVED', 'REJECTED', 'REVOKED'].includes(r.status) ||
    typeof r.approver !== 'string' ||
    !r.approver ||
    !Number.isSafeInteger(r.version)
  ) {
    await hold(db, c, 'OA 回查缺少权威结论或审批人');
    return;
  }
  if (d.observation && r.version <= d.observation.version) {
    if (
      r.version === d.observation.version &&
      d.observation.status !== r.status
    )
      await hold(db, c, '同一 OA 版本存在冲突结论');
    return;
  }
  await db.query('UPDATE approvals SET status=$2,observation=$3 WHERE id=$1', [
    d.id,
    r.status,
    r,
  ]);
  if (
    r.status === 'APPROVED' &&
    c.stage === 'AWAITING_DECISION' &&
    Date.parse(d.snapshot.valid_until) > Date.now()
  ) {
    c.data.approved = {
      id: d.id,
      instance,
      digest: d.digest,
      valid_until: d.snapshot.valid_until,
      permitted_actions: d.snapshot.permitted_actions,
      observation: r,
    };
    c.stage = c.pack === EXPENSE ? 'AWAITING_ACCEPTANCE' : 'IMPLEMENTING';
  } else if (r.status !== 'APPROVED' || !authLive(c)) {
    delete c.data.approved;
    c.data.hold = '审批已驳回、撤销或过期，请修订方案';
    if (!terminal(c)) c.stage = 'NEEDS_REVISION';
  }
  await event(db, c, 'DecisionObserved', worker, {
    decision_id: d.id,
    observation: r,
  });
}
async function review(plan: Data): Promise<Data> {
  return new Promise((resolve, reject) => {
    const proc = execFile(
      'python3',
      [join(__dirname, '../worker/expense.py')],
      { timeout: 5000, maxBuffer: 256000 },
      (err, out) => {
        if (err) reject(err);
        else {
          try {
            resolve(JSON.parse(out));
          } catch (e) {
            reject(e);
          }
        }
      },
    );
    proc.stdin!.end(JSON.stringify(plan));
  });
}
export async function advance(
  caseId: string,
  onlyId?: string,
  lookupOnly = false,
) {
  const locked = <T>(fn: (db: PoolClient, c: Row) => Promise<T>) =>
    tx(tenant, async (db) => fn(db, await getCase(db, caseId, project, true)));
  // Re-read the authority before reserving a new external write or processing a callback.
  const probe = await locked(async (db, c) => {
    if (terminal(c) || !c.data.active) return null;
    const unsettled = await db.query(
      "SELECT 1 FROM actions WHERE case_id=$1 AND status IN ('DISPATCHING','UNKNOWN')",
      [caseId],
    );
    if (unsettled.rowCount) return null;
    const late = await db.query(
      'SELECT d.instance FROM approvals d JOIN inbox i ON i.instance=d.instance WHERE d.case_id=$1 AND d.revision<>$2 AND i.processed_at IS NULL LIMIT 1',
      [caseId, c.revision],
    );
    if (late.rowCount) return late.rows[0].instance as string;
    const r = await db.query(
      `SELECT instance FROM approvals d WHERE case_id=$1 AND revision=$2 AND instance IS NOT NULL
      AND (EXISTS(SELECT 1 FROM inbox i WHERE i.instance=d.instance AND i.processed_at IS NULL)
      OR (d.status='APPROVED' AND EXISTS(SELECT 1 FROM actions a WHERE a.case_id=d.case_id AND a.status='PREPARED')))`,
      [caseId, c.revision],
    );
    return r.rows[0]?.instance as string | undefined;
  });
  if (probe) {
    const r = await rpc('/oa/' + encodeURIComponent(probe));
    if (!r) throw Error('审批实例等待回查');
    await locked((db, c) => observe(db, c, probe, r));
  }
  const step = await locked(async (db, c) => {
    const job = await next(db, c, onlyId, lookupOnly);
    const waitingForInput =
      [
        'RECEIVED',
        'INTAKE_REVIEW',
        'INTAKE_SUPPLEMENT',
        'INTAKE_DEFERRED',
        'INTAKE_PLANNING',
        'NEEDS_REVISION',
        'AWAITING_ACCEPTANCE',
      ].includes(c.stage) ||
      (c.stage === 'ANALYZING' &&
        c.pack === CHANGE &&
        !c.data.analysis?.requested);
    const waitingForPerson =
      !job &&
      waitingForInput &&
      !(
        await db.query(
          "SELECT 1 FROM actions WHERE case_id=$1 AND status IN ('PREPARED','DISPATCHING','UNKNOWN') LIMIT 1",
          [c.id],
        )
      ).rowCount;
    return { terminal: terminal(c), job, waitingForPerson };
  });
  const j = step.job;
  if (!j)
    return { terminal: step.terminal, waitingForPerson: step.waitingForPerson };
  if (j.type === 'effect') {
    const a = j.a;
    let r: Data | null;
    try {
      r = j.send
        ? await rpc('/effects', {
            case_id: caseId,
            key: a.id,
            kind: a.kind,
            target: a.target,
            digest: a.digest,
            payload: a.payload,
          })
        : await rpc('/effects/' + a.id);
    } catch (err) {
      if (!j.send) {
        if (j.request)
          await locked((db, c) =>
            finishLookup(db, c, a.id, 'UNAVAILABLE', j.request),
          );
        throw err;
      }
      await locked(async (db, c) => {
        const u = await db.query(
          "UPDATE actions SET status='UNKNOWN' WHERE id=$1 AND status='DISPATCHING'",
          [a.id],
        );
        if (u.rowCount)
          await event(db, c, 'ActionUnknown', worker, { action: a.id });
      });
      return { terminal: false };
    }
    if (r || j.request)
      await locked(async (db, c) => {
        const result = r ? await confirm(db, c, a, r) : 'NOT_FOUND';
        await finishLookup(db, c, a.id, result, j.request);
      });
  } else if (j.type === 'oa') {
    const r = await rpc('/oa/' + encodeURIComponent(j.instance));
    if (r) await locked((db, c) => observe(db, c, j.instance, r));
  } else if (j.type === 'analysis') {
    const result = await analyze(j.run).catch(() => null);
    await locked((db, c) => finishAnalysis(db, c, j.run, result));
  } else if (j.type === 'review') {
    const result = await review(j.plan);
    await locked(async (db, c) => {
      if (
        c.revision !== j.revision ||
        c.data.review ||
        !c.data.active ||
        c.stage !== 'ANALYZING'
      )
        return;
      for (const invoice of [
        ...new Set<string>(
          result.fields.map((f: Data) => f.invoice).filter(Boolean),
        ),
      ].sort()) {
        await db.query(
          'INSERT INTO invoice_claims VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',
          [tenant, c.project, invoice, c.id],
        );
        const prior = (
          await db.query(
            'SELECT case_id FROM invoice_claims WHERE project=$1 AND invoice=$2',
            [c.project, invoice],
          )
        ).rows[0];
        if (prior.case_id !== c.id)
          result.exceptions.push({
            invoice,
            rule: 'previous_case_candidate',
            prior_case_id: prior.case_id,
          });
      }
      c.data.review = result;
      if (!result.exceptions.length) c.stage = 'AWAITING_ACCEPTANCE';
      await event(db, c, 'ExpenseReviewed', 'document-worker', {
        review: result,
      });
    });
  } else {
    const r = await rpc('/ci/' + encodeURIComponent(j.draft.external_id));
    if (!r || r.status === 'PENDING') return { terminal: false };
    await locked(async (db, c) => {
      if (
        c.data.draft?.key !== j.draft.key ||
        c.data.ci ||
        !c.data.active ||
        c.stage !== 'IMPLEMENTING'
      )
        return;
      const checks = checkResults(c.data.plan.checks, r.checks);
      if (
        r.commit !== j.draft.commit ||
        r.repository !== c.data.plan.repository ||
        r.config !== (process.env.GITLAB_CONTROL_SHA ?? 'protected/pilot@1') ||
        !r.run_id ||
        !/^[0-9a-f]{64}$/.test(r.artifact_sha256) ||
        !Array.isArray(r.checks) ||
        checks.some((c) => c.result === 'MISSING' || c.result === 'AMBIGUOUS')
      ) {
        await hold(db, c, 'CI 证明与冻结测试集或指定提交不一致');
        return;
      }
      const testedRound = c.data.round;
      if (r.status === 'PASSED' && checks.every((c) => c.result === 'PASSED')) {
        c.data.ci = r;
        c.stage = 'AWAITING_ACCEPTANCE';
      } else {
        c.data.round++;
        for (const k of ['task', 'artifact', 'draft', 'ci']) delete c.data[k];
      }
      await event(db, c, 'IndependentCIObserved', worker, {
        result: r,
        plan_revision: c.revision,
        round: testedRound,
        outcome: c.stage === 'AWAITING_ACCEPTANCE' ? 'PASSED' : 'REWORK',
      });
    });
  }
  return { terminal: false };
}
