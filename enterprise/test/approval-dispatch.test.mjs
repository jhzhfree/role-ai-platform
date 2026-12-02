import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { pool } from '../dist/common.js';
import { approvalDispatch } from '../dist/approval-dispatch.js';
import { CHANGE } from '../dist/packs.js';

test('OA 派发按本次请示计时，隔离项目及修订，保留缺少历史的旧单', async () => {
  const db = await pool.connect(),
    tenant = randomUUID(),
    project = 'pilot';
  try {
    await db.query('BEGIN');
    await db.query("SELECT set_config('app.tenant_id',$1,true)", [tenant]);
    async function create(scope = project, active = true) {
      const id = randomUUID();
      await db.query(
        "INSERT INTO cases(tenant_id,id,project,pack,source_system,source_id,stage,revision,data) VALUES ($1,$2,$3,$4,'desk',$2::uuid::text,'AWAITING_DECISION',2,$5)",
        [tenant, id, scope, CHANGE, { active }],
      );
      return id;
    }
    async function request(id, revision, seconds) {
      const decision = randomUUID();
      await db.query(
        "INSERT INTO approvals(tenant_id,case_id,revision,id,snapshot,digest) VALUES ($1,$2,$3,$4,jsonb_build_object('valid_until',now()+interval '1 day'),'sample')",
        [tenant, id, revision, decision],
      );
      await db.query(
        "INSERT INTO actions(tenant_id,case_id,revision,id,kind,slot,target,payload,digest,status) VALUES ($1,$2,$3,gen_random_uuid(),'oa.request','oa/'||$3::int,'oa','{}','sample','PREPARED')",
        [tenant, id, revision],
      );
      if (seconds !== null)
        await db.query(
          "INSERT INTO history(tenant_id,case_id,version,kind,actor,detail,occurred_at,delivered_at) VALUES($1,$2,$3,'ApprovalRequested','owner',jsonb_build_object('decision_id',$4::text),now()-$5*interval '1 second',now())",
          [tenant, id, revision, decision, seconds],
        );
    }
    const id = await create(),
      legacy = await create();
    await request(id, 1, 7200);
    await request(id, 2, 180);
    await request(legacy, 2, null);
    await request(await create('outside'), 2, 1000);
    await request(await create(project, false), 2, 1000);
    const result = await approvalDispatch(
      db,
      { tenant, project, role: 'owner' },
      new URLSearchParams(),
    );
    assert.deepEqual(result.counts, { ALL: 2, QUEUED: 2 });
    assert.deepEqual(
      result.items.map((row) => [row.id, row.elapsed_seconds]),
      [
        [id, 180],
        [legacy, null],
      ],
    );
    assert.ok(result.items[0].notified_at);
    assert.equal(result.items[1].requested_at, null);
  } finally {
    await db.query('ROLLBACK');
    db.release();
    await pool.end();
  }
});
