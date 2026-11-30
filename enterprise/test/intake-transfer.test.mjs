import test from 'node:test';
import assert from 'node:assert/strict';
import { project } from '../dist/common.js';
import { intakeCommand, localTransferTargets } from '../dist/intake.js';

test('OIDC 转交按当前项目角色映射重新校验接收人', async () => {
  process.env.AUTH_MODE = 'oidc';
  process.env.OIDC_SUBJECT_ROLES = JSON.stringify({
    lead: 'owner',
    deputy: 'owner',
    reviewer: 'finance',
    employee: 'requester',
  });
  const actor = { id: 'oidc/lead', role: 'owner', project };
  assert.deepEqual(localTransferTargets(actor), ['oidc/deputy']);
  assert.throws(
    () => localTransferTargets({ ...actor, project: 'other-' + project }),
    /OWNER_REQUIRED/,
  );
  process.env.OIDC_SUBJECT_ROLES = JSON.stringify({
    lead: 'owner',
    deputy: 'requester',
  });
  const c = {
    stage: 'INTAKE_REVIEW',
    data: { intake: {}, active: true, intake_owner: actor.id },
  };
  await assert.rejects(
    intakeCommand(null, c, actor, 'intake-claim', {
      operation: 'transfer',
      to: 'oidc/deputy',
    }),
    /TRANSFER_TARGET_UNAVAILABLE/,
  );
  assert.equal(c.data.intake_owner, actor.id);
});
