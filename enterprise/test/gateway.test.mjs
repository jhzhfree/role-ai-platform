import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { digest } from '../dist/common.js';

test('网关在 Jira 落单后断线，重启后按原键恢复且不重复建单', async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), 'enterprise-journal-'));
  const remote = createServer();
  let accepted = 0,
    label;
  remote.on('request', async (req, res) => {
    if (req.method === 'POST') {
      let body = '';
      for await (const chunk of req) body += chunk;
      label = JSON.parse(body).fields.labels[0];
      accepted++;
      res.destroy();
    } else {
      assert.ok(decodeURIComponent(req.url).includes(label));
      res.end(JSON.stringify({ issues: [{ key: 'ENG-92' }] }));
    }
  });
  remote.listen(0, '127.0.0.1');
  await once(remote, 'listening');
  const spare = createServer().listen(0, '127.0.0.1');
  await once(spare, 'listening');
  const port = spare.address().port;
  await new Promise((r) => spare.close(r));
  const env = {
    ...process.env,
    SIM_PORT: String(port),
    JIRA_URL: 'http://127.0.0.1:' + remote.address().port,
    JIRA_API_VERSION: '2',
    JIRA_PROJECT_KEY: 'ENG',
    JIRA_ISSUE_TYPE: 'Task',
    JIRA_TOKEN: 'fixture',
    PEER_READ_TOKEN: randomUUID(),
    PEER_WRITE_TOKEN: randomUUID(),
  };
  const path = fileURLToPath(
    new URL('../dist/integrations.js', import.meta.url),
  );
  let child;
  const stop = async () => {
    if (child && child.exitCode === null && !child.signalCode) {
      const exit = once(child, 'exit');
      child.kill();
      await exit;
    }
  };
  t.after(async () => {
    await stop();
    remote.close();
    await rm(cwd, { recursive: true, force: true });
  });
  async function start() {
    child = spawn(process.execPath, [path], { cwd, env, stdio: 'ignore' });
    for (let i = 0; i < 80; i++) {
      if (
        await fetch('http://127.0.0.1:' + port + '/').then(
          () => true,
          () => false,
        )
      )
        return;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw Error('网关启动失败');
  }
  const action = {
    kind: 'project.create',
    target: 'example-project',
    payload: { plan: { goal: '联调恢复' } },
  };
  const b = {
    ...action,
    case_id: randomUUID(),
    key: randomUUID(),
    digest: digest('action', action),
  };
  const call = (url, token, body) =>
    fetch('http://127.0.0.1:' + port + url, {
      method: body ? 'POST' : 'GET',
      headers: { authorization: 'Bearer ' + token },
      body: body ? JSON.stringify(body) : undefined,
    });
  await start();
  assert.equal((await call('/effects', env.PEER_READ_TOKEN, b)).status, 403);
  assert.equal((await call('/effects', env.PEER_WRITE_TOKEN, b)).status, 502);
  await stop();
  await start();
  const receipt = await (
    await call('/effects/' + b.key, env.PEER_READ_TOKEN)
  ).json();
  assert.equal(receipt.external_id, 'ENG-92');
  assert.deepEqual(
    await (await call('/effects', env.PEER_WRITE_TOKEN, b)).json(),
    receipt,
  );
  assert.equal(accepted, 1);
});
