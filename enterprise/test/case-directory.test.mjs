import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { pool } from '../dist/common.js';
import { caseDirectory } from '../dist/case-directory.js';
import { CHANGE, EXPENSE } from '../dist/packs.js';

test('岗位待办从全部可见案件分页，搜索、总数和访问范围一致', async () => {
  const db = await pool.connect();
  const tenant = randomUUID();
  try {
    await db.query('BEGIN');
    await db.query("SELECT set_config('app.tenant_id',$1,true)", [tenant]);
    const project = 'queue-project';
    async function insert(
      source,
      stage,
      data = {},
      pack = CHANGE,
      scope = project,
    ) {
      await db.query(
        `INSERT INTO cases (tenant_id,id,project,pack,source_system,source_id,stage,data,updated_at)
         VALUES ($1,gen_random_uuid(),$2,$3,'directory-test',$4,$5,$6,now()-interval '1 day')`,
        [
          tenant,
          scope,
          pack,
          source,
          stage,
          {
            active: true,
            intake: { requester: 'employee', problem: source },
            ...data,
          },
        ],
      );
    }
    await insert('Req%_Plan', 'INTAKE_PLANNING');
    await insert('supplement', 'INTAKE_SUPPLEMENT');
    await insert('other employee', 'INTAKE_SUPPLEMENT', {
      intake: { requester: 'peer', problem: 'private' },
    });
    await insert('review', 'AWAITING_ACCEPTANCE');
    await insert('revise', 'NEEDS_REVISION', { hold: '退回修订' });
    await insert('revoked', 'NEEDS_REVISION', { active: false });
    await insert('finance', 'AWAITING_ACCEPTANCE', {}, EXPENSE);
    await insert('observe', 'ACCEPTED', { delivery: { status: 'OBSERVING' } });
    await insert('closed', 'ACCEPTED', { delivery: { status: 'CLOSED' } });
    await insert('outside', 'INTAKE_REVIEW', {}, CHANGE, 'another-project');
    await db.query(
      `INSERT INTO cases (tenant_id,id,project,pack,source_system,source_id,stage,data)
       SELECT $1,gen_random_uuid(),$2,$3,'directory-test','new-'||n,'IMPLEMENTING','{"active":true}'
       FROM generate_series(1,201) n`,
      [tenant, project, CHANGE],
    );
    function list(role, query = {}) {
      return caseDirectory(
        db,
        { id: 'employee', role, project, tenant },
        new URLSearchParams({ view: 'workbench', ...query }),
      );
    }
    const owner = await list('owner', { queue: 'action' });
    assert.deepEqual(owner.counts, { all: 210, action: 4, finished: 1 });
    assert.deepEqual(
      owner.items.map((r) => r.next_action).sort(),
      ['编制立项方案', '核对验收', '修订方案', '登记上线观察'].sort(),
    );
    assert.deepEqual(
      (await list('requester', { queue: 'action' })).items.map(
        (r) => r.source_id,
      ),
      ['supplement'],
    );
    assert.deepEqual(
      (await list('finance', { queue: 'action' })).items.map(
        (r) => r.source_id,
      ),
      ['finance'],
    );
    const matching = await list('owner', { q: 'rEQ%_', page: 150 });
    assert.deepEqual(matching.counts, { all: 1, action: 1, finished: 0 });
    assert.equal(matching.page, 1);
    assert.equal(matching.items[0].source_id, 'Req%_Plan');
    const ids = new Set();
    for (let page = 1; page <= 18; page++) {
      const result = await list('owner', { page });
      assert.equal(result.pages, 18);
      for (const item of result.items) ids.add(item.id);
    }
    assert.equal(ids.size, 210);
    const none = await list('requester', { q: 'outside' });
    assert.deepEqual(none.items, []);
    assert.equal(none.pages, 1);
    const legacy = await caseDirectory(
      db,
      { id: 'employee', role: 'owner', project, tenant },
      new URLSearchParams(),
    );
    assert.equal(legacy.length, 200);
    assert.ok(
      legacy.every((r) => !('next_action' in r) && r.source_id !== 'Req%_Plan'),
    );
    await assert.rejects(
      list('owner', { page: 0 }),
      /INVALID_DIRECTORY_FILTER/,
    );
  } finally {
    await db.query('ROLLBACK');
    db.release();
    await pool.end();
  }
});
