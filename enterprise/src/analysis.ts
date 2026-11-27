import type { PoolClient } from 'pg';
import {
  check,
  digest,
  event,
  project,
  tenant,
  uuid,
  type Data,
  type Row,
} from './common';
import { CHANGE } from './packs';

const roles = ['architect', 'qa_designer'] as const;
export function requestAnalysis(c: Row) {
  check(
    c.pack === CHANGE &&
      c.stage === 'ANALYZING' &&
      c.data.active &&
      !c.data.analysis,
    409,
    'ANALYSIS_NOT_AVAILABLE',
  );
  c.data.analysis = { requested: true, drafts: {} };
}
function integerEnv(k: string, fallback: number) {
  const n = Number(process.env[k] ?? fallback);
  check(
    Number.isSafeInteger(n) && n >= 0 && n <= 1000000000,
    503,
    'MODEL_POLICY_INVALID',
  );
  return n;
}
function config() {
  const live = !!process.env.MODEL_BASE_URL;
  if (live) {
    const u = new URL(process.env.MODEL_BASE_URL!);
    check(
      (u.protocol === 'https:' ||
        (u.protocol === 'http:' &&
          ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname))) &&
        !u.username &&
        !u.password &&
        !u.search &&
        !u.hash,
      503,
      'MODEL_ENDPOINT_INVALID',
    );
    check(
      process.env.MODEL_PROJECT === project &&
        process.env.MODEL_ID &&
        process.env.MODEL_PRICE_VERSION,
      403,
      'MODEL_PROJECT_POLICY_REQUIRED',
    );
    check(
      process.env.MODEL_INPUT_PRICE_MINOR_PER_MILLION &&
        process.env.MODEL_OUTPUT_PRICE_MINOR_PER_MILLION,
      503,
      'MODEL_PRICE_REQUIRED',
    );
  }
  return {
    live,
    model: live ? process.env.MODEL_ID! : 'local-rules@1',
    price_version: live ? process.env.MODEL_PRICE_VERSION! : 'no-charge@1',
    input_price: integerEnv('MODEL_INPUT_PRICE_MINOR_PER_MILLION', 0),
    output_price: integerEnv('MODEL_OUTPUT_PRICE_MINOR_PER_MILLION', 0),
    token_limit: 512,
    tenant_limit: integerEnv('MODEL_TENANT_LIMIT_MINOR', 10000),
    case_limit: integerEnv('MODEL_CASE_LIMIT_MINOR', 1000),
    role_limit: integerEnv('MODEL_ROLE_LIMIT_MINOR', 3000),
  };
}
type Policy = ReturnType<typeof config>;
export type AnalysisJob = {
  id: string;
  role: string;
  revision: number;
  plan: Data;
  policy: Policy;
  source: string;
  estimate: string;
};
const price = (input: number, output: number, p: Policy) =>
  (BigInt(input) * BigInt(p.input_price) +
    BigInt(output) * BigInt(p.output_price) +
    999999n) /
  1000000n;
function messages(plan: Data, role: string, source: string) {
  return [
    {
      role: 'system',
      content:
        '你是' +
        (role === 'architect' ? '影响分析岗' : '验收设计岗') +
        '。限用输入中已确认的信息。输出 JSON 对象，字段 claim、evidence_refs、assumptions、open_questions。引用必须为给定 source_ref。不得修改报价、审批或执行操作。',
    },
    {
      role: 'user',
      content: JSON.stringify({
        source_ref: source,
        goal: plan.goal,
        scope: plan.scope,
        checks: plan.checks,
        repository: plan.repository,
        baseline: plan.base_commit,
      }),
    },
  ];
}
export async function reserveAnalysis(
  db: PoolClient,
  c: Row,
): Promise<AnalysisJob | null> {
  const a = c.data.analysis;
  if (!a?.requested || a.blocked || c.stage !== 'ANALYZING') return null;
  const role = roles.find((r) => !a.drafts[r]);
  if (!role) return null;
  const prior = (
    await db.query(
      'SELECT id,status,created_at FROM usage_runs WHERE case_id=$1 AND revision=$2 AND role=$3',
      [c.id, c.revision, role],
    )
  ).rows[0];
  if (prior) {
    if (
      prior.status === 'RESERVED' &&
      Date.now() - new Date(prior.created_at).getTime() > 30000
    ) {
      await db.query("UPDATE usage_runs SET status='UNKNOWN' WHERE id=$1", [
        prior.id,
      ]);
      a.blocked = '模型调用结果待核';
      await event(db, c, 'ModelUsageUnknown', 'role-worker', { run: prior.id });
    }
    return null;
  }
  const p = config(),
    source = 'plan:' + digest('plan', c.data.plan);
  const maxInput =
    Buffer.byteLength(JSON.stringify(messages(c.data.plan, role, source))) +
    256;
  const estimate = p.live ? price(maxInput, p.token_limit, p) : 0n;
  // Same tenant lock is always acquired first among the budget scopes. Calls run outside this transaction.
  await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
    'budget/' + tenant,
  ]);
  const balance = await db.query(
    `SELECT coalesce(bool_or(overage),false) AS overage,coalesce(sum(n),0) AS org,coalesce(sum(n) FILTER(WHERE case_id=$1),0) AS cas,
    coalesce(sum(n) FILTER(WHERE role=$2),0) AS role FROM
    (SELECT case_id,role,(status='SETTLED' AND actual_minor>estimate_minor) AS overage,CASE WHEN status='SETTLED' THEN actual_minor ELSE estimate_minor END AS n
    FROM usage_runs WHERE created_at>=date_trunc('month',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' OR status<>'SETTLED') AS ledger`,
    [c.id, role],
  );
  const bal = balance.rows[0];
  if (
    bal.overage ||
    BigInt(bal.org) + estimate > p.tenant_limit ||
    BigInt(bal.cas) + estimate > p.case_limit ||
    BigInt(bal.role) + estimate > p.role_limit
  ) {
    a.blocked = '模型预算不足，需人工复核';
    await event(db, c, 'BudgetDeclined', 'role-worker', {
      role,
      estimate_minor: String(estimate),
    });
    return null;
  }
  const id = uuid();
  await db.query(
    `INSERT INTO usage_runs(tenant_id,case_id,revision,role,id,status,model,policy,estimate_minor)
    VALUES($1,$2,$3,$4,$5,'RESERVED',$6,$7,$8)`,
    [tenant, c.id, c.revision, role, id, p.model, p, String(estimate)],
  );
  await event(db, c, 'RoleAnalysisReserved', 'role-worker', {
    run: id,
    role,
    model: p.model,
  });
  return {
    id,
    role,
    revision: c.revision,
    plan: c.data.plan,
    policy: p,
    source,
    estimate: String(estimate),
  };
}
function validDraft(d: Data, source: string) {
  return (
    d &&
    typeof d.claim === 'string' &&
    d.claim.trim() &&
    d.claim.length <= 4000 &&
    Array.isArray(d.evidence_refs) &&
    d.evidence_refs.length === 1 &&
    d.evidence_refs[0] === source &&
    ['assumptions', 'open_questions'].every(
      (k) =>
        Array.isArray(d[k]) &&
        d[k].length <= 20 &&
        d[k].every((s: unknown) => typeof s === 'string' && s.length <= 500),
    )
  );
}
export async function analyze(j: AnalysisJob) {
  if (!j.policy.live) {
    const p = j.plan;
    const draft = {
      claim:
        j.role === 'architect'
          ? '核对 ' +
            p.repository +
            ' 在基线 ' +
            p.base_commit +
            ' 上的变更范围：' +
            p.scope
          : '按冻结检查项逐项验证：' + p.checks.join('、'),
      evidence_refs: [j.source],
      assumptions: [],
      open_questions: [
        j.role === 'architect'
          ? '范围是否涵盖关联模块与依赖？'
          : '这些检查项是否覆盖项目负责人的验收要求？',
      ],
    };
    return { provider: j.id, actual: '0', draft };
  }
  const r = await fetch(
    process.env.MODEL_BASE_URL!.replace(/\/$/, '') + '/chat/completions',
    {
      method: 'POST',
      redirect: 'error',
      headers: {
        'content-type': 'application/json',
        ...(process.env.MODEL_API_KEY
          ? { authorization: 'Bearer ' + process.env.MODEL_API_KEY }
          : {}),
      },
      body: JSON.stringify({
        model: j.policy.model,
        messages: messages(j.plan, j.role, j.source),
        max_tokens: j.policy.token_limit,
        response_format: { type: 'json_object' },
      }),
      signal: AbortSignal.timeout(10000),
    },
  );
  if (!r.ok) throw Error('MODEL_RESULT_UNKNOWN');
  const result = (await r.json()) as Data,
    usage = result.usage;
  check(
    typeof result.id === 'string' &&
      result.id.length > 0 &&
      usage &&
      [usage.prompt_tokens, usage.completion_tokens].every(
        (n) => Number.isSafeInteger(n) && n >= 0,
      ),
    502,
    'USAGE_UNCONFIRMED',
  );
  let draft = null;
  try {
    const d = JSON.parse(result.choices[0].message.content);
    if (validDraft(d, j.source)) draft = d;
  } catch {
    /* Actual usage is settled even if the draft is invalid. */
  }
  return {
    provider: result.id,
    actual: String(
      price(usage.prompt_tokens, usage.completion_tokens, j.policy),
    ),
    draft,
  };
}
export async function finishAnalysis(
  db: PoolClient,
  c: Row,
  j: AnalysisJob,
  r: Awaited<ReturnType<typeof analyze>> | null,
) {
  const current =
    c.revision === j.revision && c.data.active && c.stage === 'ANALYZING';
  if (!r) {
    await db.query("UPDATE usage_runs SET status='UNKNOWN' WHERE id=$1", [
      j.id,
    ]);
    if (current) c.data.analysis.blocked = '模型计量待核，保留预留金额';
    await event(db, c, 'ModelUsageUnknown', 'role-worker', { run: j.id });
    return;
  }
  await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
    'budget/' + tenant,
  ]);
  await db.query(
    "UPDATE usage_runs SET status='SETTLED',actual_minor=$2,provider_id=$3 WHERE id=$1",
    [j.id, r.actual, r.provider],
  );
  if (current) {
    if (!r.draft || BigInt(r.actual) > BigInt(j.estimate))
      c.data.analysis.blocked = '岗位输出或用量差异需人工复核';
    else
      c.data.analysis.drafts[j.role] = {
        ...r.draft,
        run_id: j.id,
        model: j.policy.model,
      };
  }
  await event(db, c, 'RoleAnalysisSettled', 'role-worker', {
    run: j.id,
    role: j.role,
    actual_minor: r.actual,
    valid: !!r.draft,
  });
}
