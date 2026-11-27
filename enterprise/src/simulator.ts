import { createServer } from 'node:http';
import { createHmac } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  apiBase,
  bytes,
  check,
  digest,
  env,
  equal,
  Fault,
  hash,
  json,
  str,
  uuid,
  type Data,
} from './common';

// Development-only peers. This Git fixture accepts a patch to one text file and runs fixed checks.
const root = resolve('.local/provider'),
  repo = join(root, 'repository.git');
mkdirSync(root, { recursive: true, mode: 0o700 });
const db = new DatabaseSync(join(root, 'systems.sqlite'));
db.exec(`PRAGMA journal_mode=WAL;
  CREATE TABLE IF NOT EXISTS deployments(id TEXT PRIMARY KEY,value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS effects(key TEXT PRIMARY KEY,digest TEXT NOT NULL,result TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS oa(instance TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS ci(draft TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS faults(kind TEXT PRIMARY KEY);
  CREATE TABLE IF NOT EXISTS delayed_receipts(case_id TEXT,kind TEXT,effect_key TEXT, PRIMARY KEY(case_id,kind));`);
const gitEnv = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Pilot Connector',
  GIT_AUTHOR_EMAIL: 'pilot@localhost',
  GIT_COMMITTER_NAME: 'Pilot Connector',
  GIT_COMMITTER_EMAIL: 'pilot@localhost',
  GIT_COMMITTER_DATE: '2026-01-01T00:00:00Z',
  GIT_AUTHOR_DATE: '2026-01-01T00:00:00Z',
};
function git(args: string[], input?: string, index?: string) {
  return execFileSync('git', ['--git-dir', repo, ...args], {
    env: { ...gitEnv, ...(index ? { GIT_INDEX_FILE: index } : {}) },
    input,
    encoding: 'utf8',
    timeout: 4000,
    stdio: ['pipe', 'pipe', 'pipe'],
  }).trimEnd();
}
execFileSync('git', ['init', '--bare', '--quiet', repo]);
const baseBlob = git(['hash-object', '-w', '--stdin'], 'initial\n');
const baseTree = git(['mktree'], '100644 blob ' + baseBlob + '\tmessage.txt\n');
const baseCommit = git(['commit-tree', baseTree, '-m', 'Pilot baseline']);
git(['update-ref', 'refs/heads/main', baseCommit]);
function draft(p: Data, content: string, key: string) {
  check(p.base_commit === baseCommit, 409, 'BASELINE_MISMATCH');
  const tmp = mkdtempSync(join(root, 'index-')),
    idx = join(tmp, 'index');
  try {
    git(['read-tree', baseCommit], undefined, idx);
    git(['apply', '--cached', '--whitespace=error', '-'], content, idx);
    check(
      git(['diff', '--cached', '--name-only', baseCommit], undefined, idx) ===
        'message.txt',
      400,
      'PATH_OUTSIDE_FIXTURE',
    );
    const tree = git(['write-tree'], undefined, idx);
    check(
      git(['ls-tree', tree, 'message.txt']).startsWith('100644 blob '),
      400,
      'REGULAR_FILE_REQUIRED',
    );
    const commit = git([
      'commit-tree',
      tree,
      '-p',
      baseCommit,
      '-m',
      'Draft ' + key,
    ]);
    git(['update-ref', 'refs/heads/draft/' + key, commit]);
    return commit;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
function evaluate(commit: string, p: Data, repoId: string, key: string) {
  const content = git(['show', commit + ':message.txt']);
  const fixed: Record<string, boolean> = {
    'message.present': !!content.trim(),
    'message.single-line': content.split('\n').length === 1,
    'message.changed': content !== 'initial',
  };
  const checks = (p.checks as string[]).map((name) => ({
    name,
    passed: fixed[name] === true,
  }));
  return {
    run_id: 'CI-' + key,
    release_artifact_sha256: hash(
      git(['show', commit + ':message.txt']) + '\n',
    ),
    repository: repoId,
    commit,
    config: 'protected/pilot@1',
    artifact_sha256: hash(JSON.stringify(checks)),
    checks,
    status: checks.every((c) => c.passed) ? 'PASSED' : 'FAILED',
  };
}
function read(table: 'oa' | 'ci' | 'effects', id: string): Data | null {
  const fields = {
    oa: ['instance', 'value'],
    ci: ['draft', 'value'],
    effects: ['key', 'result'],
  }[table];
  const row = db
    .prepare(
      'SELECT ' +
        fields[1] +
        ' AS value FROM ' +
        table +
        ' WHERE ' +
        fields[0] +
        '=?',
    )
    .get(id);
  return row ? JSON.parse(String(row.value)) : null;
}
async function effect(b: Data) {
  const key = str(b.key, 'KEY'),
    kind = str(b.kind, 'KIND'),
    target = str(b.target, 'TARGET'),
    p = b.payload;
  check(
    [
      'oa.request',
      'project.create',
      'project.amend',
      'git.draft',
      'finance.handoff',
      'project.attach',
    ].includes(kind),
    400,
    'KIND_UNKNOWN',
  );
  check(
    b.digest === digest('action', { kind, target, payload: p }),
    400,
    'DIGEST_INVALID',
  );
  let prior = read('effects', key);
  if (prior) {
    check(prior.digest === b.digest, 409, 'KEY_CONFLICT');
    return prior;
  }
  const result: Data = {
    key,
    kind,
    target,
    digest: b.digest,
    external_id: kind + '-' + key,
  };
  let oa: Data | undefined, ci: Data | undefined;
  if (kind === 'oa.request')
    oa = {
      instance: result.external_id,
      digest: p.digest,
      status: 'PENDING',
      version: 0,
    };
  if (kind === 'project.amend') {
    result.object_id = p.prior_receipt.object_id ?? p.prior_receipt.external_id;
  }
  if (kind === 'git.draft') {
    const r = await fetch(
      apiBase +
        '/v1/cases/' +
        encodeURIComponent(b.case_id) +
        '/artifacts/' +
        encodeURIComponent(p.artifact.id),
      {
        headers: { authorization: 'Bearer ' + env('ARTIFACT_TOKEN') },
        signal: AbortSignal.timeout(2500),
      },
    );
    check(r.ok, 502, 'ARTIFACT_UNAVAILABLE');
    const content = Buffer.from(await r.arrayBuffer());
    check(hash(content) === p.artifact.sha256, 409, 'ARTIFACT_MISMATCH');
    if (target !== 'pilot/repository')
      throw new Fault(400, 'UNKNOWN_REPOSITORY');
    try {
      result.commit = draft(p, content.toString(), key);
      result.base_commit = p.base_commit;
      result.artifact_sha256 = p.artifact.sha256;
      ci = evaluate(result.commit, p, target, key);
    } catch {
      result.outcome = 'FAILED_NO_EFFECT';
      result.reason = 'PATCH_OR_BASELINE_REJECTED';
    }
  }
  db.exec('BEGIN IMMEDIATE');
  try {
    prior = read('effects', key);
    if (!prior) {
      db.prepare('INSERT INTO effects VALUES(?,?,?)').run(
        key,
        b.digest,
        JSON.stringify(result),
      );
      if (oa)
        db.prepare('INSERT INTO oa VALUES(?,?)').run(
          result.external_id,
          JSON.stringify(oa),
        );
      if (ci)
        db.prepare('INSERT INTO ci VALUES(?,?)').run(
          result.external_id,
          JSON.stringify(ci),
        );
    }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  if (prior) {
    check(prior.digest === b.digest, 409, 'KEY_CONFLICT');
    return prior;
  }
  return result;
}
async function notify(instance: string, version: number) {
  const raw = JSON.stringify({ instance, event_id: instance + '/' + version }),
    ts = String(Math.floor(Date.now() / 1000));
  const sig = createHmac('sha256', env('CALLBACK_KEY'))
    .update(ts + '.' + raw)
    .digest('hex');
  const r = await fetch(apiBase + '/v1/connectors/oa/events', {
    method: 'POST',
    headers: { 'x-timestamp': ts, 'x-signature': sig },
    body: raw,
    signal: AbortSignal.timeout(2500),
  });
  return r.ok;
}
createServer(async (req, res) => {
  try {
    const [, area, id] = new URL(req.url!, 'http://localhost').pathname.split(
        '/',
      ),
      method = req.method;
    const admin = area === 'operator';
    const token = (req.headers.authorization ?? '').replace(/^Bearer /, '');
    check(
      equal(
        token,
        env(
          admin
            ? 'SIM_ADMIN_TOKEN'
            : method === 'GET'
              ? 'PEER_READ_TOKEN'
              : 'PEER_WRITE_TOKEN',
        ),
      ),
      401,
      'UNAUTHORIZED',
    );
    let result: Data | null = null;
    if (admin && id === 'fixture' && method === 'GET')
      result = {
        repository: 'pilot/repository',
        base_commit: baseCommit,
        checks: ['message.present', 'message.changed'],
      };
    else if (admin && id === 'deployments' && method === 'POST') {
      const receipt = json(await bytes(req));
      db.prepare('INSERT INTO deployments(id,value) VALUES(?,?)').run(
        str(receipt.id, 'ID'),
        JSON.stringify(receipt),
      );
      result = receipt;
    } else if (area === 'deployments' && method === 'GET' && id) {
      const row = db
        .prepare('SELECT value FROM deployments WHERE id=?')
        .get(id);
      result = row ? JSON.parse(String(row.value)) : null;
    } else if (admin && id === 'decisions' && method === 'POST') {
      const b = json(await bytes(req));
      const d = read('oa', str(b.instance, 'INSTANCE'));
      check(d, 404, 'INSTANCE_NOT_FOUND');
      check(
        ['APPROVED', 'REJECTED', 'REVOKED'].includes(b.status),
        400,
        'INVALID_STATUS',
      );
      if (d.status !== b.status) {
        d.status = b.status;
        d.approver = str(b.approver, 'APPROVER');
        d.version++;
        db.prepare('UPDATE oa SET value=? WHERE instance=?').run(
          JSON.stringify(d),
          d.instance,
        );
      }
      result = {
        ...d,
        notified: await notify(d.instance, d.version).catch(() => false),
      };
    } else if (admin && id === 'receipt-visibility' && method === 'POST') {
      const b = json(await bytes(req));
      const caseId = str(b.case_id, 'CASE_ID'),
        kind = str(b.kind, 'KIND');
      check(typeof b.visible === 'boolean', 400, 'INVALID_VISIBILITY');
      if (b.visible)
        db.prepare(
          'DELETE FROM delayed_receipts WHERE case_id=? AND kind=?',
        ).run(caseId, kind);
      else
        db.prepare(
          'INSERT OR IGNORE INTO delayed_receipts(case_id,kind) VALUES(?,?)',
        ).run(caseId, kind);
      result = { visible: b.visible };
    } else if (admin && id === 'lose-next-response' && method === 'POST') {
      const b = json(await bytes(req));
      db.prepare('INSERT OR IGNORE INTO faults VALUES(?)').run(
        str(b.kind, 'KIND'),
      );
      result = { armed: true };
    } else if (area === 'effects' && method === 'POST' && !id) {
      const b = json(await bytes(req));
      result = await effect(b);
      const delayed = db
        .prepare(
          'UPDATE delayed_receipts SET effect_key=? WHERE case_id=? AND kind=?',
        )
        .run(b.key, b.case_id, b.kind).changes;
      if (
        delayed ||
        db.prepare('DELETE FROM faults WHERE kind=?').run(b.kind).changes
      ) {
        res.destroy();
        return;
      }
    } else if (
      method === 'GET' &&
      id &&
      ['effects', 'ci', 'oa'].includes(area)
    ) {
      const hidden =
        area === 'effects' &&
        db.prepare('SELECT 1 FROM delayed_receipts WHERE effect_key=?').get(id);
      if (!hidden) result = read(area as 'effects' | 'ci' | 'oa', id);
    }
    check(result, 404, 'NOT_FOUND');
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(result));
  } catch (e) {
    res.writeHead(e instanceof Fault ? e.status : 500, {
      'content-type': 'application/json',
    });
    res.end(
      JSON.stringify({ code: e instanceof Fault ? e.code : 'SIMULATOR_ERROR' }),
    );
  }
}).listen(Number(env('SIM_PORT')), '127.0.0.1', () =>
  console.log('本地联调系统已就绪'),
);
