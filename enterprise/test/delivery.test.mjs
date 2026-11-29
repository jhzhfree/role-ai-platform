import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  approve,
  call,
  change,
  ok,
  op,
  patch,
  read,
  sampleChange,
  until,
} from '../scripts/pilot.mjs';
import { submitPatch } from '../scripts/device.mjs';

test('两条获批条目映射到 CI，部署核单、回滚、重发、观察及结项保留原签收证据', async () => {
  const input = await sampleChange();
  input.plan.checks.push('message.single-line');
  input.plan.criteria = input.plan.checks.slice(0, 2).map((check, i) => ({
    id: 'REQ-' + i,
    owner: '实施',
    acceptance: check,
    check,
  }));
  const token = process.env.REQUESTER_TOKEN;
  const { case_id: id } = await ok('/v1/intakes', {
    token,
    body: {
      problem: '交付提示不清晰',
      impact: '影响提交人',
      expected: '明确提示',
    },
  });
  assert.deepEqual((await ok('/v1/cases/' + id, { token })).milestones, []);
  await change(id, 'assessments', { outcome: 'RECOMMEND', note: '纳入项目' });
  await change(id, 'initiation', {
    plan: input.plan,
    valid_until: new Date(Date.now() + 86400000).toISOString(),
  });
  await approve(id);
  const firstTask = (await until(id, (c) => c.task && !c.task.completed)).task;
  const multiline = patch
    .replace('@@ -1 +1 @@', '@@ -1 +1,2 @@')
    .replace('+approved change', '+first\n+second');
  await submitPatch(multiline, id);
  await until(id, (c) => c.task && c.task.id !== firstTask.id);
  const rework = await ok('/v1/cases/' + id, { token });
  assert.equal(rework.milestones[0].code, 'IndependentCIObserved.REWORK');
  await submitPatch(patch, id);
  const candidate = (await until(id, (c) => c.stage === 'AWAITING_ACCEPTANCE'))
    .candidate;
  assert.deepEqual(candidate.bundle.plan.criteria, input.plan.criteria);
  for (const row of input.plan.criteria)
    assert.ok(
      candidate.bundle.ci.checks.find((c) => c.name === row.check && c.passed),
    );
  await change(id, 'acceptances', {
    outcome: 'ACCEPTED',
    comment: '已验收',
    evidence_bundle_digest: candidate.digest,
  });
  await until(id, (c) => c.stage === 'ACCEPTED');
  const path = '/v1/cases/' + id,
    before = await ok(path + '/evidence');
  const sha = candidate.bundle.draft.commit,
    base = input.plan.base_commit,
    t = Date.now() - 30000;
  const stamp = (n) => new Date(t + n * 1000).toISOString();
  async function receipt(operation, commit, previous_commit, n, rollback_of) {
    const receipt_id = randomUUID();
    await op('deployments', {
      id: receipt_id,
      case_id: id,
      project: input.project,
      environment: 'production',
      repository: input.plan.repository,
      status: 'success',
      operation,
      commit,
      previous_commit,
      release_artifact_sha256:
        commit === sha
          ? candidate.bundle.ci.release_artifact_sha256
          : 'c'.repeat(64),
      previous_artifact_sha256:
        previous_commit === sha
          ? candidate.bundle.ci.release_artifact_sha256
          : 'c'.repeat(64),
      finished_at: stamp(n),
      rollback_of,
    });
    return { operation, receipt_id };
  }
  const bad = await receipt('deploy', base, sha, 1);
  assert.equal(
    (
      await call(path + '/delivery', {
        body: bad,
        version: (await read(id)).version,
      })
    ).status,
    409,
  );
  const first = await receipt('deploy', sha, base, 2);
  const once = {
    body: first,
    version: (await read(id)).version,
    key: randomUUID(),
  };
  assert.deepEqual(
    await ok(path + '/delivery', once),
    await ok(path + '/delivery', once),
  );
  const observation = {
    operation: 'observe',
    technical: '错误率 3%',
    business: '提交成功率 95%',
    reference: 'monitor/checkout',
  };
  await change(id, 'delivery', {
    ...observation,
    deployment_id: first.receipt_id,
    started_at: stamp(3),
    ended_at: stamp(4),
    result: 'INCIDENT',
    incident: 'INC-17',
  });
  await change(
    id,
    'delivery',
    await receipt('rollback', base, sha, 5, first.receipt_id),
  );
  const second = await receipt('deploy', sha, base, 6);
  await change(id, 'delivery', second);
  await change(id, 'delivery', {
    ...observation,
    technical: '错误率 0%',
    business: '成功率 100%',
    deployment_id: second.receipt_id,
    started_at: stamp(7),
    ended_at: stamp(9),
    result: 'PASS',
  });
  await change(id, 'delivery', {
    operation: 'close',
    owner: '值守组',
    residuals: '跟踪 INC-17',
    feedback: '恢复后业务已确认',
  });
  assert.equal((await ok(path, { token })).delivery_progress.status, 'CLOSED');
  await ok(path + '/feedback', {
    token,
    version: (await read(id)).version,
    body: { note: '实际使用正常' },
  });
  const { milestones } = await ok(path, { token });
  assert.deepEqual((await read(id)).milestones, milestones);
  assert.deepEqual(milestones.map((m) => m.code).reverse(), [
    'ApprovalRequested',
    'oa.request',
    'DecisionObserved.APPROVED',
    'project.create',
    'Leasecomplete',
    'git.draft',
    'IndependentCIObserved.REWORK',
    'Leasecomplete',
    'git.draft',
    'IndependentCIObserved.PASSED',
    'HumanAcceptance.ACCEPTED',
    'project.attach',
    'DeliveryProgressed.OBSERVING',
    'DeliveryProgressed.INCIDENT',
    'DeliveryProgressed.ROLLED_BACK',
    'DeliveryProgressed.OBSERVING',
    'DeliveryProgressed.AWAITING_CLOSURE',
    'DeliveryProgressed.CLOSED',
    'ApplicantFeedback',
  ]);
  for (const [i, item] of milestones.entries()) {
    assert.deepEqual(Object.keys(item).sort(), ['code', 'label', 'occurred_at', 'version']);
    assert.ok(item.label && Number.isFinite(Date.parse(item.occurred_at)));
    if (i > 0) assert.ok(milestones[i - 1].version > item.version);
  }
  const evidence = await ok(path + '/delivery-evidence');
  assert.equal(evidence.delivery.applicant_feedback.note, '实际使用正常');
  assert.equal(evidence.delivery.status, 'CLOSED');
  assert.equal(evidence.delivery.deployments.length, 3);
  assert.equal(evidence.delivery.observations[0].incident, 'INC-17');
  assert.equal(evidence.acceptance_digest, before.digest);
  assert.deepEqual(await ok(path + '/evidence'), before);
});
