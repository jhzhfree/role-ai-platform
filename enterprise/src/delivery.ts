import type { PoolClient } from 'pg';
import { check, event, str, type Data, type Row } from './common';
import { CHANGE, commit } from './packs';

function instant(value: unknown) {
  const text = str(value, 'TIMESTAMP', 40);
  check(/T.*(?:Z|[+-]\d{2}:\d{2})$/i.test(text), 400, 'TIMEZONE_REQUIRED');
  const ms = Date.parse(text);
  check(
    Number.isFinite(ms) && ms <= Date.now() + 30000,
    400,
    'INVALID_TIMESTAMP',
  );
  return new Date(ms).toISOString();
}

export async function delivery(
  db: PoolClient,
  c: Row,
  actor: string,
  input: Data,
  receipt: Data | null,
) {
  check(
    c.pack === CHANGE && c.stage === 'ACCEPTED' && c.data.finalReceipt,
    409,
    'SIGNOFF_REQUIRED',
  );
  const d = c.data.delivery ?? { status: 'READY', deployments: [] };
  const expected = c.data.acceptedBundle.bundle.draft.commit;
  if (input.operation === 'deploy' || input.operation === 'rollback') {
    check(
      receipt &&
        receipt.id === input.receipt_id &&
        receipt.case_id === c.id &&
        receipt.project === c.project &&
        receipt.environment === 'production' &&
        receipt.status === 'success' &&
        receipt.operation === input.operation &&
        receipt.repository === c.data.acceptedBundle.bundle.plan.repository,
      409,
      'DEPLOYMENT_PROOF_INVALID',
    );
    check(
      !d.deployments.some((x: Data) => x.id === receipt.id),
      409,
      'DEPLOYMENT_ALREADY_RECORDED',
    );
    const previous = commit(receipt.previous_commit);
    const deployed = commit(receipt.commit);
    const artifact = receipt.release_artifact_sha256;
    const priorArtifact = receipt.previous_artifact_sha256;
    check(
      typeof artifact === 'string' &&
        /^[a-f0-9]{64}$/.test(artifact) &&
        typeof priorArtifact === 'string' &&
        /^[a-f0-9]{64}$/.test(priorArtifact),
      409,
      'RELEASE_ARTIFACT_REQUIRED',
    );
    const time = instant(receipt.finished_at);
    const last = d.deployments.at(-1);
    check(
      !last || Date.parse(last.finished_at) <= Date.parse(time),
      409,
      'STALE_DEPLOYMENT',
    );
    if (input.operation === 'deploy') {
      check(
        ['READY', 'ROLLED_BACK'].includes(d.status) &&
          deployed === expected &&
          artifact ===
            c.data.acceptedBundle.bundle.ci.release_artifact_sha256 &&
          (!last ||
            (previous === last.commit &&
              priorArtifact === last.release_artifact_sha256)),
        409,
        'DEPLOYMENT_VERSION_MISMATCH',
      );
      d.status = 'OBSERVING';
      delete d.observation;
    } else {
      check(
        ['OBSERVING', 'INCIDENT'].includes(d.status) &&
          last &&
          receipt.rollback_of === last.id &&
          previous === last.commit &&
          deployed === last.previous_commit &&
          artifact === last.previous_artifact_sha256 &&
          priorArtifact === last.release_artifact_sha256,
        409,
        'ROLLBACK_TARGET_MISMATCH',
      );
      d.status = 'ROLLED_BACK';
    }
    d.deployments.push({
      id: receipt.id,
      operation: input.operation,
      commit: deployed,
      previous_commit: previous,
      release_artifact_sha256: artifact,
      previous_artifact_sha256: priorArtifact,
      finished_at: time,
      environment: receipt.environment,
      rollback_of: receipt.rollback_of ?? null,
      by: actor,
    });
  } else if (input.operation === 'observe') {
    check(
      d.status === 'OBSERVING' &&
        input.deployment_id === d.deployments.at(-1).id,
      409,
      'OBSERVATION_NOT_READY',
    );
    const start = instant(input.started_at),
      end = instant(input.ended_at);
    check(
      start >= d.deployments.at(-1).finished_at && end > start,
      400,
      'INVALID_OBSERVATION_WINDOW',
    );
    check(
      ['PASS', 'INCIDENT'].includes(input.result),
      400,
      'INVALID_OBSERVATION',
    );
    d.observation = {
      deployment_id: input.deployment_id,
      started_at: start,
      ended_at: end,
      technical: str(input.technical, 'TECHNICAL_METRIC'),
      business: str(input.business, 'BUSINESS_METRIC'),
      reference: str(input.reference, 'MONITOR_REFERENCE'),
      result: input.result,
      by: actor,
    };
    if (input.result === 'INCIDENT')
      d.observation.incident = str(input.incident, 'INCIDENT');
    (d.observations ??= []).push(d.observation);
    d.status = input.result === 'PASS' ? 'AWAITING_CLOSURE' : 'INCIDENT';
  } else {
    check(
      input.operation === 'close' && d.status === 'AWAITING_CLOSURE',
      409,
      'CLOSURE_NOT_READY',
    );
    d.closure = {
      owner: str(input.owner, 'HANDOVER_OWNER'),
      residuals: str(input.residuals, 'FOLLOW_UP'),
      feedback: str(input.feedback, 'OUTCOME'),
      by: actor,
      at: new Date().toISOString(),
    };
    d.status = 'CLOSED';
  }
  c.data.delivery = d;
  await event(db, c, 'DeliveryProgressed', actor, {
    operation: input.operation,
    status: d.status,
    record:
      input.operation === 'close'
        ? d.closure
        : input.operation === 'observe'
          ? d.observation
          : d.deployments.at(-1),
  });
}
