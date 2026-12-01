import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { pool } from '../dist/common.js';
import { CHANGE, EXPENSE } from '../dist/packs.js';
import { reworkReport } from '../dist/rework-report.js';

test('项目返工按事件计次，案件和获批条目逐组去重', async () => {
  const db = await pool.connect();
  const tenant = randomUUID(),
    project = 'review';
  const actor = { id: 'owner', role: 'owner', project, tenant };
  const report = (params = {}, user = actor) =>
    reworkReport(db, user, new URLSearchParams(params));
  try {
    await db.query('BEGIN');
    await db.query("SELECT set_config('app.tenant_id',$1,true)", [tenant]);
    async function addCase(scope = project, pack = CHANGE) {
      const id = randomUUID();
      await db.query(
        "INSERT INTO cases(tenant_id,id,project,pack,source_system,source_id,stage,data) VALUES ($1,$2,$3,$4,'desk',$2::uuid::text,'ACCEPTED','{}')",
        [tenant, id, scope, pack],
      );
      return id;
    }
    async function event(id, version, detail, kind = 'HumanAcceptance') {
      await db.query(
        "INSERT INTO history(tenant_id,case_id,version,kind,actor,detail) VALUES ($1,$2,$3,$4,'reviewer',$5)",
        [tenant, id, version, kind, detail],
      );
    }
    const a = await addCase(),
      b = await addCase();
    const item = {
      outcome: 'RETURNED',
      rework_reason: 'UNCLEAR_CRITERION',
      criterion_id: 'REQ-1',
      plan_revision: 1,
    };
    for (let v = 1; v <= 13; v++)
      await event(a, v, { ...item, plan_revision: v === 13 ? 2 : 1 });
    await event(b, 1, item);
    await event(a, 14, { ...item, rework_reason: 'IMPLEMENTATION' });
    await event(a, 15, { outcome: 'RETURNED', comment: '旧记录' });
    await event(a, 16, { outcome: 'REWORK' }, 'IndependentCIObserved');
    await event(a, 17, { outcome: 'PASSED' }, 'IndependentCIObserved');
    await event(b, 2, { outcome: 'ACCEPTED' });
    await event(await addCase('outside'), 1, item);
    await event(await addCase(project, EXPENSE), 1, item);
    const first = await report();
    assert.deepEqual(
      Object.fromEntries(
        first.counts.map((c) => [c.reason, [c.returns, c.cases, c.criteria]]),
      ),
      {
        ALL: [17, 2, 3],
        UNCLEAR_CRITERION: [14, 2, 3],
        IMPLEMENTATION: [1, 1, 1],
        UNCLASSIFIED: [1, 1, 0],
        CI: [1, 1, 0],
      },
    );
    const filter = { reason: 'UNCLEAR_CRITERION' };
    const head = await report(filter),
      tail = await report({ ...filter, page: 99 });
    assert.deepEqual(
      [head.items.length, tail.items.length, tail.page, tail.pages],
      [12, 2, 2, 2],
    );
    const items = [...head.items, ...tail.items];
    assert.equal(
      new Set(items.map((i) => i.case_id + '/' + i.version)).size,
      14,
    );
    assert.ok(
      items.every(
        (i) => i.reason === filter.reason && i.criterion_id === 'REQ-1',
      ),
    );
    const empty = await report({ reason: 'OTHER' });
    assert.deepEqual([empty.page, empty.pages, empty.items], [1, 1, []]);
    const none = await report({}, { ...actor, project: 'empty' });
    assert.deepEqual(none.counts, [
      { reason: 'ALL', returns: 0, cases: 0, criteria: 0 },
    ]);
    for (const role of ['finance', 'requester'])
      await assert.rejects(report({}, { ...actor, role }), /OWNER_REQUIRED/);
    for (const params of [{ page: 0 }, { reason: 'toString' }])
      await assert.rejects(report(params), /INVALID_REWORK_FILTER/);
  } finally {
    await db.query('ROLLBACK');
    db.release();
    await pool.end();
  }
});
