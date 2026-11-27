import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';

test('修正后的权威回执解除本动作造成的暂停，同时保留独立撤权', async (t) => {
  const replies = new Map(),
    reads = [];
  const peer = createServer((req, res) => {
    reads.push(req.method);
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(replies.get(req.url)));
  });
  peer.listen(0, '127.0.0.1');
  await once(peer, 'listening');
  process.env.TENANT_ID = randomUUID();
  process.env.CONNECTOR_BASE_URL = 'http://127.0.0.1:' + peer.address().port;
  const { tenant, project, tx, pool } = await import('../dist/common.js');
  const { advance } = await import('../dist/engine.js');
  t.after(async () => {
    peer.close();
    await pool.end();
  });
  for (const revoke of [false, true]) {
    const id = randomUUID(),
      key = randomUUID(),
      path = '/effects/' + key;
    await tx(tenant, async (db) => {
      await db.query(
        "INSERT INTO cases(tenant_id,id,project,pack,source_system,source_id,stage,data) VALUES($1,$2,$3,'software_change@1.0.0','test',$2::uuid::text,'IMPLEMENTING',$4)",
        [tenant, id, project, { active: true }],
      );
      await db.query(
        "INSERT INTO actions(tenant_id,case_id,revision,id,kind,slot,target,payload,digest,status) VALUES($1,$2,1,$3,'project.create','CREATE_PROJECT_PACKAGE',$4,'{}','approved-digest','UNKNOWN')",
        [tenant, id, key, project],
      );
    });
    const receipt = {
      key,
      kind: 'project.create',
      target: project,
      digest: 'approved-digest',
      external_id: 'EXT-' + id,
    };
    replies.set(path, { ...receipt, target: 'wrong' });
    await advance(id, key, true);
    async function read() {
      return tx(
        tenant,
        async (db) =>
          (await db.query('SELECT data FROM cases WHERE id=$1', [id])).rows[0]
            .data,
      );
    }
    assert.equal((await read()).receiptHold.action, key);
    if (revoke)
      await tx(tenant, (db) =>
        db.query('UPDATE cases SET data=data || $2::jsonb WHERE id=$1', [
          id,
          { active: false, hold: '委托已撤销' },
        ]),
      );
    replies.set(path, receipt);
    await advance(id, key, true);
    const result = await read();
    assert.equal(result.projectReceipt.key, key);
    assert.equal(result.hold, revoke ? '委托已撤销' : undefined);
    assert.equal(result.receiptHold, undefined);
  }
  assert.deepEqual(reads, ['GET', 'GET', 'GET', 'GET']);
});
