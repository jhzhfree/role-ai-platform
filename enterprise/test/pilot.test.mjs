import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import pg from 'pg';
import {
  api,
  approve,
  call,
  change,
  ok,
  op,
  patch,
  peer,
  read,
  requestDecision,
  sampleChange,
  until,
} from '../scripts/pilot.mjs';
import { submitPatch } from '../scripts/device.mjs';
const create = async (b) => (await ok('/v1/cases', { body: b })).case_id;
const changeCase = async () => create(await sampleChange());
const node = (route, b, key) =>
  call('/v1/leases/' + route, { token: process.env.NODE_TOKEN, body: b, key });
async function claim(id) {
  for (let i = 0; i < 25; i++) {
    const r = await node('claim', { capability: 'draft.patch', case_id: id });
    if (r.status !== 204) {
      assert.equal(r.status, 200);
      return r.data;
    }
    await new Promise((r) => setTimeout(r, 80));
  }
  throw Error('任务未能领取');
}
async function task(id) {
  await change(id, 'start', {});
  await requestDecision(id);
  await approve(id);
  return until(id, (c) => c.task && !c.task.completed);
}
const waitStage = (id, stage) => until(id, (c) => c.stage === stage);
async function accept(id, c) {
  return ok('/v1/cases/' + id + '/acceptances', {
    version: c.version,
    token: c.work_pack_version.startsWith('expense')
      ? process.env.FINANCE_TOKEN
      : process.env.OWNER_TOKEN,
    body: {
      outcome: 'ACCEPTED',
      comment: '验收冻结候选',
      evidence_bundle_digest: c.candidate.digest,
    },
  });
}
function expense(lines) {
  return {
    work_pack_version: 'expense_precheck@1.0.0',
    project: process.env.PROJECT_ID,
    source_system: 'expense-desk',
    source_id: randomUUID(),
    plan: {
      goal: '差旅预审',
      applicant: '经办人',
      source_version: 'v1',
      lines,
    },
  };
}
function line(invoice, amount_minor = '3800', currency = 'CNY') {
  return { invoice, amount_minor, currency, source_ref: '票据附件/第1页' };
}
test('HTTP 受理并发重放、源键去重、ETag 和角色权限', async () => {
  const b = await sampleChange(),
    key = randomUUID();
  const batch = await Promise.all(
    Array.from({ length: 8 }, () => call('/v1/cases', { body: b, key })),
  );
  assert.ok(batch.every((r) => r.status === 202));
  const id = batch[0].data.case_id;
  assert.equal(new Set(batch.map((r) => r.data.case_id)).size, 1);
  assert.equal(
    (await call('/v1/cases', { body: { ...b, source_id: 'other' }, key }))
      .status,
    409,
  );
  assert.equal(await create(b), id);
  const path = '/v1/cases/' + id;
  assert.equal(
    (await call(path, { token: process.env.OTHER_PROJECT_TOKEN })).status,
    404,
  );
  assert.equal(
    (await call(path, { token: process.env.NODE_TOKEN })).status,
    403,
  );
  assert.equal((await call(path + '/start', { body: {} })).status, 428);
  assert.equal(
    (await call(path + '/start', { body: {}, version: 0 })).status,
    412,
  );
  const k = randomUUID();
  const r = await call(path + '/start', { body: {}, version: 1, key: k });
  assert.equal(r.status, 202);
  assert.deepEqual(
    (await call(path + '/start', { body: {}, version: 1, key: k })).data,
    r.data,
  );
  assert.equal(
    (await read(id)).history.filter((h) => h.kind === 'CaseCreated').length,
    1,
  );
});
test('运行账号的 RLS 屏蔽其他租户的案件', async () => {
  const id = await changeCase(),
    db = new pg.Client({
      host: '127.0.0.1',
      port: +process.env.PG_PORT,
      database: 'platform',
      user: 'platform_api',
      password: process.env.DB_PASSWORD,
    });
  await db.connect();
  try {
    await db.query('BEGIN');
    await db.query("SELECT set_config('app.tenant_id',$1,true)", [
      randomUUID(),
    ]);
    assert.equal(
      (await db.query('SELECT id FROM cases WHERE id=$1', [id])).rowCount,
      0,
    );
    await assert.rejects(
      db.query('INSERT INTO artifacts VALUES($1,$2,$3,$4,1,$5)', [
        process.env.TENANT_ID,
        id,
        randomUUID(),
        'x',
        Buffer.from('x'),
      ]),
      (e) => e.code === '42501',
    );
  } finally {
    await db.query('ROLLBACK');
    await db.end();
  }
});
test('回调验签、事件重复与同键异载荷', async () => {
  const path = '/v1/connectors/oa/events',
    ts = String(Math.floor(Date.now() / 1000));
  const b = {
    event_id: randomUUID(),
    instance: 'unmapped-test-' + randomUUID(),
  };
  const signed = (body) => ({
    'x-timestamp': ts,
    'x-signature': createHmac('sha256', process.env.CALLBACK_KEY)
      .update(ts + '.' + JSON.stringify(body))
      .digest('hex'),
  });
  assert.equal((await call(path, { body: b })).status, 401);
  assert.equal((await call(path, { body: b, headers: signed(b) })).status, 202);
  assert.equal((await call(path, { body: b, headers: signed(b) })).status, 202);
  const other = { ...b, instance: 'another' };
  assert.equal(
    (await call(path, { body: other, headers: signed(other) })).status,
    409,
  );
});
test('旧 OA 结论保留，新方案等待新批准', async () => {
  const id = await changeCase();
  await change(id, 'start', {});
  await requestDecision(id);
  const old = await until(id, (c) => c.approvals[0]?.instance);
  await change(id, 'plans', {
    reason: '扩大范围',
    plan: { ...old.plan, hours: 4 },
  });
  await op('decisions', {
    instance: old.approvals[0].instance,
    status: 'APPROVED',
    approver: 'reviewer',
  });
  await until(id, (c) =>
    c.history.some(
      (h) =>
        h.kind === 'PriorDecisionObserved' &&
        h.detail.instance === old.approvals[0].instance,
    ),
  );
  await requestDecision(id);
  const c = await until(id, (c) => c.approvals[1]?.instance);
  assert.equal(c.stage, 'AWAITING_DECISION');
  assert.equal(c.approvals[0].status, 'SUPERSEDED');
  assert.notEqual(c.approvals[0].digest, c.approvals[1].digest);
  assert.equal(c.actions.filter((a) => a.kind === 'project.create').length, 0);
});
test('项目已落单但响应丢失时对账；退回后重做 CI；证据关联同一提交和回填单', async () => {
  const id = await changeCase();
  await op('lose-next-response', { kind: 'project.create' });
  await task(id);
  let c = await read(id);
  assert.ok(c.history.some((h) => h.kind === 'ActionUnknown'));
  assert.equal(
    c.actions.filter(
      (a) => a.kind === 'project.create' && a.status === 'CONFIRMED',
    ).length,
    1,
  );
  await submitPatch(patch, id);
  c = await waitStage(id, 'AWAITING_ACCEPTANCE');
  const first = c.candidate.digest;
  assert.equal(
    (
      await call('/v1/cases/' + id + '/acceptances', {
        version: c.version,
        body: {
          outcome: 'ACCEPTED',
          comment: 'wrong',
          evidence_bundle_digest: 'wrong',
        },
      })
    ).status,
    409,
  );
  for (const [fields, code] of [
    [{ rework_reason: 'UNKNOWN' }, 'INVALID_REWORK_REASON'],
    [{ criterion_id: 'outside' }, 'INVALID_REWORK_CRITERION'],
    [{ outcome: 'ACCEPTED', rework_reason: 'OTHER' }, 'INVALID_REWORK_REASON'],
  ]) {
    const invalid = await call('/v1/cases/' + id + '/acceptances', {
      version: c.version,
      body: {
        outcome: 'RETURNED',
        comment: '核对候选',
        evidence_bundle_digest: first,
        ...fields,
      },
    });
    assert.equal(invalid.status, 400);
    assert.equal(invalid.data.code, code);
  }
  const returnedCommit = c.draft.commit;
  await change(id, 'acceptances', {
    outcome: 'RETURNED',
    comment: '更新交付文案',
    rework_reason: 'IMPLEMENTATION',
    evidence_bundle_digest: first,
  });
  await until(id, (c) => c.task && !c.task.completed);
  await submitPatch(patch.replace('approved change', 'revised change'), id);
  c = await waitStage(id, 'AWAITING_ACCEPTANCE');
  const returned = c.history.filter((h) => h.kind === 'HumanAcceptance');
  assert.equal(returned.length, 1);
  assert.deepEqual(
    [
      returned[0].detail.rework_reason,
      returned[0].detail.digest,
      returned[0].detail.commit,
      returned[0].detail.round,
      returned[0].detail.plan_revision,
    ],
    ['IMPLEMENTATION', first, returnedCommit, 1, 1],
  );
  assert.notEqual(c.candidate.digest, first);
  assert.equal(c.draft.commit, c.ci.commit);
  const artifact = '/v1/cases/' + id + '/artifacts/' + c.artifact.id;
  assert.equal(
    (await call(artifact, { token: process.env.OTHER_PROJECT_TOKEN })).status,
    404,
  );
  assert.equal(
    createHash('sha256')
      .update((await call(artifact)).data)
      .digest('hex'),
    c.artifact.sha256,
  );
  await accept(id, c);
  const done = await waitStage(id, 'ACCEPTED'),
    final = await ok('/v1/cases/' + id + '/evidence');
  assert.equal(final.digest, done.finalDigest);
  assert.equal(final.candidate.digest, done.acceptance.digest);
  assert.equal(final.receipt.target, done.projectReceipt.external_id);
  assert.equal(
    final.candidate.bundle.approval.instance,
    done.approvals[0].instance,
  );
});
test('方案改版隔离旧租约，并在已存在项目包上更正', async () => {
  const id = await changeCase();
  const c = await task(id);
  const claimed = await claim(id);
  await change(id, 'plans', {
    plan: { ...c.plan, scope: '修订范围' },
    reason: '范围变更',
  });
  assert.equal(
    (
      await node(claimed.task_id + '/complete', {
        generation: claimed.generation,
        token: claimed.token,
        plan_revision: 1,
      })
    ).status,
    409,
  );
  await requestDecision(id);
  await approve(id);
  const n = await until(id, (c) => c.plan_revision === 2 && c.task);
  assert.equal(n.actions.filter((a) => a.kind === 'project.create').length, 1);
  assert.equal(n.projectReceipt.kind, 'project.amend');
  assert.equal(n.projectReceipt.object_id, c.projectReceipt.external_id);
  await change(id, 'revocations', { reason: '委托撤销' });
  assert.equal(
    (await node('claim', { capability: 'draft.patch', case_id: id })).status,
    204,
  );
});
test('节点完成校验摘要和代次，失败独立 CI 留下结果并重派', async () => {
  const id = await changeCase();
  await task(id);
  const l = await claim(id);
  const content = patch.replace('+approved change', '+initial'),
    sha = createHash('sha256').update(content).digest('hex');
  const input = {
    generation: l.generation,
    token: l.token,
    plan_revision: l.plan_revision,
    base_commit: l.base_commit,
    content,
    sha256: sha,
  };
  assert.equal(
    (
      await node(l.task_id + '/complete', {
        ...input,
        generation: l.generation + 1,
      })
    ).status,
    409,
  );
  assert.equal(
    (await node(l.task_id + '/complete', { ...input, sha256: 'wrong' })).status,
    409,
  );
  const bad = patch.replace('+approved change', '+  '); // No visible message. Git can reject whitespace or CI can reject the content.
  const r = await node(l.task_id + '/complete', {
    ...input,
    content: bad,
    sha256: createHash('sha256').update(bad).digest('hex'),
  });
  assert.equal(r.status, 200);
  const after = await until(id, (c) => c.task && c.task.id !== l.task_id);
  assert.equal(after.stage, 'IMPLEMENTING');
  assert.equal(after.candidate, null);
  await submitPatch(
    patch
      .replace('+approved change', '+first\n+second')
      .replace('@@ -1 +1 @@', '@@ -1 +1,2 @@'),
    id,
  );
  const good = await waitStage(id, 'AWAITING_ACCEPTANCE');
  assert.equal(good.ci.status, 'PASSED');
});
test('费用预审完成、跨案件重复候选、例外 OA 与财务交接', async () => {
  const invoice = 'INV-' + randomUUID();
  const id = await create(expense([line(invoice)]));
  await change(id, 'start', {});
  let c = await waitStage(id, 'AWAITING_ACCEPTANCE');
  assert.equal(c.review.totals_minor.CNY, '3800');
  assert.deepEqual(c.review.exceptions, []);
  await accept(id, c);
  const done = await waitStage(id, 'ACCEPTED');
  assert.equal(done.finalReceipt.kind, 'finance.handoff');
  const id2 = await create(expense([line(invoice), line('', '100', 'USD')]));
  await change(id2, 'start', {});
  c = await until(id2, (c) => c.review);
  assert.equal(c.stage, 'ANALYZING');
  assert.deepEqual(c.review.totals_minor, { CNY: '3800', USD: '100' });
  assert.ok(
    c.review.exceptions.some(
      (r) => r.rule === 'previous_case_candidate' && r.prior_case_id === id,
    ),
  );
  assert.ok(c.review.exceptions.some((r) => r.rule === 'missing_invoice'));
  await requestDecision(id2);
  await approve(id2);
  c = await waitStage(id2, 'AWAITING_ACCEPTANCE');
  await accept(id2, c);
  await waitStage(id2, 'ACCEPTED');
});

test('双岗草稿引用同版方案，预留与结算可追溯，工作包锁入 OA 快照', async () => {
  const id = await changeCase();
  await change(id, 'start', {});
  await change(id, 'analyses', {});
  const c = await until(id, (c) => c.analysis?.drafts?.qa_designer);
  assert.equal(c.usage.length, 2);
  assert.ok(
    c.usage.every(
      (u) =>
        u.status === 'SETTLED' &&
        u.model === 'local-rules@1' &&
        u.actual_minor === '0',
    ),
  );
  assert.equal(
    c.analysis.drafts.architect.evidence_refs[0],
    c.analysis.drafts.qa_designer.evidence_refs[0],
  );
  await requestDecision(id);
  const d = (await read(id)).approvals[0];
  assert.equal(d.snapshot.work_pack_manifest.digest, c.pack_version.digest);
  assert.deepEqual(d.snapshot.role_drafts, c.analysis.drafts);
});
test('财务角色隔离、委托取消与终态', async () => {
  const id = await changeCase();
  assert.equal(
    (await call('/v1/cases/' + id, { token: process.env.FINANCE_TOKEN }))
      .status,
    404,
  );
  const fin = await create(expense([line(randomUUID())]));
  await change(fin, 'start', {});
  const c = await waitStage(fin, 'AWAITING_ACCEPTANCE');
  assert.equal(
    (
      await call('/v1/cases/' + fin + '/acceptances', {
        version: c.version,
        body: {
          comment: '签收',
          outcome: 'ACCEPTED',
          evidence_bundle_digest: c.candidate.digest,
        },
      })
    ).status,
    403,
  );
  await change(id, 'cancellations', { reason: '撤回测试案件' });
  assert.equal((await read(id)).stage, 'CANCELED');
  assert.equal(
    (
      await call('/v1/cases/' + id + '/start', {
        version: (await read(id)).version,
        body: {},
      })
    ).status,
    409,
  );
});
test('独立 CI 检测实际提交不合格，重派后才能验收', async () => {
  const b = await sampleChange();
  b.plan.checks.push('message.single-line');
  const id = await create(b),
    before = await task(id);
  const two = patch
    .replace('@@ -1 +1 @@', '@@ -1 +1,2 @@')
    .replace('+approved change', '+first\n+second');
  await submitPatch(two, id);
  const c = await until(id, (c) => c.task && c.task.id !== before.task.id);
  assert.ok(
    c.history.some(
      (h) =>
        h.kind === 'IndependentCIObserved' &&
        h.detail.result.status === 'FAILED',
    ),
  );
  assert.equal(c.candidate, null);
  await submitPatch(patch, id);
  await waitStage(id, 'AWAITING_ACCEPTANCE');
});

test('回执认领、交接和只读回查：晚到单据完成原财务动作', async () => {
  const id = await create(expense([line(randomUUID())]));
  const fault = { case_id: id, kind: 'finance.handoff' };
  const queue = '/v1/receipt-exceptions?q=' + id;
  await op('receipt-visibility', { ...fault, visible: false });
  try {
    await change(id, 'start', {});
    await accept(id, await waitStage(id, 'AWAITING_ACCEPTANCE'));
    const c = await until(id, (c) => c.receipt_reviews.length > 0);
    const action = c.receipt_reviews[0].action_id;
    const endpoint = '/v1/cases/' + id + '/receipt-reviews';
    const claim = {
      action_id: action,
      operation: 'claim',
      note: '财务正在核对原交接号',
    };
    assert.equal(
      (await call(queue, { token: process.env.FINANCE_TOKEN })).status,
      403,
    );
    assert.equal(
      (
        await ok('/v1/receipt-exceptions?q=' + action, {
          token: process.env.OTHER_PROJECT_TOKEN,
        })
      ).items.length,
      0,
    );
    assert.equal(
      (await ok('/v1/receipt-exceptions?q=' + action)).items[0].case_id,
      id,
    );
    assert.equal(
      (
        await call(endpoint, {
          body: claim,
          version: c.version,
          token: process.env.FINANCE_TOKEN,
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await call(endpoint, {
          body: { action_id: action, operation: 'lookup' },
          version: c.version,
        })
      ).status,
      409,
    );
    const key = randomUUID();
    const claimed = await ok(endpoint, {
      body: claim,
      version: c.version,
      key,
    });
    assert.deepEqual(
      await ok(endpoint, { body: claim, version: c.version, key }),
      claimed,
    );
    assert.equal(
      (await call(endpoint, { body: claim, version: c.version })).status,
      412,
    );
    assert.equal(
      (await call(endpoint, { body: claim, version: claimed.version })).status,
      409,
    );
    await change(id, 'receipt-reviews', {
      action_id: action,
      operation: 'release',
      note: '交接核对',
    });
    assert.equal(
      (await ok('/v1/receipt-exceptions?q=' + action)).items[0].assignee,
      null,
    );
    await change(id, 'receipt-reviews', claim);
    await change(id, 'receipt-reviews', {
      action_id: action,
      operation: 'lookup',
    });
    const unresolved = await until(
      id,
      (c) => c.receipt_reviews[0]?.lookup_result === 'NOT_FOUND',
    );
    assert.equal(unresolved.stage, 'FINALIZING');
    assert.equal(
      unresolved.actions.filter((a) => a.kind === 'finance.handoff')[0].status,
      'UNKNOWN',
    );
    await op('receipt-visibility', { ...fault, visible: true });
    const done = await waitStage(id, 'ACCEPTED');
    assert.deepEqual(done.receipt_reviews, []);
    assert.equal(
      (await ok('/v1/receipt-exceptions?q=' + action)).items.length,
      0,
    );
    assert.equal(done.finalReceipt.key, action);
    assert.equal(
      done.history.filter(
        (h) => h.kind === 'DispatchReserved' && h.detail.action === action,
      ).length,
      1,
    );
    assert.equal(
      done.history.filter((h) => h.kind === 'ReceiptClaimed').length,
      2,
    );
    assert.equal(
      done.history.filter((h) => h.kind === 'ReceiptLookupFinished').length,
      1,
    );
    assert.equal(
      (await call(endpoint, { body: claim, version: done.version })).status,
      409,
    );
  } finally {
    await op('receipt-visibility', { ...fault, visible: true });
  }
});

test('费用逐行预审保留原件定位、例外依据和分币种精确合计', async () => {
  const invoice = randomUUID();
  const rows = [
    line(invoice, '500000'),
    line(invoice, '500001'),
    line('', '0', 'KWD'),
    line(randomUUID(), '999999999999999', 'JPY'),
    line(randomUUID(), '999999999999999', 'JPY'),
  ];
  rows[1].source_ref = '附件 A|第 2 页';
  const id = await create(expense(rows));
  await change(id, 'start', {});
  const c = await until(id, (c) => c.review);
  assert.deepEqual(c.review.totals_minor, {
    CNY: '1000001',
    KWD: '0',
    JPY: '1999999999999998',
  });
  assert.equal(c.review.fields[1].source_ref, rows[1].source_ref);
  assert.deepEqual(
    c.review.fields.map((f) => f.line),
    [1, 2, 3, 4, 5],
  );
  assert.equal(
    c.review.exceptions.some((e) => e.line === 1),
    false,
  );
  assert.deepEqual(
    c.review.exceptions.filter((e) => e.line === 2).map((e) => e.rule),
    ['duplicate_invoice', 'finance_review_required'],
  );
  assert.deepEqual(
    c.review.exceptions.find((e) => e.line === 2 && e.reasons).reasons,
    ['above_limit'],
  );
  assert.deepEqual(
    c.review.exceptions.find((e) => e.line === 3 && e.reasons).reasons,
    ['foreign_currency', 'zero_amount'],
  );
  await requestDecision(id);
  const frozen = (await read(id)).approvals[0].snapshot.review;
  assert.deepEqual(frozen, c.review);
});

test('签收时复核冻结检查项，矛盾的同名结果支持退回返工', async () => {
  const id = await changeCase();
  await task(id);
  await submitPatch(patch, id);
  const original = await waitStage(id, 'AWAITING_ACCEPTANCE');
  assert.deepEqual(original.change_review.problems, []);
  // Model a candidate already awaiting review under the older CI contract.
  const db = new pg.Client({
    host: '127.0.0.1',
    port: +process.env.PG_PORT,
    database: 'platform',
    user: 'platform_api',
    password: process.env.DB_PASSWORD,
  });
  await db.connect();
  try {
    await db.query('BEGIN');
    await db.query("SELECT set_config('app.tenant_id',$1,true)", [
      process.env.TENANT_ID,
    ]);
    const checks = [
      ...original.ci.checks,
      { name: original.plan.checks[0], passed: false },
    ];
    await db.query(
      "UPDATE cases SET data=jsonb_set(data,'{ci,checks}',$2::jsonb),version=version+1 WHERE id=$1",
      [id, JSON.stringify(checks)],
    );
    await db.query('COMMIT');
  } finally {
    await db.end();
  }
  const c = await read(id);
  assert.ok(c.change_review.checks.some((x) => x.result === 'AMBIGUOUS'));
  const result = await call('/v1/cases/' + id + '/acceptances', {
    version: c.version,
    body: {
      evidence_bundle_digest: c.candidate.digest,
      outcome: 'ACCEPTED',
      comment: '核对',
    },
  });
  assert.equal(result.status, 409);
  assert.equal(result.data.code, 'ACCEPTANCE_EVIDENCE_MISMATCH');
  assert.equal(
    (await read(id)).actions.some((a) => a.kind === 'project.attach'),
    false,
  );
  await change(id, 'acceptances', {
    evidence_bundle_digest: c.candidate.digest,
    outcome: 'RETURNED',
    comment: '请核对 CI 数据',
  });
  assert.equal((await read(id)).stage, 'IMPLEMENTING');
});

test('修订后签收对照当前项目更正动作，并保留最初项目包单号', async () => {
  const id = await changeCase();
  const first = await task(id);
  await change(id, 'plans', {
    reason: '调整范围和工时',
    plan: { ...first.plan, scope: '修订后的实际发令范围', hours: 3 },
  });
  await requestDecision(id);
  await approve(id);
  await until(id, (c) => c.task);
  await submitPatch(patch, id);
  const c = await waitStage(id, 'AWAITING_ACCEPTANCE');
  assert.equal(c.projectReceipt.kind, 'project.amend');
  assert.equal(c.projectReceipt.object_id, first.projectReceipt.external_id);
  assert.equal(c.change_review.project_terms.scope, '修订后的实际发令范围');
  assert.equal(c.change_review.project_terms.amount_minor, '60000');
  assert.deepEqual(c.change_review.problems, []);
  await accept(id, c);
  const done = await waitStage(id, 'ACCEPTED');
  assert.deepEqual(
    done.change_review.project_terms,
    c.change_review.project_terms,
  );
  assert.equal(done.acceptedBundle.digest, c.candidate.digest);
});

const requester = process.env.REQUESTER_TOKEN;
const owner = process.env.OWNER_TOKEN;
const intakeBody = {
  problem: '报销重复提交',
  impact: '财务复核',
  expected: '提交前提醒',
};
const submit = (key = randomUUID()) =>
  ok('/v1/intakes', { token: requester, body: intakeBody, key });
const applicant = (id) => ok('/v1/cases/' + id, { token: requester });

test('员工补充、负责人评估及版本化立项交接沿用同案和正式 OA', async () => {
  const key = randomUUID();
  const [r, retry] = await Promise.all([submit(key), submit(key)]);
  assert.equal(retry.case_id, r.case_id);
  const id = r.case_id,
    path = '/v1/cases/' + id;
  assert.equal(
    (await call(path + '/plans', { version: r.version, body: {} })).status,
    409,
  );
  assert.equal(
    (
      await call(path + '/assessments', {
        token: requester,
        version: r.version,
        body: {},
      })
    ).status,
    403,
  );
  assert.equal(
    (await call(path + '/evidence', { token: requester })).status,
    404,
  );
  assert.equal(
    (await call(path, { token: process.env.OTHER_PROJECT_TOKEN })).status,
    404,
  );
  await change(id, 'assessments', { outcome: 'DEFER', note: '等待业务样例' });
  const deferred = await read(id);
  const opinions = await Promise.all(
    ['需要一笔样例', '需要一个复现步骤'].map((note) =>
      call(path + '/assessments', {
        version: deferred.version,
        body: { outcome: 'SUPPLEMENT', note },
      }),
    ),
  );
  assert.deepEqual(opinions.map((v) => v.status).sort(), [202, 412]);
  const c = await applicant(id);
  assert.equal(c.stage, 'INTAKE_SUPPLEMENT');
  assert.equal(c.actions, undefined);
  const reply = { note: '同一项目票号出现两次。' };
  await ok(path + '/supplements', {
    token: requester,
    body: reply,
    version: c.version,
  });
  await change(id, 'assessments', {
    outcome: 'RECOMMEND',
    note: '保留例外并立项',
  });
  const proposed = await read(id);
  const request = {
    plan: (await sampleChange()).plan,
    valid_until: new Date(Date.now() + 86400000).toISOString(),
  };
  const invalid = await call(path + '/initiation', {
    body: { ...request, valid_until: 'invalid' },
    version: proposed.version,
  });
  assert.equal(invalid.status, 400);
  assert.equal((await read(id)).stage, 'INTAKE_PLANNING');
  const handoffKey = randomUUID();
  await ok(path + '/initiation', {
    body: request,
    version: proposed.version,
    key: handoffKey,
  });
  await ok(path + '/initiation', {
    body: request,
    version: proposed.version,
    key: handoffKey,
  });
  const pending = await read(id);
  assert.equal(pending.approvals.length, 1);
  assert.equal(
    pending.actions.filter((a) => a.kind === 'project.create').length,
    0,
  );
  assert.equal(
    pending.approvals[0].snapshot.intake.problem,
    intakeBody.problem,
  );
  assert.ok(
    pending.approvals[0].snapshot.intake.assessment_record.some(
      (r) => r.detail.note === reply.note,
    ),
  );
  await approve(id);
  await until(id, (v) => v.projectReceipt);
  const linked = await applicant(id);
  assert.ok(linked.project_package);
  await change(id, 'plans', {
    reason: '调整工时',
    plan: { ...request.plan, hours: 3 },
  });
  assert.equal((await applicant(id)).intake.requester, linked.intake.requester);
});

test('拒绝原因可追溯，发起人只能查看自己的需求', async () => {
  const other = await ok('/v1/cases', { body: await sampleChange() });
  const { case_id: id } = await submit();
  await change(id, 'assessments', { outcome: 'REJECT', note: '已有相同功能' });
  // A second employee in the same tenant and project must remain invisible.
  const { tx, tenant, project, pool } = await import('../dist/common.js');
  const { submitIntake } = await import('../dist/intake.js');
  const another = await tx(tenant, (db) =>
    submitIntake(
      db,
      { tenant, project, role: 'requester', id: 'second-applicant' },
      intakeBody,
    ),
  );
  assert.equal(
    (await call('/v1/cases/' + another.case_id, { token: requester })).status,
    404,
  );
  assert.equal(
    (
      await call('/v1/cases/' + another.case_id + '/supplements', {
        token: requester,
        body: { note: '补充' },
        version: another.version,
      })
    ).status,
    404,
  );
  await pool.end();
  const own = await applicant(id);
  assert.equal(own.stage, 'CANCELED');
  assert.equal(own.updates.at(-1).detail.note, '已有相同功能');
  const list = await ok('/v1/cases', { token: requester });
  assert.ok(list.some((c) => c.id === id));
  assert.ok(
    !list.some((c) => c.id === other.case_id || c.id === another.case_id),
  );
  assert.equal(
    (await call('/v1/cases/' + other.case_id, { token: requester })).status,
    404,
  );
  assert.equal(
    (
      await call('/v1/cases/' + id + '/assessments', {
        token: owner,
        version: own.version,
        body: { outcome: 'RECOMMEND', note: '再次办理' },
      })
    ).status,
    409,
  );
});
