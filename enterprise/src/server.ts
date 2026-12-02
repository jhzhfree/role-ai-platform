import { approvalDispatch } from './approval-dispatch';
import { reworkReport } from './rework-report';
import { intakeResponses } from './intake-responses';
import { caseDirectory } from './case-directory';
import { approvalProgress } from './approval-progress';
import { createServer, type IncomingMessage } from 'node:http';
import { createHmac } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  bytes,
  check,
  digest,
  env,
  equal,
  event,
  Fault,
  getCase,
  identify,
  json,
  pool,
  project,
  receiptView,
  rpc,
  str,
  tenant,
  tx,
  uuid,
  type Data,
} from './common';
import {
  accept,
  amend,
  create,
  decision,
  idempotent,
  lease,
  revoke,
  view,
} from './commands';
import { requestAnalysis } from './analysis';
import { advance } from './engine';
import { handleReceipt, receiptQueue } from './receipt-reviews';
import {
  submitIntake,
  intakeCommand,
  localTransferTargets,
  intakeView,
} from './intake';
import { delivery } from './delivery';
import { packs } from './catalog';

type Reply = {
  status?: number;
  body?: unknown;
  headers?: Record<string, string>;
  raw?: Buffer;
};
const uid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
function matchVersion(req: IncomingMessage, v: number) {
  check(req.headers['if-match'], 428, 'IF_MATCH_REQUIRED');
  check(req.headers['if-match'] === '"' + v + '"', 412, 'VERSION_MISMATCH');
}
async function route(req: IncomingMessage): Promise<Reply> {
  const url = new URL(req.url!, 'http://localhost');
  const path = url.pathname,
    method = req.method!;
  if (method === 'GET' && ['/', '/app.js', '/app.css'].includes(path)) {
    const file = path === '/' ? 'index.html' : path.slice(1);
    return {
      raw: await readFile(join(__dirname, '../public', file)),
      headers: {
        'content-type': (
          {
            'index.html': 'text/html; charset=utf-8',
            'app.js': 'text/javascript',
            'app.css': 'text/css',
          } as Record<string, string>
        )[file],
        'content-security-policy':
          "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
      },
    };
  }
  if (method === 'GET' && path === '/health') {
    await pool.query('SELECT 1');
    return {
      body: { status: 'ok', version: require('../package.json').version },
    };
  }
  if (method === 'POST' && path === '/v1/connectors/oa/events') {
    const raw = await bytes(req),
      ts = String(req.headers['x-timestamp'] ?? '');
    check(
      /^\d{10}$/.test(ts) && Math.abs(Date.now() / 1000 - Number(ts)) <= 300,
      401,
      'SIGNATURE_EXPIRED',
    );
    const mac = createHmac('sha256', env('CALLBACK_KEY'))
      .update(ts + '.')
      .update(raw)
      .digest('hex');
    check(
      equal(mac, String(req.headers['x-signature'] ?? '')),
      401,
      'SIGNATURE_INVALID',
    );
    const b = json(raw),
      id = str(b.event_id, 'EVENT_ID', 128),
      instance = str(b.instance, 'INSTANCE', 128),
      bound = digest('callback', b);
    await tx(tenant, async (db) => {
      const r = await db.query(
        "INSERT INTO inbox(tenant_id,connection,event_id,digest,instance) VALUES($1,'oa',$2,$3,$4) ON CONFLICT DO NOTHING",
        [tenant, id, bound, instance],
      );
      if (!r.rowCount) {
        const seen = await db.query(
          "SELECT digest FROM inbox WHERE connection='oa' AND event_id=$1",
          [id],
        );
        check(seen.rows[0].digest === bound, 409, 'EVENT_ID_CONFLICT');
      } else {
        const d = (
          await db.query('SELECT case_id FROM approvals WHERE instance=$1', [
            instance,
          ])
        ).rows[0];
        if (d) {
          const c = await getCase(db, d.case_id, project, true);
          await event(db, c, 'AuthorityNotified', 'oa', { event_id: id });
        }
      }
    });
    return { status: 202, body: { received: true } };
  }
  const a = await identify(req);
  const parts = path.split('/').filter(Boolean),
    [v, resource, id, op, sub] = parts;
  check(v === 'v1', 404, 'NOT_FOUND');
  if (method === 'GET' && path === '/v1/work-packs') return { body: packs };
  if (method === 'GET' && path === '/v1/me')
    return { body: { id: a.id, role: a.role, project: a.project, packs } };
  if (method === 'GET' && path === '/v1/approval-dispatch')
    return { body: await tx(a.tenant, db => approvalDispatch(db, a, url.searchParams), true) };
  if (method === 'GET' && path === '/v1/rework-report')
    return { body: await tx(a.tenant, db => reworkReport(db, a, url.searchParams), true) };
  if (method === 'GET' && path === '/v1/intake-responses')
    return { body: await tx(a.tenant, db => intakeResponses(db, a, url.searchParams), true) };
  if (method === 'GET' && path === '/v1/intake-owners')
    return { body: localTransferTargets(a).map((id) => ({ id, name: id })) };
  if (method === 'GET' && path === '/v1/receipt-exceptions') {
    check(a.role === 'owner', 403, 'OWNER_REQUIRED');
    return {
      body: await tx(
        a.tenant,
        (db) => receiptQueue(db, a.project, url.searchParams),
        true,
      ),
    };
  }
  if (method === 'GET' && path === '/v1/cases') {
    check(
      ['owner', 'finance', 'requester'].includes(a.role),
      403,
      'EMPLOYEE_REQUIRED',
    );
    return {
      body: await tx(a.tenant, (db) => caseDirectory(db, a, url.searchParams)),
    };
  }
  if (method === 'GET' && resource === 'cases' && uid.test(id)) {
    return tx(
      a.tenant,
      async (db): Promise<Reply> => {
        const c = await getCase(db, id, a.project);
        check(
          a.role !== 'finance' || c.pack === 'expense_precheck@1.0.0',
          404,
          'CASE_NOT_FOUND',
        );
        if (a.role === 'requester') {
          check(
            c.data.intake?.requester === a.id && !op,
            404,
            'CASE_NOT_FOUND',
          );
          return {
            body: {
              ...(await intakeView(db, c)),
              approval_progress: await approvalProgress(db, c),
            },
            headers: { etag: '"' + c.version + '"' },
          };
        }
        if (op === 'artifacts' && uid.test(sub)) {
          check(
            a.role === 'owner' || a.role === 'finance' || a.role === 'artifact',
            403,
            'READ_FORBIDDEN',
          );
          const r = await db.query(
            'SELECT body,digest FROM artifacts WHERE case_id=$1 AND id=$2',
            [id, sub],
          );
          check(r.rowCount, 404, 'ARTIFACT_NOT_FOUND');
          return {
            raw: r.rows[0].body,
            headers: {
              'content-type': 'application/octet-stream',
              etag: '"' + r.rows[0].digest + '"',
              'content-disposition': 'attachment; filename="change.patch"',
            },
          };
        }
        check(
          a.role === 'owner' || a.role === 'finance',
          403,
          'EMPLOYEE_REQUIRED',
        );
        if (op === 'delivery-evidence') {
          check(c.data.delivery?.status === 'CLOSED', 409, 'CLOSURE_NOT_READY');
          return {
            body: {
              case_id: c.id,
              candidate: c.data.acceptedBundle,
              acceptance: c.data.acceptance,
              project_receipt: c.data.finalReceipt,
              acceptance_digest: c.data.finalDigest,
              delivery: c.data.delivery,
            },
          };
        }
        if (op === 'evidence') {
          check(c.stage === 'ACCEPTED', 409, 'EVIDENCE_NOT_FINAL');
          return {
            body: {
              candidate: c.data.acceptedBundle,
              acceptance: c.data.acceptance,
              receipt: c.data.finalReceipt,
              digest: c.data.finalDigest,
            },
            headers: {
              'content-disposition': 'attachment; filename="evidence.json"',
            },
          };
        }
        check(!op, 404, 'NOT_FOUND');
        return {
          body: {
            ...(await view(db, c)),
            approval_progress: await approvalProgress(db, c),
            ...(c.data.intake ? await intakeView(db, c) : {}),
          },
          headers: { etag: '"' + c.version + '"' },
        };
      },
      true,
    );
  }
  check(method === 'POST', 404, 'NOT_FOUND');
  const b = json(await bytes(req));
  if (resource === 'internal' && id === 'advance' && uid.test(op)) {
    check(a.role === 'connector', 403, 'CONNECTOR_REQUIRED');
    return { body: await advance(op) };
  }
  if (
    resource === 'actions' &&
    uid.test(id) &&
    ['execute', 'reconciliations'].includes(op)
  ) {
    check(a.role === 'connector', 403, 'CONNECTOR_REQUIRED');
    const getAction = () =>
      tx(tenant, async (db) => {
        const r = await db.query(
          'SELECT a.id,a.case_id,a.status,a.receipt FROM actions a JOIN cases c ON (a.tenant_id,a.case_id)=(c.tenant_id,c.id) WHERE a.id=$1 AND c.project=$2',
          [id, a.project],
        );
        check(r.rowCount, 404, 'NOT_FOUND');
        return r.rows[0];
      });
    const action = await getAction();
    await advance(action.case_id, id, op === 'reconciliations');
    return { status: 202, body: await getAction() };
  }
  const key = str(req.headers['idempotency-key'] ?? '', 'IDEMPOTENCY_KEY', 160);
  const submission = path === '/v1/intakes';
  if (
    submission ||
    (resource === 'cases' &&
      uid.test(id) &&
      parts.length === 4 &&
      [
        'assessments',
        'supplements',
        'initiation',
        'feedback',
        'intake-claim',
      ].includes(op))
  ) {
    check(
      a.project === project &&
        a.role ===
          (submission || ['supplements', 'feedback'].includes(op)
            ? 'requester'
            : 'owner'),
      403,
      'ROLE_FORBIDDEN',
    );
    return tx(a.tenant, async (db) => {
      const c = submission ? null : await getCase(db, id, a.project, true);
      if (c && a.role === 'requester')
        check(c.data.intake?.requester === a.id, 404, 'CASE_NOT_FOUND');
      const bound =
        submission && b.source_issue
          ? { ...b, source_issue: { id: b.source_issue.id } }
          : b;
      const val = await idempotent(db, a, path, key, bound, async () => {
        if (!c) return submitIntake(db, a, b);
        matchVersion(req, c.version);
        return intakeCommand(db, c, a, op, b);
      });
      return {
        status: 202,
        body: val,
        headers: { etag: '"' + val.version + '"' },
      };
    });
  }
  if (resource === 'leases') {
    check(a.role === 'node', 403, 'DEVICE_REQUIRED');
    return tx(tenant, async (db) => {
      const result = await idempotent(db, a, path, key, b, async () => {
        const claim = id === 'claim' && !op;
        check(
          claim || (uid.test(id) && ['heartbeat', 'complete'].includes(op)),
          404,
          'NOT_FOUND',
        );
        let c;
        if (claim) {
          const r = await db.query(
            `SELECT * FROM cases WHERE project=$1 AND stage='IMPLEMENTING' AND data->>'active'='true' AND NOT data?'hold'
            AND ($2::text IS NULL OR id::text=$2) AND data->'task' IS NOT NULL AND COALESCE(data->'task'->>'completed','false')='false'
            AND (data->'approved'->>'valid_until')::timestamptz>clock_timestamp()
            AND coalesce((data->'task'->>'until')::numeric,0)<=extract(epoch FROM clock_timestamp())*1000
            ORDER BY updated_at FOR NO KEY UPDATE SKIP LOCKED LIMIT 1`,
            [a.project, b.case_id ?? null],
          );
          if (!r.rowCount) return { empty: true };
          c = r.rows[0];
        } else {
          const r = await db.query(
            "SELECT * FROM cases WHERE project=$1 AND data->'task'->>'id'=$2 FOR NO KEY UPDATE",
            [a.project, id],
          );
          check(r.rowCount, 409, 'LEASE_STALE');
          c = r.rows[0];
        }
        return lease(db, c, a, claim ? 'claim' : op, b);
      });
      return result.empty ? { status: 204 } : { body: result };
    });
  }
  check(
    (a.role === 'owner' || (a.role === 'finance' && op === 'acceptances')) &&
      a.project === project,
    403,
    'OWNER_REQUIRED',
  );
  check(resource === 'cases' && (!id || uid.test(id)), 404, 'NOT_FOUND');
  const deploymentId =
    op === 'delivery' && ['deploy', 'rollback'].includes(b.operation)
      ? str(b.receipt_id, 'DEPLOYMENT_ID', 100)
      : null;
  if (deploymentId)
    check(/^[a-zA-Z0-9_-]+$/.test(deploymentId), 400, 'INVALID_DEPLOYMENT_ID');
  return tx(tenant, async (db) => {
    const val = await idempotent(
      db,
      a,
      path,
      key,
      b,
      async () => {
        if (!id) return create(db, a, b);
        const c = await getCase(db, id, a.project, true);
        check(
          a.role !== 'finance' || c.pack === 'expense_precheck@1.0.0',
          404,
          'CASE_NOT_FOUND',
        );
        matchVersion(req, c.version);
        let fields: Data = {};
        check(
          !c.stage.startsWith('INTAKE_') || op === 'cancellations',
          409,
          'INTAKE_NOT_READY',
        );
        switch (op) {
          case 'delivery':
            await delivery(
              db,
              c,
              a.id,
              b,
              deploymentId ? await rpc('/deployments/' + deploymentId) : null,
            );
            break;
          case 'start':
            check(
              c.stage === 'RECEIVED' && c.data.active,
              409,
              'ALREADY_STARTED',
            );
            c.stage = 'ANALYZING';
            await event(db, c, 'GoalConfirmed', a.id);
            break;
          case 'analyses':
            requestAnalysis(c);
            await event(db, c, 'RoleAnalysisRequested', a.id);
            break;
          case 'plans':
            await amend(db, c, a.id, b);
            break;
          case 'decisions':
            fields = await decision(db, c, a.id, b);
            break;
          case 'acceptances':
            await accept(db, c, a, b);
            break;
          case 'cancellations': {
            check(
              !['ACCEPTED', 'CANCELED'].includes(c.stage),
              409,
              'CASE_CLOSED',
            );
            delete c.data.intake_owner;
            c.data.cancelRequested = true;
            c.data.active = false;
            c.data.hold = str(b.reason, 'REASON');
            await db.query(
              "UPDATE actions SET status='REVOKED' WHERE case_id=$1 AND status='PREPARED'",
              [c.id],
            );
            const ongoing = await db.query(
              "SELECT 1 FROM actions WHERE case_id=$1 AND status IN ('DISPATCHING','UNKNOWN')",
              [c.id],
            );
            if (!ongoing.rowCount) c.stage = 'CANCELED';
            await event(db, c, 'CancellationRequested', a.id, {
              reason: c.data.hold,
            });
            break;
          }
          case 'receipt-reviews':
            await handleReceipt(db, c, a, b);
            break;
          case 'revocations':
            await revoke(db, c, a.id, b);
            break;
          default:
            throw new Fault(404, 'NOT_FOUND');
        }
        return { ...receiptView(c), ...fields };
      },
      id,
    );
    return {
      status: 202,
      body: val,
      headers: { etag: '"' + val.version + '"' },
    };
  });
}
const server = createServer(async (req, res) => {
  const requestId = uuid();
  res.setHeader('x-request-id', requestId);
  res.setHeader('cache-control', 'no-store');
  res.setHeader('x-content-type-options', 'nosniff');
  try {
    const r = await route(req);
    res.writeHead(r.status ?? 200, {
      'content-type': 'application/json; charset=utf-8',
      ...r.headers,
    });
    res.end(
      r.raw ?? (r.body === undefined ? undefined : JSON.stringify(r.body)),
    );
  } catch (e) {
    if (!(e instanceof Fault))
      console.error(requestId, e instanceof Error ? e.message : 'internal');
    const status = e instanceof Fault ? e.status : 500;
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        code: e instanceof Fault ? e.code : 'INTERNAL_ERROR',
        message: e instanceof Fault ? e.message : '服务暂不可用',
        request_id: requestId,
        retryable: status >= 500,
      }),
    );
  }
});
server.listen(Number(env('PORT')), '127.0.0.1', () =>
  console.log('控制 API 已就绪'),
);
process.on('SIGTERM', () => server.close(() => void pool.end()));
