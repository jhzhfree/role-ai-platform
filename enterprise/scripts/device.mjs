import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
const base = 'http://127.0.0.1:' + process.env.PORT;
async function device(path, b) {
  const key = randomUUID(),
    body = JSON.stringify(b);
  for (let attempt = 0; ; attempt++) {
    let r;
    try {
      r = await fetch(base + '/v1/leases/' + path, {
        method: 'POST',
        headers: {
          authorization: 'Bearer ' + process.env.NODE_TOKEN,
          'idempotency-key': key,
          'content-type': 'application/json',
        },
        body,
        signal: AbortSignal.timeout(4000),
      });
    } catch (e) {
      if (attempt === 0) continue;
      throw e;
    }
    if (r.status === 204) return null;
    if (!r.ok) throw Error(await r.text());
    return r.json();
  }
}
export async function submitPatch(content, caseId) {
  let task;
  for (let i = 0; i < (caseId ? 25 : 1); i++) {
    task = await device('claim', {
      capability: 'draft.patch',
      case_id: caseId,
    });
    if (task) break;
    if (caseId) await new Promise((r) => setTimeout(r, 80));
  }
  if (!task) return null;
  const info = {
    token: task.token,
    generation: task.generation,
    plan_revision: task.plan_revision,
  };
  await device(task.task_id + '/heartbeat', info);
  return device(task.task_id + '/complete', {
    ...info,
    base_commit: task.base_commit,
    content,
    sha256: createHash('sha256').update(content).digest('hex'),
  });
}
if (import.meta.url === new URL(process.argv[1], 'file:').href) {
  if (!process.argv[2])
    throw Error('Usage: node --env-file=.env scripts/device.mjs <patch-file>');
  const r = await submitPatch(await readFile(process.argv[2], 'utf8'));
  console.log(r ? '补丁已登记 ' + r.artifact.id : '暂无可领取任务');
}
