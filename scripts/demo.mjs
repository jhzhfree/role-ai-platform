import {
  approve,
  change,
  ok,
  op,
  patch,
  requestDecision,
  sampleChange,
  until,
} from './pilot.mjs';
import { submitPatch } from './device.mjs';
const args = process.argv.slice(2);
if (args[0] === 'fixture') {
  console.log(await op('fixture'));
} else if (args[0] === 'approve' && args[1]) {
  console.log(await approve(args[1]));
} else {
  const c = await ok('/v1/cases', { body: await sampleChange() });
  console.log('示例案件', c.case_id);
  await change(c.case_id, 'start', {});
  await requestDecision(c.case_id);
  await approve(c.case_id);
  await until(c.case_id, (v) => v.task && !v.task.completed);
  // Claim the specific demo case when other tasks are waiting.
  await submitPatch(patch, c.case_id);
  const candidate = await until(
    c.case_id,
    (v) => v.stage === 'AWAITING_ACCEPTANCE',
  );
  await change(c.case_id, 'acceptances', {
    outcome: 'ACCEPTED',
    comment: '本地合成样例验收',
    evidence_bundle_digest: candidate.candidate.digest,
  });
  const done = await until(c.case_id, (v) => v.stage === 'ACCEPTED');
  console.log('已办结', done.finalReceipt.external_id, done.finalDigest);
}
