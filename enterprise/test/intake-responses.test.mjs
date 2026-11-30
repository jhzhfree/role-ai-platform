import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { pool } from '../dist/common.js';
import { intakeResponses } from '../dist/intake-responses.js';
import { CHANGE } from '../dist/packs.js';

test('首次答复按原始受理计时，按项目、岗位和办理历史分页', async () => {
  const db = await pool.connect();
  const tenant = randomUUID();
  const project = 'response-project';
  try {
    await db.query('BEGIN');
    await db.query("SELECT set_config('app.tenant_id',$1,true)", [tenant]);
    async function event(id, version, kind, age) {
      await db.query(
        `INSERT INTO history(tenant_id,case_id,version,kind,actor,detail,occurred_at)
         VALUES ($1,$2,$3,$4,'tester','{}',now()-$5*interval '1 second')`,
        [tenant, id, version, kind, age],
      );
    }
    async function intake(source, age, options = {}) {
      const id = randomUUID();
      await db.query(
        `INSERT INTO cases(tenant_id,id,project,pack,source_system,source_id,stage,data)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [
          tenant,
          id,
          options.project ?? project,
          CHANGE,
          options.system ?? 'employee-intake',
          source,
          options.stage ?? 'INTAKE_REVIEW',
          {
            active: options.active ?? true,
            intake: { problem: source },
            intake_owner: options.owner,
          },
        ],
      );
      await event(id, 1, 'CaseCreated', age);
      return id;
    }
    const oldest = await intake('waiting-0', 1800, { owner: 'deputy' });
    await event(oldest, 2, 'IntakeClaimed', 1400);
    await event(oldest, 3, 'IntakeTransferred', 200);
    for (let i = 1; i < 14; i++) await intake('waiting-' + i, 1800 - i * 10);
    const supplemented = await intake('supplemented', 900);
    await event(supplemented, 2, 'IntakeAssessed', 780);
    await event(supplemented, 3, 'IntakeSupplemented', 600);
    const rejected = await intake('rejected', 1000, {
      stage: 'CANCELED',
      active: false,
    });
    await event(rejected, 2, 'IntakeAssessed', 400);
    await intake('cancelled-unanswered', 500, {
      stage: 'CANCELED',
      active: false,
    });
    await intake('different-project', 500, { project: 'other' });
    await intake('different-source', 500, { system: 'backoffice' });

    function report(params = {}, overrides = {}) {
      return intakeResponses(
        db,
        { id: 'lead', role: 'owner', project, tenant, ...overrides },
        new URLSearchParams(params),
      );
    }
    const before = await report();
    assert.deepEqual(
      [before.pending, before.answered, before.median_seconds],
      [14, 2, 360],
    );
    assert.deepEqual(
      [before.items.length, before.pages, before.page],
      [12, 2, 1],
    );
    assert.equal(before.items[0].id, oldest);
    assert.equal(before.items[0].elapsed_seconds, 1800);
    assert.equal(before.items[0].intake_owner, 'deputy');
    const tail = await report({ page: 99 });
    assert.equal(tail.page, 2);
    assert.deepEqual(
      tail.items.map((r) => r.source_id),
      ['waiting-12', 'waiting-13'],
    );
    await event(supplemented, 4, 'IntakeAssessed', 10);
    const after = await report({ group: 'answered' });
    assert.deepEqual(
      after.items.map((r) => [r.source_id, r.elapsed_seconds]),
      [
        ['rejected', 600],
        ['supplemented', 120],
      ],
    );
    assert.equal(after.median_seconds, 360);
    const empty = await report({}, { project: 'empty' });
    assert.deepEqual(
      [empty.pending, empty.answered, empty.median_seconds, empty.items],
      [0, 0, null, []],
    );
    for (const role of ['finance', 'requester'])
      await assert.rejects(report({}, { role }), /OWNER_REQUIRED/);
    await assert.rejects(report({ group: 'all' }), /INVALID_RESPONSE_FILTER/);
    await assert.rejects(report({ page: '0' }), /INVALID_RESPONSE_FILTER/);
  } finally {
    await db.query('ROLLBACK');
    db.release();
    await pool.end();
  }
});
