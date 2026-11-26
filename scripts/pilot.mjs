import { randomUUID } from 'node:crypto';
export const api = 'http://127.0.0.1:' + process.env.PORT,
  peer = 'http://127.0.0.1:' + process.env.SIM_PORT;
export async function call(
  path,
  {
    body,
    version,
    token = process.env.OWNER_TOKEN,
    key = randomUUID(),
    base = api,
    method,
    headers = {},
  } = {},
) {
  const r = await fetch(base + path, {
    method: method ?? (body === undefined ? 'GET' : 'POST'),
    headers: {
      authorization: 'Bearer ' + token,
      'content-type': 'application/json',
      'idempotency-key': key,
      ...(version === undefined ? {} : { 'if-match': '"' + version + '"' }),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  });
  const raw = await r.text();
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    data = raw;
  }
  return { status: r.status, data, etag: r.headers.get('etag') };
}
export async function ok(path, opts) {
  const r = await call(path, opts);
  if (r.status >= 300)
    throw Error(path + ' ' + r.status + ' ' + JSON.stringify(r.data));
  return r.data;
}
export const op = (path, body) =>
  ok('/operator/' + path, {
    base: peer,
    token: process.env.SIM_ADMIN_TOKEN,
    body,
  });
export const read = (id) => ok('/v1/cases/' + id);
export async function change(id, operation, body) {
  const c = await read(id);
  return ok('/v1/cases/' + id + '/' + operation, { version: c.version, body });
}
export async function until(id, predicate, timeout = 45000) {
  const end = Date.now() + timeout;
  let c;
  while (Date.now() < end) {
    c = await read(id);
    if (predicate(c)) return c;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw Error(
    '等待超时 ' +
      id +
      ' ' +
      JSON.stringify({
        stage: c?.stage,
        hold: c?.hold,
        actions: c?.actions,
        history: c?.history?.slice(-3),
      }),
  );
}
export const patch =
  'diff --git a/message.txt b/message.txt\n--- a/message.txt\n+++ b/message.txt\n@@ -1 +1 @@\n-initial\n+approved change\n';
export async function sampleChange(source = 'CHG-' + randomUUID().slice(0, 8)) {
  const f = await op('fixture');
  return {
    project: process.env.PROJECT_ID,
    work_pack_version: 'software_change@1.0.0',
    source_system: 'test-desk',
    source_id: source,
    plan: {
      goal: '更新验收提示文案',
      source_version: 'v1',
      scope: '更新 message.txt 的用户提示',
      recipient: '实施组',
      hours: 2,
      rate_minor: '20000',
      delivery_date: '2027-02-01',
      repository: f.repository,
      base_commit: f.base_commit,
      checks: f.checks,
    },
  };
}
export async function approve(id) {
  const c = await until(id, (c) =>
    c.approvals.some((d) => d.revision === c.plan_revision && d.instance),
  );
  return op('decisions', {
    instance: c.approvals.at(-1).instance,
    status: 'APPROVED',
    approver: 'pilot-oa-reviewer',
  });
}
export async function requestDecision(id) {
  return change(id, 'decisions', {
    valid_until: new Date(Date.now() + 86400000).toISOString(),
  });
}
