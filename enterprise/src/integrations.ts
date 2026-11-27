import { createServer } from 'node:http';
import { mkdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import {
  check,
  bytes,
  digest,
  env,
  equal,
  Fault,
  json,
  type Data,
} from './common';
import { ciStatus, deploymentStatus, oaStatus, vendorEffect } from './vendors';

mkdirSync('.local/gateway', { recursive: true, mode: 0o700 });
const journal = new DatabaseSync('.local/gateway/actions.sqlite');
journal.exec(
  'PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS effects(key TEXT PRIMARY KEY, request TEXT NOT NULL, pipeline TEXT, receipt TEXT)',
);
async function effect(key: string, input?: Data) {
  check(/^[a-f0-9-]{36}$/.test(key), 400, 'INVALID_KEY');
  let send = false;
  if (input) {
    check(
      input.digest ===
        digest('action', {
          kind: input.kind,
          target: input.target,
          payload: input.payload,
        }),
      400,
      'INVALID_DIGEST',
    );
    send =
      journal
        .prepare('INSERT OR IGNORE INTO effects(key,request) VALUES(?,?)')
        .run(key, JSON.stringify(input)).changes === 1;
  }
  const row = journal.prepare('SELECT * FROM effects WHERE key=?').get(key);
  if (!row) return null;
  const b = JSON.parse(String(row.request));
  check(
    !input || (b.digest === input.digest && b.case_id === input.case_id),
    409,
    'KEY_CONFLICT',
  );
  if (row.receipt) return JSON.parse(String(row.receipt));
  const r = await vendorEffect(
    b,
    send,
    row.pipeline ? String(row.pipeline) : undefined,
    (id) =>
      journal.prepare('UPDATE effects SET pipeline=? WHERE key=?').run(id, key),
  );
  if (r)
    journal
      .prepare('UPDATE effects SET receipt=? WHERE key=?')
      .run(JSON.stringify(r), key);
  return r;
}
createServer(async (req, res) => {
  try {
    const [, area, id, extra] = new URL(
      req.url ?? '/',
      'http://localhost',
    ).pathname.split('/');
    const write = req.method === 'POST';
    check(
      equal(
        req.headers.authorization ?? '',
        'Bearer ' + env(write ? 'PEER_WRITE_TOKEN' : 'PEER_READ_TOKEN'),
      ),
      403,
      'FORBIDDEN',
    );
    check(!extra && (write || req.method === 'GET'), 404, 'NOT_FOUND');
    let result;
    if (write && area === 'effects' && !id) {
      const b = json(await bytes(req));
      result = await effect(b.key, b);
    } else if (!write && id) {
      if (area === 'effects') result = await effect(id);
      if (area === 'oa') result = await oaStatus(decodeURIComponent(id));
      if (area === 'ci') result = await ciStatus(id);
      if (area === 'deployments') result = await deploymentStatus(id);
    }
    res
      .writeHead(result ? 200 : 404, { 'content-type': 'application/json' })
      .end(JSON.stringify(result ?? {}));
  } catch (e) {
    res.writeHead(e instanceof Fault ? e.status : 502).end();
  }
}).listen(Number(env('SIM_PORT')), '127.0.0.1');
