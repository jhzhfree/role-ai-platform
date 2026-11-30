import {
  createHmac,
  createHash,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { Pool, type PoolClient } from 'pg';
const canonicalize: (v: unknown) => string = require('canonicalize').default;

export type Data = Record<string, any>;
export type Row = {
  tenant_id: string;
  id: string;
  project: string;
  pack: string;
  source_id: string;
  source_system: string;
  stage: string;
  revision: number;
  version: number;
  data: Data;
  updated_at: Date;
};
export type Actor = {
  transfer?: { case_id: string; to: string };
  id: string;
  role: 'owner' | 'requester' | 'finance' | 'node' | 'connector' | 'artifact';
  project: string;
  tenant: string;
};
export function env(key: string) {
  const v = process.env[key];
  if (!v) throw Error('缺少配置 ' + key);
  return v;
}
export const tenant = env('TENANT_ID'),
  project = env('PROJECT_ID');
export const apiBase = 'http://127.0.0.1:' + env('PORT');
export const providerBase =
  process.env.CONNECTOR_BASE_URL ?? 'http://127.0.0.1:' + env('SIM_PORT');
export const pool = new Pool({
  host: '127.0.0.1',
  port: Number(env('PG_PORT')),
  database: 'platform',
  user: 'platform_api',
  password: env('DB_PASSWORD'),
  connectionTimeoutMillis: 4000,
  statement_timeout: 8000,
});
export const uuid = () => randomUUID();
export const hash = (v: string | Buffer) =>
  createHash('sha256').update(v).digest('hex');
export const digest = (domain: string, v: unknown) =>
  hash('role-ai/' + domain + '/v1\n' + canonicalize(v));
export function equal(a: string, b: string) {
  return timingSafeEqual(
    createHash('sha256').update(a).digest(),
    createHash('sha256').update(b).digest(),
  );
}
export class Fault extends Error {
  constructor(
    public status: number,
    public code: string,
    msg = code,
  ) {
    super(msg);
  }
}
export function check(ok: unknown, status: number, code: string): asserts ok {
  if (!ok) throw new Fault(status, code);
}
export function str(v: unknown, name: string, max = 500) {
  check(
    typeof v === 'string' && v.trim() && v.length <= max,
    400,
    'INVALID_' + name,
  );
  return v.trim();
}
export function json(raw: Buffer): Data {
  let value;
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
  } catch {
    throw new Fault(400, 'INVALID_JSON');
  }
  check(
    value && typeof value === 'object' && !Array.isArray(value),
    400,
    'OBJECT_REQUIRED',
  );
  const stack: Set<string>[] = [];
  for (const m of raw
    .toString()
    .matchAll(/"(?:\\.|[^"\\])*"\s*:?|[{}\[\]]/gs)) {
    const token = m[0];
    if (token === '{' || token === '[') stack.push(new Set());
    else if (token === '}' || token === ']') stack.pop();
    else if (token.endsWith(':')) {
      const key = JSON.parse(token.slice(0, -1));
      const keys = stack.at(-1)!;
      check(!keys.has(key), 400, 'DUPLICATE_FIELD');
      keys.add(key);
    }
  }
  return value;
}
export async function bytes(req: IncomingMessage, max = 262144) {
  let n = 0;
  const parts: Buffer[] = [];
  for await (const p of req) {
    n += p.length;
    check(n <= max, 413, 'BODY_TOO_LARGE');
    parts.push(p);
  }
  return Buffer.concat(parts);
}
export async function identify(req: IncomingMessage): Promise<Actor> {
  const token = (req.headers.authorization ?? '').replace(/^Bearer /, '');
  if (token.startsWith('pc.')) {
    const [, claims, sig, ...extra] = token.split('.');
    const key = process.env.ENTERPRISE_BRIDGE_KEY;
    check(
      process.env.AUTH_MODE === 'paperclip' &&
        !extra.length &&
        key &&
        key.length >= 32 &&
        claims &&
        sig &&
        equal(
          sig,
          createHmac('sha256', key).update(claims).digest('base64url'),
        ),
      401,
      'INVALID_BOARD_TOKEN',
    );
    const grant = json(Buffer.from(claims, 'base64url'));
    const now = Math.floor(Date.now() / 1000);
    check(
      process.env.ENTERPRISE_COMPANY_ID &&
        grant.company === process.env.ENTERPRISE_COMPANY_ID &&
        grant.project === project &&
        typeof grant.sub === 'string' &&
        grant.sub &&
        ['requester', 'owner', 'finance'].includes(grant.role) &&
        Number.isSafeInteger(grant.exp) &&
        grant.exp >= now &&
        grant.exp <= now + 60,
      403,
      'BOARD_GRANT_EXPIRED',
    );
    return {
      id: 'paperclip/' + grant.sub,
      role: grant.role,
      tenant,
      project,
      transfer: grant.transfer,
    };
  }
  if (
    !['oidc', 'paperclip'].includes(process.env.AUTH_MODE ?? '') &&
    process.env.REQUESTER_TOKEN &&
    equal(token, process.env.REQUESTER_TOKEN)
  )
    return { id: 'pilot-requester', role: 'requester', project, tenant };
  const identities = [
    ['OWNER_TOKEN', 'project-owner', 'owner', project],
    ['SECOND_OWNER_TOKEN', 'project-deputy', 'owner', project],
    ['FINANCE_TOKEN', 'finance-reviewer', 'finance', project],
    ['OTHER_PROJECT_TOKEN', 'other-owner', 'owner', 'pilot-other'],
    ['ARTIFACT_TOKEN', 'draft-artifact-reader', 'artifact', project],
    ['NODE_TOKEN', 'linux-draft-01', 'node', project],
    ['CONNECTOR_TOKEN', 'connector-worker', 'connector', project],
  ] as const;
  for (const [key, id, role, p] of identities)
    if (
      !(
        ['oidc', 'paperclip'].includes(process.env.AUTH_MODE ?? '') &&
        (role === 'owner' || role === 'finance')
      ) &&
      (key !== 'SECOND_OWNER_TOKEN' || !!process.env[key]) &&
      equal(token, env(key))
    )
      return { id, role, project: p, tenant };
  if (process.env.AUTH_MODE === 'oidc' && token) {
    const { employee } = await import('./oidc.js');
    return employee(token);
  }
  throw new Fault(401, 'LOGIN_REQUIRED');
}
export async function tx<T>(
  tenantId: string,
  fn: (db: PoolClient) => Promise<T>,
  readOnly = false,
) {
  const db = await pool.connect();
  try {
    await db.query(
      readOnly ? 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY' : 'BEGIN',
    );
    await db.query("SELECT set_config('app.tenant_id',$1,true)", [tenantId]);
    const r = await fn(db);
    await db.query('COMMIT');
    return r;
  } catch (e) {
    await db.query('ROLLBACK');
    throw e;
  } finally {
    db.release();
  }
}
export async function getCase(
  db: PoolClient,
  id: string,
  p: string,
  lock = false,
): Promise<Row> {
  const r = await db.query(
    'SELECT * FROM cases WHERE id=$1 AND project=$2' +
      (lock ? ' FOR NO KEY UPDATE' : ''),
    [id, p],
  );
  check(r.rowCount, 404, 'CASE_NOT_FOUND');
  return r.rows[0];
}
export async function event(
  db: PoolClient,
  c: Row,
  kind: string,
  actor: string,
  detail: Data = {},
) {
  const r = await db.query(
    'UPDATE cases SET version=version+1,stage=$2,revision=$3,data=$4,updated_at=clock_timestamp() WHERE id=$1 RETURNING version',
    [c.id, c.stage, c.revision, c.data],
  );
  c.version = r.rows[0].version;
  await db.query(
    'INSERT INTO history(tenant_id,case_id,version,kind,actor,detail) VALUES($1,$2,$3,$4,$5,$6)',
    [c.tenant_id, c.id, c.version, kind, actor, detail],
  );
}
export const receiptView = (c: Row) => ({
  case_id: c.id,
  stage: c.stage,
  plan_revision: c.revision,
  version: c.version,
  status_url: '/v1/cases/' + c.id,
});
export async function rpc(path: string, body?: unknown, base = providerBase) {
  const key =
    base === apiBase
      ? 'CONNECTOR_TOKEN'
      : body === undefined
        ? 'PEER_READ_TOKEN'
        : 'PEER_WRITE_TOKEN';
  const url = new URL(base);
  check(
    url.protocol === 'https:' ||
      (url.protocol === 'http:' &&
        ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)),
    503,
    'CONNECTOR_ENDPOINT_INVALID',
  );
  const r = await fetch(base + path, {
    redirect: 'error',
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      authorization: 'Bearer ' + env(key),
      'content-type': 'application/json',
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(4500),
  });
  if (r.status === 404) return null;
  if (!r.ok) throw Error('连接器 HTTP ' + r.status);
  return (await r.json()) as Data;
}
