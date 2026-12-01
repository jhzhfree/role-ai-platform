import { isReworkReason } from './rework-reasons';
import { changeReview } from './change-review';
import { caseReviews } from './receipt-reviews';
import type { PoolClient } from 'pg';
import {
  check,
  digest,
  event,
  getCase,
  hash,
  receiptView,
  str,
  uuid,
  type Actor,
  type Row,
  type Data,
} from './common';
import { pin } from './catalog';
import { candidate, CHANGE, EXPENSE, plan, snapshot } from './packs';

export async function create(db: PoolClient, a: Actor, b: Data) {
  const pack = str(b.work_pack_version, 'PACK'),
    system = str(b.source_system, 'SOURCE_SYSTEM', 120),
    source = str(b.source_id, 'SOURCE_ID', 160);
  check(
    a.role === 'owner' && b.project === a.project,
    403,
    'PROJECT_FORBIDDEN',
  );
  const pack_version = await pin(db, a.tenant, pack);
  const normalized = plan(pack, b.plan),
    identity = digest('source-input', { project: a.project, plan: normalized });
  const r = await db.query(
    `INSERT INTO cases(tenant_id,id,project,pack,source_system,source_id,stage,version,data)
    VALUES($1,$2,$3,$4,$5,$6,'RECEIVED',0,$7) ON CONFLICT(tenant_id,pack,source_system,source_id) DO NOTHING RETURNING *`,
    [
      a.tenant,
      uuid(),
      a.project,
      pack,
      system,
      source,
      {
        plan: normalized,
        pack_version,
        initialDigest: identity,
        active: true,
        round: 1,
      },
    ],
  );
  if (!r.rowCount) {
    const old = (
      await db.query(
        'SELECT * FROM cases WHERE pack=$1 AND source_system=$2 AND source_id=$3 AND project=$4',
        [pack, system, source, a.project],
      )
    ).rows[0];
    check(old && old.data.initialDigest === identity, 409, 'SOURCE_CONFLICT');
    return receiptView(old);
  }
  const c: Row = r.rows[0];
  await event(db, c, 'CaseCreated', a.id, { plan: normalized });
  return receiptView(c);
}
export async function prepare(
  db: PoolClient,
  c: Row,
  kind: string,
  slot: string,
  target: string,
  payload: Data,
) {
  const id = uuid(),
    bound = digest('action', { kind, target, payload });
  const r = await db.query(
    `INSERT INTO actions(tenant_id,case_id,revision,id,kind,slot,target,payload,digest,status)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'PREPARED') ON CONFLICT(tenant_id,case_id,slot,revision) DO NOTHING RETURNING id`,
    [c.tenant_id, c.id, c.revision, id, kind, slot, target, payload, bound],
  );
  if (r.rowCount) return id;
  const old = (
    await db.query(
      'SELECT id,digest FROM actions WHERE case_id=$1 AND revision=$2 AND slot=$3',
      [c.id, c.revision, slot],
    )
  ).rows[0];
  check(old.digest === bound, 409, 'ACTION_PAYLOAD_CONFLICT');
  return old.id as string;
}
export async function decision(db: PoolClient, c: Row, actor: string, b: Data) {
  check(
    c.data.active &&
      c.stage === 'ANALYZING' &&
      (c.pack === CHANGE || c.data.review?.exceptions.length),
    409,
    'DECISION_NOT_READY',
  );
  if (c.data.analysis)
    check(
      !c.data.analysis.blocked &&
        c.data.analysis.drafts.architect &&
        c.data.analysis.drafts.qa_designer,
      409,
      'ROLE_REVIEW_INCOMPLETE',
    );
  const expires = str(b.valid_until, 'VALID_UNTIL'),
    now = Date.now(),
    end = Date.parse(expires);
  check(
    end > now && end <= now + 31 * 86400000,
    400,
    'INVALID_APPROVAL_WINDOW',
  );
  const frozen = snapshot(c, new Date(end).toISOString()),
    bound = digest('approval', frozen),
    id = uuid();
  await db.query(
    'INSERT INTO approvals(tenant_id,case_id,revision,id,snapshot,digest) VALUES($1,$2,$3,$4,$5,$6)',
    [c.tenant_id, c.id, c.revision, id, frozen, bound],
  );
  await prepare(db, c, 'oa.request', 'oa/' + c.revision, 'oa', {
    decision_id: id,
    snapshot: frozen,
    digest: bound,
  });
  c.stage = 'AWAITING_DECISION';
  await event(db, c, 'ApprovalRequested', actor, {
    decision_id: id,
    digest: bound,
  });
  return { decision_id: id, digest: bound };
}
export async function amend(db: PoolClient, c: Row, actor: string, b: Data) {
  check(
    c.data.active && !['ACCEPTED', 'CANCELED', 'FINALIZING'].includes(c.stage),
    409,
    'PLAN_CLOSED',
  );
  const next = plan(c.pack, b.plan),
    reason = str(b.reason, 'REASON');
  await db.query(
    "UPDATE actions SET status='REVOKED' WHERE case_id=$1 AND status='PREPARED'",
    [c.id],
  );
  await db.query(
    "UPDATE approvals SET status='SUPERSEDED' WHERE case_id=$1 AND revision=$2",
    [c.id, c.revision],
  );
  c.revision++;
  c.stage = 'ANALYZING';
  const { initialDigest, projectReceipt, round, pack_version } = c.data;
  c.data = {
    active: true,
    plan: next,
    initialDigest,
    ...(c.data.intake ? { intake: c.data.intake } : {}),
    pack_version,
    projectReceipt,
    round: round + 1,
  };
  await event(db, c, 'PlanRevised', actor, { reason, plan: next });
}
export async function accept(db: PoolClient, c: Row, a: Actor, b: Data) {
  check(
    c.data.active && c.stage === 'AWAITING_ACCEPTANCE',
    409,
    'ACCEPTANCE_NOT_READY',
  );
  check(
    a.role === (c.pack === EXPENSE ? 'finance' : 'owner'),
    403,
    'REVIEWER_ROLE_REQUIRED',
  );
  const evidence = candidate(c);
  check(b.evidence_bundle_digest === evidence.digest, 409, 'CANDIDATE_CHANGED');
  check(
    b.outcome === 'ACCEPTED' || b.outcome === 'RETURNED',
    400,
    'INVALID_OUTCOME',
  );
  const softwareReturn = b.outcome === 'RETURNED' && c.pack === CHANGE;
  if (b.rework_reason !== undefined)
    check(
      softwareReturn && isReworkReason(b.rework_reason),
      400,
      'INVALID_REWORK_REASON',
    );
  if (b.criterion_id !== undefined)
    check(
      softwareReturn &&
        typeof b.criterion_id === 'string' &&
        evidence.bundle.plan.criteria?.some(
          (criterion: Data) => criterion.id === b.criterion_id,
        ),
      400,
      'INVALID_REWORK_CRITERION',
    );
  const record = {
    outcome: b.outcome,
    by: a.id,
    comment: str(b.comment, 'COMMENT'),
    at: new Date().toISOString(),
    digest: evidence.digest,
    ...(softwareReturn
      ? {
          plan_revision: c.revision,
          round: c.data.round,
          commit: evidence.bundle.draft?.commit,
          ...(b.rework_reason === undefined
            ? {}
            : { rework_reason: b.rework_reason }),
          ...(b.criterion_id === undefined
            ? {}
            : { criterion_id: b.criterion_id }),
        }
      : {}),
  };
  if (b.outcome === 'RETURNED') {
    if (c.pack === CHANGE) {
      c.data.round++;
      for (const key of ['artifact', 'draft', 'ci', 'task']) delete c.data[key];
      c.stage = 'IMPLEMENTING';
    } else {
      c.stage = 'NEEDS_REVISION';
    }
  } else {
    if (c.pack === CHANGE) {
      const {
        rows: [decision],
      } = await db.query(
        'SELECT id,status,digest,snapshot,instance FROM approvals WHERE case_id=$1 AND revision=$2',
        [c.id, c.revision],
      );
      check(
        !c.data.hold &&
          decision?.status === 'APPROVED' &&
          Date.parse(decision.snapshot.valid_until) > Date.now(),
        409,
        'APPROVAL_NOT_ACTIVE',
      );
      check(
        !(await changeReview(db, evidence.bundle, decision)).problems.length,
        409,
        'ACCEPTANCE_EVIDENCE_MISMATCH',
      );
    }
    c.data.acceptance = record;
    c.data.acceptedBundle = evidence;
    c.stage = 'FINALIZING';
    const kind = c.pack === CHANGE ? 'project.attach' : 'finance.handoff';
    await prepare(
      db,
      c,
      kind,
      kind,
      c.pack === CHANGE
        ? (c.data.projectReceipt.object_id ?? c.data.projectReceipt.external_id)
        : c.project,
      { evidence, acceptance: record },
    );
  }
  await event(db, c, 'HumanAcceptance', a.id, record);
}
export async function revoke(db: PoolClient, c: Row, actor: string, b: Data) {
  check(c.stage !== 'ACCEPTED' && c.data.active, 409, 'ALREADY_CLOSED');
  c.data.active = false;
  c.data.hold = str(b.reason, 'REASON');
  await db.query(
    "UPDATE actions SET status='REVOKED' WHERE case_id=$1 AND status='PREPARED'",
    [c.id],
  );
  await event(db, c, 'DelegationRevoked', actor, { reason: c.data.hold });
}
export async function lease(
  db: PoolClient,
  c: Row,
  a: Actor,
  op: string,
  b: Data,
) {
  const t = c.data.task,
    p = c.data.plan;
  check(
    a.role === 'node' && c.pack === CHANGE && c.data.active && t,
    409,
    'TASK_UNAVAILABLE',
  );
  if (op === 'complete' && t.completed) {
    check(
      t.node === a.id &&
        t.token === b.token &&
        t.generation === b.generation &&
        b.plan_revision === c.revision,
      409,
      'LEASE_STALE',
    );
    check(
      typeof b.content === 'string' &&
        hash(Buffer.from(b.content)) === c.data.artifact.sha256 &&
        b.sha256 === c.data.artifact.sha256 &&
        b.base_commit === p.base_commit,
      409,
      'ARTIFACT_MISMATCH',
    );
    return {
      task_id: t.id,
      case_id: c.id,
      generation: t.generation,
      plan_revision: c.revision,
      artifact: c.data.artifact,
    };
  }
  check(c.stage === 'IMPLEMENTING', 409, 'TASK_UNAVAILABLE');
  const {
    rows: [{ ms }],
  } = await db.query('SELECT extract(epoch FROM clock_timestamp())*1000 AS ms');
  const now = Number(ms);
  check(
    c.data.approved &&
      Date.parse(c.data.approved.valid_until) > now &&
      !c.data.hold,
    409,
    'AUTHORIZATION_EXPIRED',
  );
  if (op === 'claim') {
    check(b.capability === 'draft.patch', 400, 'CAPABILITY_MISMATCH');
    check(!t.completed && (!t.until || t.until <= now), 409, 'LEASE_BUSY');
    Object.assign(t, {
      node: a.id,
      generation: t.generation + 1,
      until: now + 90000,
      token: uuid(),
    });
  } else {
    check(
      t.node === a.id &&
        t.token === b.token &&
        t.generation === b.generation &&
        t.until > now &&
        !t.completed &&
        b.plan_revision === c.revision,
      409,
      'LEASE_STALE',
    );
    if (op === 'heartbeat') t.until = now + 90000;
    else {
      check(
        typeof b.content === 'string' &&
          b.content.length > 0 &&
          b.content.length <= 180000,
        400,
        'INVALID_PATCH',
      );
      const blob = Buffer.from(b.content);
      check(
        hash(blob) === b.sha256 && b.base_commit === p.base_commit,
        409,
        'ARTIFACT_MISMATCH',
      );
      const id = uuid();
      await db.query('INSERT INTO artifacts VALUES($1,$2,$3,$4,$5,$6)', [
        c.tenant_id,
        c.id,
        id,
        b.sha256,
        c.revision,
        blob,
      ]);
      c.data.artifact = {
        id,
        sha256: b.sha256,
        length: blob.length,
        base_commit: p.base_commit,
      };
      t.completed = true;
    }
  }
  await event(db, c, 'Lease' + op, a.id, {
    task: t.id,
    generation: t.generation,
    artifact: c.data.artifact ?? null,
  });
  return {
    task_id: t.id,
    case_id: c.id,
    generation: t.generation,
    token: t.token,
    expires_at: new Date(t.until).toISOString(),
    plan_revision: c.revision,
    base_commit: p.base_commit,
    goal: p.goal,
    artifact: c.data.artifact,
  };
}
export async function view(db: PoolClient, c: Row) {
  const history = (
    await db.query(
      'SELECT version,kind,actor,occurred_at,detail FROM history WHERE case_id=$1 ORDER BY version',
      [c.id],
    )
  ).rows;
  const actions = (
    await db.query(
      'SELECT id,kind,revision,status,slot,receipt FROM actions WHERE case_id=$1 ORDER BY revision,kind',
      [c.id],
    )
  ).rows;
  const approvals = (
    await db.query(
      'SELECT id,revision,digest,status,instance,snapshot,observation FROM approvals WHERE case_id=$1 ORDER BY revision',
      [c.id],
    )
  ).rows;
  const usage = (
    await db.query(
      'SELECT role,revision,status,model,estimate_minor,actual_minor,provider_id FROM usage_runs WHERE case_id=$1 ORDER BY created_at',
      [c.id],
    )
  ).rows;
  const { task, ...data } = c.data;
  const currentCandidate =
    c.stage === 'AWAITING_ACCEPTANCE' ? candidate(c) : null;
  const evidence = currentCandidate ?? c.data.acceptedBundle;
  const decision =
    evidence && approvals.find((d) => d.id === evidence.bundle.approval?.id);
  const review =
    c.pack === CHANGE && evidence
      ? await changeReview(db, evidence.bundle, decision)
      : null;
  return {
    ...receiptView(c),
    project: c.project,
    work_pack_version: c.pack,
    source_system: c.source_system,
    source_id: c.source_id,
    ...data,
    usage,
    task: task
      ? {
          id: task.id,
          completed: !!task.completed,
          generation: task.generation,
        }
      : null,
    candidate: currentCandidate,
    change_review: review && {
      ...review,
      approval_active:
        !!decision &&
        decision.status === 'APPROVED' &&
        !c.data.hold &&
        c.data.active &&
        Date.parse(decision.snapshot.valid_until) > Date.now(),
    },
    history,
    receipt_reviews: await caseReviews(db, c.id),
    actions,
    approvals,
  };
}
export async function idempotent(
  db: PoolClient,
  a: Actor,
  path: string,
  key: string,
  body: Data,
  run: () => Promise<Data>,
  caseId?: string,
) {
  const identity = [a.tenant, a.id, path, key];
  const bound = digest('request', body);
  await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
    JSON.stringify(identity),
  ]);
  const prev = (
    await db.query(
      'SELECT * FROM requests WHERE actor=$1 AND route=$2 AND key=$3',
      [a.id, path, key],
    )
  ).rows[0];
  if (prev) {
    if (prev.case_id) {
      const current = await getCase(db, prev.case_id, a.project);
      check(
        a.role !== 'finance' || current.pack === EXPENSE,
        404,
        'CASE_NOT_FOUND',
      );
      if (path.endsWith('/acceptances')) {
        check(
          a.role === (current.pack === EXPENSE ? 'finance' : 'owner'),
          403,
          'REVIEWER_ROLE_REQUIRED',
        );
      }
    }
    check(prev.digest === bound, 409, 'IDEMPOTENCY_CONFLICT');
    return prev.result as Data;
  }
  const result = await run();
  await db.query('INSERT INTO requests VALUES($1,$2,$3,$4,$5,$6,$7)', [
    ...identity,
    bound,
    caseId ?? result.case_id ?? null,
    result,
  ]);
  return result;
}
