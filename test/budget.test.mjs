import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
// An isolated tenant lets the concurrency test use a one-cent monthly budget.
process.env.TENANT_ID = randomUUID();
const { pool, tx, tenant, project, getCase } =
  await import('../dist/common.js');
const { create } = await import('../dist/commands.js');
const { requestAnalysis, reserveAnalysis, analyze, finishAnalysis } =
  await import('../dist/analysis.js');
test('受控模型接口：两案竞争一分预算，未确认调用持续占用，计量与引用分别核查', async (t) => {
  let accept = true;
  const endpoint = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const b = JSON.parse(Buffer.concat(chunks));
    assert.equal(req.url, '/v1/chat/completions');
    assert.equal(b.model, 'contract-fixture');
    assert.equal(b.max_tokens, 512);
    if (!accept) {
      res.writeHead(503);
      res.end();
      return;
    }
    const source = JSON.parse(b.messages[1].content).source_ref;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        id: randomUUID(),
        choices: [
          {
            message: {
              content: JSON.stringify({
                claim: '项目影响待核验',
                evidence_refs: [source],
                assumptions: [],
                open_questions: [],
              }),
            },
          },
        ],
        usage: { prompt_tokens: 18, completion_tokens: 4 },
      }),
    );
  });
  endpoint.listen(0, '127.0.0.1');
  await once(endpoint, 'listening');
  t.after(async () => {
    endpoint.close();
    await pool.end();
  });
  Object.assign(process.env, {
    MODEL_BASE_URL: 'http://127.0.0.1:' + endpoint.address().port + '/v1',
    MODEL_ID: 'contract-fixture',
    MODEL_PROJECT: project,
    MODEL_PRICE_VERSION: 'test',
    MODEL_INPUT_PRICE_MINOR_PER_MILLION: '0',
    MODEL_OUTPUT_PRICE_MINOR_PER_MILLION: '1000',
    MODEL_TENANT_LIMIT_MINOR: '1',
  });
  const actor = { id: 'test-owner', role: 'owner', project, tenant };
  async function makeCase() {
    return tx(tenant, async (db) => {
      const v = await create(db, actor, {
        project,
        work_pack_version: 'software_change@1.0.0',
        source_system: 'test',
        source_id: randomUUID(),
        plan: {
          goal: '测试模型预算',
          source_version: 'v1',
          scope: '草稿',
          recipient: 'owner',
          hours: 1,
          rate_minor: '1',
          checks: ['check'],
          repository: 'pilot/repository',
          base_commit: 'a'.repeat(40),
          delivery_date: '2027-01-01',
        },
      });
      const c = await getCase(db, v.case_id, project, true);
      c.stage = 'ANALYZING';
      requestAnalysis(c);
      await db.query("UPDATE cases SET stage='ANALYZING',data=$2 WHERE id=$1", [
        c.id,
        c.data,
      ]);
      return c.id;
    });
  }
  const ids = await Promise.all([makeCase(), makeCase()]);
  const reserve = (id) =>
    tx(tenant, async (db) =>
      reserveAnalysis(db, await getCase(db, id, project, true)),
    );
  const jobs = await Promise.all(ids.map(reserve));
  assert.equal(jobs.filter(Boolean).length, 1);
  const index = jobs.findIndex(Boolean),
    job = jobs[index];
  const result = await analyze(job);
  assert.equal(result.actual, '1');
  assert.deepEqual(result.draft.evidence_refs, [job.source]);
  await tx(tenant, async (db) =>
    finishAnalysis(
      db,
      await getCase(db, ids[index], project, true),
      job,
      result,
    ),
  );
  process.env.MODEL_TENANT_LIMIT_MINOR = '2';
  const id3 = await makeCase(),
    j3 = await reserve(id3);
  assert.ok(j3);
  accept = false;
  await assert.rejects(analyze(j3));
  await tx(tenant, async (db) =>
    finishAnalysis(db, await getCase(db, id3, project, true), j3, null),
  );
  const last = await makeCase();
  assert.equal(await reserve(last), null);
  const rows = await tx(tenant, (db) =>
    db.query(
      'SELECT status,actual_minor,estimate_minor FROM usage_runs ORDER BY created_at',
    ),
  );
  assert.deepEqual(
    rows.rows.map((r) => r.status),
    ['SETTLED', 'UNKNOWN'],
  );
  assert.equal(rows.rows[1].estimate_minor, '1');
  assert.equal(rows.rows[1].actual_minor, null);
});
