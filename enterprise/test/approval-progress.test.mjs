import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { call, ok, sampleChange } from '../scripts/pilot.mjs';

// Separate tenant and a real API without an automatic worker: step each external boundary deliberately.
test('审批派发、回执丢失和有效期对员工与负责人一致可见', async (t) => {
  let written,
    sends = 0,
    signalReceived,
    loseResponse;
  const received = new Promise((r) => {
    signalReceived = r;
  });
  const release = new Promise((r) => {
    loseResponse = r;
  });
  const peer = createServer(async (req, res) => {
    if (req.method === 'POST' && req.url === '/effects') {
      let raw = '';
      for await (const part of req) raw += part;
      const body = JSON.parse(raw);
      sends++;
      written = {
        key: body.key,
        kind: body.kind,
        target: body.target,
        digest: body.digest,
        external_id: 'OA-' + body.key,
      };
      signalReceived();
      await release;
      res.destroy();
      return;
    }
    if (req.url === '/effects/' + written?.key)
      res.end(JSON.stringify(written));
    else res.writeHead(404).end();
  }).listen(0, '127.0.0.1');
  await once(peer, 'listening');
  t.after(() => {
    loseResponse();
    peer.closeAllConnections();
    peer.close();
  });
  const spare = createServer().listen(0, '127.0.0.1');
  await once(spare, 'listening');
  const port = spare.address().port;
  await new Promise((r) => spare.close(r));
  const base = 'http://127.0.0.1:' + port;
  const api = spawn(
    process.execPath,
    [fileURLToPath(new URL('../dist/server.js', import.meta.url))],
    {
      env: {
        ...process.env,
        PORT: String(port),
        TENANT_ID: randomUUID(),
        CONNECTOR_BASE_URL: 'http://127.0.0.1:' + peer.address().port,
      },
      stdio: 'ignore',
    },
  );
  t.after(() => api.kill());
  for (let i = 0; i < 100; i++) {
    if (
      await fetch(base + '/health').then(
        (r) => r.ok,
        () => false,
      )
    )
      break;
    await new Promise((r) => setTimeout(r, 40));
  }
  const owner = process.env.OWNER_TOKEN,
    employee = process.env.REQUESTER_TOKEN;
  const get = (path, token = owner) => ok(path, { base, token });
  const post = (path, body, token, version) =>
    ok(path, { base, token, body, version });
  const advance = (id) =>
    post('/v1/internal/advance/' + id, {}, process.env.CONNECTOR_TOKEN);
  const { plan } = await sampleChange();
  async function initiate(lifetime) {
    const { case_id: id } = await post(
      '/v1/intakes',
      { problem: '进度确认', impact: '实施团队', expected: '可见回执' },
      employee,
    );
    const path = '/v1/cases/' + id;
    assert.equal((await advance(id)).waitingForPerson, true);
    await post(
      path + '/assessments',
      { outcome: 'RECOMMEND', note: '同意评估' },
      owner,
      (await get(path)).version,
    );
    const end = Date.now() + lifetime;
    await post(
      path + '/initiation',
      { plan, valid_until: new Date(end).toISOString() },
      owner,
      (await get(path)).version,
    );
    return { id, path, end };
  }
  async function state({ path, id }, expected) {
    for (const role of [employee, owner]) {
      assert.equal((await get(path, role)).approval_progress, expected);
      assert.equal(
        (await get('/v1/cases', role)).find((c) => c.id === id)
          .approval_progress,
        expected,
      );
    }
    assert.equal((await get(path, employee)).actions, undefined);
    const all = await get('/v1/approval-dispatch');
    const row = all.items.find((item) => item.id === id);
    if (expected === 'DELIVERED') assert.equal(row, undefined);
    else {
      assert.equal(row.state, expected);
      assert.ok(row.requested_at && row.elapsed_seconds >= 0);
      assert.ok(all.counts[expected] >= 1);
      assert.ok(
        (await get('/v1/approval-dispatch?state=' + expected)).items.some(
          (item) => item.id === id,
        ),
      );
    }
  }
  const live = await initiate(3600000);
  await state(live, 'QUEUED');
  for (const token of [employee, process.env.FINANCE_TOKEN]) {
    assert.equal(
      (await call('/v1/approval-dispatch', { base, token })).status,
      403,
    );
  }
  for (const query of ['state=DELIVERED', 'page=0']) {
    assert.equal(
      (await call('/v1/approval-dispatch?' + query, { base, token: owner }))
        .status,
      400,
    );
  }
  if (process.env.OA_DISPATCH_BROWSER === '1') {
    await promisify(execFile)('python3', [
      fileURLToPath(new URL('./ui_approval_dispatch.py', import.meta.url)),
      base,
      live.id,
    ]);
  }
  const dispatch = advance(live.id);
  try {
    await Promise.race([
      received,
      dispatch.then(() => {
        throw Error('动作未发送');
      }),
    ]);
    await state(live, 'SENDING');
  } finally {
    loseResponse();
    await dispatch;
  }
  await state(live, 'VERIFYING');
  await advance(live.id);
  await state(live, 'DELIVERED');
  assert.equal(
    (await get(live.path)).approvals[0].instance,
    written.external_id,
  );
  const stale = await initiate(1600);
  await new Promise((r) =>
    setTimeout(r, Math.max(0, stale.end - Date.now() + 20)),
  );
  await state(stale, 'EXPIRED');
  await advance(stale.id);
  const result = await get(stale.path);
  assert.equal(result.stage, 'NEEDS_REVISION');
  assert.equal(
    result.actions.find((a) => a.kind === 'oa.request').status,
    'REVOKED',
  );
  assert.equal(sends, 1);
  assert.equal((await get('/v1/approval-dispatch')).counts.ALL, 0);
  const ids = [];
  for (let i = 0; i < 13; i++) ids.push((await initiate(3600000)).id);
  const first = await get('/v1/approval-dispatch?state=QUEUED');
  const last = await get('/v1/approval-dispatch?state=QUEUED&page=99');
  assert.deepEqual(
    [first.counts.ALL, first.items.length, last.page, last.pages],
    [13, 12, 2, 2],
  );
  assert.deepEqual(
    [...first.items, ...last.items].map((row) => row.id),
    ids,
  );
});
