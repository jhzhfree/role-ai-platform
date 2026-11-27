import { check, digest, str, type Data, type Row } from './common';

export const CHANGE = 'software_change@1.0.0',
  EXPENSE = 'expense_precheck@1.0.0';
function money(v: unknown, name: string) {
  check(
    typeof v === 'string' && /^(0|[1-9]\d{0,14})$/.test(v),
    400,
    'INVALID_' + name,
  );
  return v;
}
function realDate(v: unknown) {
  const s = str(v, 'DELIVERY_DATE', 10);
  check(
    /^\d{4}-\d{2}-\d{2}$/.test(s) &&
      Number.isFinite(Date.parse(s)) &&
      new Date(s).toISOString().slice(0, 10) === s,
    400,
    'INVALID_DATE',
  );
  return s;
}
export function plan(pack: string, input: Data): Data {
  check(input && typeof input === 'object', 400, 'PLAN_REQUIRED');
  const goal = str(input.goal, 'GOAL', 1000),
    source_version = str(input.source_version, 'SOURCE_VERSION', 120);
  if (pack === CHANGE) {
    const scope = str(input.scope, 'SCOPE', 4000),
      recipient = str(input.recipient, 'RECIPIENT', 120);
    const hours = Number(input.hours),
      rate_minor = money(input.rate_minor, 'RATE');
    check(
      typeof input.hours === 'number' &&
        Number.isSafeInteger(hours) &&
        hours > 0 &&
        hours <= 10000,
      400,
      'INVALID_HOURS',
    );
    check(
      Array.isArray(input.checks) &&
        input.checks.length > 0 &&
        input.checks.length <= 30,
      400,
      'INVALID_CHECKS',
    );
    const checks = [
      ...new Set<string>(
        input.checks.map((s: unknown) => str(s, 'CHECK', 150)),
      ),
    ].sort();
    let criteria: Data[] | undefined;
    if (input.criteria !== undefined) {
      check(
        Array.isArray(input.criteria) && input.criteria.length <= 100,
        400,
        'INVALID_CRITERIA',
      );
      criteria = input.criteria.map((row: Data) => {
        check(
          row && typeof row === 'object' && checks.includes(row.check),
          400,
          'CHECK_NOT_FROZEN',
        );
        return {
          id: str(row.id, 'ITEM_ID', 80),
          owner: str(row.owner, 'ITEM_OWNER', 120),
          acceptance: str(row.acceptance, 'CRITERION', 1000),
          check: row.check,
        };
      });
      check(
        new Set(criteria.map((r: Data) => r.id)).size === criteria.length,
        400,
        'DUPLICATE_ITEM',
      );
    }
    return {
      ...(criteria?.length ? { criteria } : {}),
      goal,
      scope,
      source_version,
      recipient,
      hours,
      rate_minor,
      amount_minor: String(BigInt(hours) * BigInt(rate_minor)),
      currency: 'CNY',
      checks,
      repository: str(input.repository, 'REPOSITORY', 150),
      base_commit: commit(input.base_commit),
      delivery_date: realDate(input.delivery_date),
      quote_policy: 'hourly-cny@1',
      timezone: 'Asia/Shanghai',
    };
  }
  check(pack === EXPENSE, 400, 'UNKNOWN_WORK_PACK');
  check(
    Array.isArray(input.lines) &&
      input.lines.length > 0 &&
      input.lines.length <= 80,
    400,
    'INVALID_INVOICE_LINES',
  );
  return {
    goal,
    source_version,
    applicant: str(input.applicant, 'APPLICANT', 120),
    policy: 'expense-pilot@1',
    lines: input.lines.map((l: Data) => {
      check(l && typeof l === 'object', 400, 'INVALID_INVOICE');
      check(
        l.invoice == null ||
          (typeof l.invoice === 'string' && l.invoice.length <= 100),
        400,
        'INVALID_INVOICE_NUMBER',
      );
      const currency = str(l.currency, 'CURRENCY', 3);
      check(/^[A-Z]{3}$/.test(currency), 400, 'INVALID_CURRENCY');
      return {
        invoice: typeof l.invoice === 'string' ? l.invoice.trim() : '',
        amount_minor: money(l.amount_minor, 'AMOUNT'),
        currency,
        source_ref: str(l.source_ref, 'SOURCE_REF', 250),
      };
    }),
  };
}
export function commit(v: unknown) {
  check(
    typeof v === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(v),
    400,
    'INVALID_COMMIT',
  );
  return v;
}
export function snapshot(c: Row, expires: string) {
  const p = c.data.plan;
  return {
    schema_version: 1,
    tenant_id: c.tenant_id,
    case_id: c.id,
    plan_revision: c.revision,
    work_pack_version: c.pack,
    work_pack_manifest: c.data.pack_version ?? null,
    authority_ref: 'oa',
    approval_policy_revision: 'pilot@1',
    project: c.project,
    valid_until: expires,
    source: {
      system: c.source_system,
      id: c.source_id,
      version: p.source_version,
    },
    plan: p,
    ...(c.data.intake ? { intake: c.data.intake } : {}),
    role_drafts: c.data.analysis?.drafts ?? {},
    plan_digest: digest('plan', p),
    review: c.data.review ?? null,
    permitted_actions:
      c.pack === CHANGE
        ? ['project.create', 'project.amend', 'git.draft', 'project.attach']
        : ['finance.handoff'],
  };
}
export function candidate(c: Row) {
  const bundle = {
    case_id: c.id,
    project: c.project,
    work_pack_version: c.pack,
    work_pack_manifest: c.data.pack_version ?? null,
    plan_revision: c.revision,
    source: {
      system: c.source_system,
      id: c.source_id,
      version: c.data.plan.source_version,
    },
    plan: c.data.plan,
    role_drafts: c.data.analysis?.drafts ?? {},
    approval: c.data.approved ?? null,
    project_receipt: c.data.projectReceipt ?? null,
    artifact: c.data.artifact ?? null,
    draft: c.data.draft ?? null,
    ci: c.data.ci ?? null,
    review: c.data.review ?? null,
  };
  return { bundle, digest: digest('evidence', bundle) };
}
