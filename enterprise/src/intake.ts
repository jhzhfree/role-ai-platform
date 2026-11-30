import type { PoolClient } from 'pg';
import {
  check,
  event,
  env,
  project,
  receiptView,
  str,
  uuid,
  type Actor,
  type Data,
  type Row,
} from './common';
import { intakeMilestones } from './intake-milestones';
import { pin } from './catalog';
import { CHANGE, plan } from './packs';
import { decision } from './commands';

export async function submitIntake(db: PoolClient, actor: Actor, b: Data) {
  const intake = {
    ...(actor.id.startsWith('paperclip/') && b.source_issue
      ? { source_issue: b.source_issue }
      : {}),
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
     VALUES ($1,$2,$3,$4,'employee-intake',$5,'INTAKE_REVIEW',0,$6) ON CONFLICT (tenant_id,pack,source_system,source_id) DO NOTHING RETURNING *`,
    [
      actor.tenant,
      id,
      actor.project,
      CHANGE,
      intake.source_issue
        ? 'PC-' + str(intake.source_issue.id, 'ISSUE_ID', 36)
        : 'REQ-' + id,
      { intake, active: true, round: 1, pack_version },
    ],
  );
  if (!c) {
    const prior = (
      await db.query(
        "SELECT * FROM cases WHERE pack=$1 AND source_system='employee-intake' AND source_id=$2 AND project=$3",
        [CHANGE, 'PC-' + intake.source_issue.id, actor.project],
      )
    ).rows[0];
    check(
      prior &&
        prior.data.intake.requester === actor.id &&
        prior.data.intake.problem === intake.problem &&
        prior.data.intake.impact === intake.impact &&
        prior.data.intake.expected === intake.expected,
      409,
      'ISSUE_ALREADY_LINKED',
    );
    return receiptView(prior);
  }
  await event(db, c, 'CaseCreated', actor.id, { intake });
  return receiptView(c);
}

const outcomes: Record<string, string> = {
  SUPPLEMENT: 'INTAKE_SUPPLEMENT',
  DEFER: 'INTAKE_DEFERRED',
  REJECT: 'CANCELED',
  RECOMMEND: 'INTAKE_PLANNING',
};
export function localTransferTargets(actor: Actor): string[] {
  check(
    actor.role === 'owner' && actor.project === project,
    403,
    'OWNER_REQUIRED',
  );
  if (process.env.AUTH_MODE === 'paperclip') return [];
  const owners =
    process.env.AUTH_MODE === 'oidc'
      ? Object.entries(JSON.parse(env('OIDC_SUBJECT_ROLES')))
          .filter(([, role]) => role === 'owner')
          .map(([id]) => 'oidc/' + id)
      : [
          'project-owner',
          ...(process.env.SECOND_OWNER_TOKEN ? ['project-deputy'] : []),
        ];
  return owners.filter((id) => id !== actor.id).sort();
}
export async function intakeCommand(
  db: PoolClient,
  c: Row,
  actor: Actor,
  op: string,
  b: Data,
) {
  const intake = c.data.intake;
  check(intake && c.data.active, 409, 'INTAKE_NOT_READY');
  const assignee = c.data.intake_owner;
  if (op === 'intake-claim') {
    check(actor.role === 'owner', 403, 'OWNER_REQUIRED');
    check(c.stage.startsWith('INTAKE_'), 409, 'INTAKE_NOT_READY');
    check(
      ['claim', 'release', 'transfer'].includes(b.operation),
      400,
      'INVALID_CLAIM_OPERATION',
    );
    if (b.operation === 'claim') {
      check(!assignee || assignee === actor.id, 409, 'INTAKE_ALREADY_CLAIMED');
      if (!assignee) {
        c.data.intake_owner = actor.id;
        await event(db, c, 'IntakeClaimed', actor.id);
      }
    } else if (b.operation === 'transfer') {
      check(assignee === actor.id, 409, 'INTAKE_CLAIM_REQUIRED');
      const to = str(b.to, 'TRANSFER_TARGET', 500);
      const eligible =
        process.env.AUTH_MODE === 'paperclip'
          ? actor.transfer?.case_id === c.id && actor.transfer.to === to
          : localTransferTargets(actor).includes(to);
      check(eligible && to !== actor.id, 409, 'TRANSFER_TARGET_UNAVAILABLE');
      c.data.intake_owner = to;
      await event(db, c, 'IntakeTransferred', actor.id, { to });
    } else {
      check(assignee === actor.id, 409, 'INTAKE_CLAIM_REQUIRED');
      delete c.data.intake_owner;
      await event(db, c, 'IntakeReleased', actor.id);
    }
    return receiptView(c);
  }
  if (op === 'assessments' || op === 'initiation')
    check(!assignee || assignee === actor.id, 409, 'INTAKE_ALREADY_CLAIMED');
  if (op === 'feedback') {
    check(
      actor.id === intake.requester &&
        c.data.delivery?.status === 'CLOSED' &&
        !c.data.delivery.applicant_feedback,
      409,
      'FEEDBACK_NOT_READY',
    );
    c.data.delivery.applicant_feedback = {
      by: actor.id,
      note: str(b.note, 'FEEDBACK', 2000),
      at: new Date().toISOString(),
    };
    await event(
      db,
      c,
      'ApplicantFeedback',
      actor.id,
      c.data.delivery.applicant_feedback,
    );
  } else if (op === 'supplements') {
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
    if (b.outcome === 'REJECT') {
      c.data.active = false;
      delete c.data.intake_owner;
    }
    await event(db, c, 'IntakeAssessed', actor.id, assessment);
  } else {
    check(op === 'initiation' && actor.role === 'owner', 403, 'OWNER_REQUIRED');
    check(c.stage === 'INTAKE_PLANNING', 409, 'INTAKE_NOT_READY');
    delete c.data.intake_owner;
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
    "SELECT version,kind,actor,detail,occurred_at FROM history WHERE case_id=$1 AND kind IN ('IntakeAssessed','IntakeSupplemented','IntakeHandedOff','IntakeClaimed','IntakeReleased','IntakeTransferred') ORDER BY version",
    [c.id],
  );
  return {
    ...receiptView(c),
    source_id: c.source_id,
    intake_owner: c.data.intake_owner ?? null,
    intake: {
      source_issue: c.data.intake.source_issue,
      requester: c.data.intake.requester,
      problem: c.data.intake.problem,
      impact: c.data.intake.impact,
      expected: c.data.intake.expected,
    },
    updates,
    milestones: await intakeMilestones(db, c),
    delivery_progress: c.data.delivery && {
      status: c.data.delivery.status,
      feedback: c.data.delivery.closure?.feedback,
      applicant_feedback: c.data.delivery.applicant_feedback,
    },
    paused: !!c.data.hold,
    project_package:
      c.data.projectReceipt?.object_id ??
      c.data.projectReceipt?.external_id ??
      null,
  };
}
