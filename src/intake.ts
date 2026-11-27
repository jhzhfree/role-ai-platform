import type { PoolClient } from 'pg';
import {
  check,
  event,
  receiptView,
  str,
  uuid,
  type Actor,
  type Data,
  type Row,
} from './common';
import { pin } from './catalog';
import { CHANGE, plan } from './packs';
import { decision } from './commands';

export async function submitIntake(db: PoolClient, actor: Actor, b: Data) {
  const intake = {
    requester: actor.id,
    problem: str(b.problem, 'PROBLEM', 1000),
    impact: str(b.impact, 'IMPACT', 1000),
    expected: str(b.expected, 'EXPECTED', 1000),
  };
  const id = uuid();
  const pack_version = await pin(db, actor.tenant, CHANGE);
  const {
    rows: [c],
  } = await db.query(
    `INSERT INTO cases(tenant_id,id,project,pack,source_system,source_id,stage,version,data)
     VALUES ($1,$2,$3,$4,'employee-intake',$5,'INTAKE_REVIEW',0,$6) RETURNING *`,
    [
      actor.tenant,
      id,
      actor.project,
      CHANGE,
      'REQ-' + id,
      { intake, active: true, round: 1, pack_version },
    ],
  );
  await event(db, c, 'CaseCreated', actor.id, { intake });
  return receiptView(c);
}

const outcomes: Record<string, string> = {
  SUPPLEMENT: 'INTAKE_SUPPLEMENT',
  DEFER: 'INTAKE_DEFERRED',
  REJECT: 'CANCELED',
  RECOMMEND: 'INTAKE_PLANNING',
};
export async function intakeCommand(
  db: PoolClient,
  c: Row,
  actor: Actor,
  op: string,
  b: Data,
) {
  const intake = c.data.intake;
  check(intake && c.data.active, 409, 'INTAKE_NOT_READY');
  if (op === 'supplements') {
    check(actor.id === intake.requester, 403, 'REQUESTER_REQUIRED');
    check(c.stage === 'INTAKE_SUPPLEMENT', 409, 'INTAKE_NOT_READY');
    const note = str(b.note, 'NOTE', 2000);
    c.stage = 'INTAKE_REVIEW';
    await event(db, c, 'IntakeSupplemented', actor.id, { note });
  } else if (op === 'assessments') {
    check(actor.role === 'owner', 403, 'OWNER_REQUIRED');
    check(
      ['INTAKE_REVIEW', 'INTAKE_DEFERRED'].includes(c.stage),
      409,
      'INTAKE_NOT_READY',
    );
    check(
      typeof b.outcome === 'string' && Object.hasOwn(outcomes, b.outcome),
      400,
      'INVALID_OUTCOME',
    );
    const assessment = {
      outcome: b.outcome,
      note: str(b.note, 'NOTE', 2000),
      by: actor.id,
    };
    intake.assessment = assessment;
    c.stage = outcomes[b.outcome];
    if (b.outcome === 'REJECT') c.data.active = false;
    await event(db, c, 'IntakeAssessed', actor.id, assessment);
  } else {
    check(op === 'initiation' && actor.role === 'owner', 403, 'OWNER_REQUIRED');
    check(c.stage === 'INTAKE_PLANNING', 409, 'INTAKE_NOT_READY');
    c.data.plan = plan(CHANGE, b.plan);
    const { rows } = await db.query(
      "SELECT version,kind,actor,detail FROM history WHERE case_id=$1 AND kind IN ('IntakeAssessed','IntakeSupplemented') ORDER BY version",
      [c.id],
    );
    c.data.intake.assessment_record = rows;
    c.stage = 'ANALYZING';
    await event(db, c, 'IntakeHandedOff', actor.id, { goal: c.data.plan.goal });
    await decision(db, c, actor.id, b);
  }
  return receiptView(c);
}

// Deliberately return only applicant-visible business progress.
export async function intakeView(db: PoolClient, c: Row) {
  const { rows: updates } = await db.query(
    "SELECT version,kind,actor,detail,occurred_at FROM history WHERE case_id=$1 AND kind IN ('IntakeAssessed','IntakeSupplemented','IntakeHandedOff') ORDER BY version",
    [c.id],
  );
  return {
    ...receiptView(c),
    source_id: c.source_id,
    intake: {
      requester: c.data.intake.requester,
      problem: c.data.intake.problem,
      impact: c.data.intake.impact,
      expected: c.data.intake.expected,
    },
    updates,
    paused: !!c.data.hold,
    project_package:
      c.data.projectReceipt?.object_id ??
      c.data.projectReceipt?.external_id ??
      null,
  };
}
