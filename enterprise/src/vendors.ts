// Machine credentials are chosen by this process. Requests can only reach configured origins.
import { check, env, str, hash, type Data } from './common';

const enc = encodeURIComponent;
type Vendor = 'OA' | 'JIRA' | 'GITLAB';

async function request(
  vendor: Vendor,
  path: string,
  method = 'GET',
  body?: unknown,
  key?: string,
) {
  const base = new URL(env(vendor + '_URL'));
  check(
    !base.search &&
      !base.hash &&
      !base.username &&
      !base.password &&
      (base.protocol === 'https:' ||
        (base.protocol === 'http:' &&
          ['localhost', '127.0.0.1'].includes(base.hostname))),
    503,
    'INVALID_VENDOR_URL',
  );
  const token = env(vendor + '_TOKEN');
  const auth =
    vendor === 'JIRA' && process.env.JIRA_EMAIL
      ? 'Basic ' +
        Buffer.from(process.env.JIRA_EMAIL + ':' + token).toString('base64')
      : 'Bearer ' + token;
  const response = await fetch(base.href.replace(/\/$/, '') + path, {
    method,
    redirect: 'error',
    signal: AbortSignal.timeout(3500),
    headers: {
      ...(vendor === 'GITLAB'
        ? { 'PRIVATE-TOKEN': token }
        : { authorization: auth }),
      'content-type': 'application/json',
      ...(key ? { 'Idempotency-Key': key } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (response.status === 404) return null;
  check(response.ok, 502, vendor + '_UNAVAILABLE');
  const text = await response.text();
  return text ? JSON.parse(text) : {};
}

export async function oaStatus(id: string) {
  return request('OA', '/approvals/' + enc(id));
}

async function oaEffect(b: Data, send: boolean) {
  const path = b.kind === 'oa.request' ? '/approvals' : '/finance-drafts';
  const r = send
    ? await request('OA', path, 'POST', b, b.key)
    : await request('OA', path + '/by-key/' + enc(b.key));
  if (!r) return null;
  check(r.key === b.key && r.digest === b.digest, 409, 'OA_RECEIPT_MISMATCH');
  return { external_id: str(r.external_id, 'OA_INSTANCE', 160) };
}

function jiraConfig() {
  const project = env('JIRA_PROJECT_KEY'),
    version = env('JIRA_API_VERSION');
  check(
    /^[A-Z][A-Z0-9_]*$/.test(project) && ['2', '3'].includes(version),
    503,
    'INVALID_JIRA_CONFIG',
  );
  return { project, version, api: '/rest/api/' + version };
}
async function jiraEffect(b: Data, send: boolean) {
  const { project, version, api } = jiraConfig();
  const label = 'role-ai-' + b.key + '-' + b.digest;
  const creating = b.kind === 'project.create';
  if (!creating)
    check(
      new RegExp('^' + project + '-[1-9][0-9]*$').test(b.target),
      409,
      'JIRA_PROJECT_MISMATCH',
    );
  let issueKey = b.target;
  if (send) {
    const value = JSON.stringify({
      case_id: b.case_id,
      action: b.kind,
      ...b.payload,
    });
    const content =
      version === '2'
        ? value
        : {
            type: 'doc',
            version: 1,
            content: [
              { type: 'paragraph', content: [{ type: 'text', text: value }] },
            ],
          };
    if (creating) {
      const r = await request('JIRA', api + '/issue', 'POST', {
        fields: {
          project: { key: project },
          issuetype: { name: env('JIRA_ISSUE_TYPE') },
          summary: str(b.payload.plan.goal, 'GOAL').slice(0, 240),
          description: content,
          labels: [label],
        },
      });
      issueKey = r?.key;
    } else {
      const changes: Data = { labels: [{ add: label }] };
      if (b.kind === 'project.attach')
        changes.comment = [{ add: { body: content } }];
      else changes.description = [{ set: content }];
      const r = await request('JIRA', api + '/issue/' + enc(issueKey), 'PUT', {
        update: changes,
      });
      if (!r) return null;
    }
  } else if (creating) {
    const params = new URLSearchParams({
      jql: 'project = ' + project + ' AND labels = "' + label + '"',
      maxResults: '2',
      fields: 'labels',
    });
    const r = await request(
      'JIRA',
      api + (version === '3' ? '/search/jql?' : '/search?') + params,
    );
    if (!r?.issues?.length) return null;
    check(r.issues.length === 1, 409, 'JIRA_DUPLICATE_EFFECT');
    issueKey = r.issues[0].key;
  } else {
    const r = await request(
      'JIRA',
      api + '/issue/' + enc(issueKey) + '?fields=labels',
    );
    if (!r?.fields?.labels?.includes(label)) return null;
  }
  check(
    typeof issueKey === 'string' &&
      new RegExp('^' + project + '-[1-9][0-9]*$').test(issueKey),
    409,
    'JIRA_PROJECT_MISMATCH',
  );
  return {
    external_id: creating ? issueKey : issueKey + '/' + b.key,
    object_id: issueKey,
  };
}

const gl = (project: string, path: string, method = 'GET', body?: unknown) =>
  request('GITLAB', '/api/v4/projects/' + enc(project) + path, method, body);
const runner = (path: string, method = 'GET', body?: unknown) =>
  gl(env('GITLAB_CONTROL_PROJECT'), path, method, body);
const repo = (path: string) => gl(env('GITLAB_REPOSITORY'), path);
const positive = (n: unknown) => /^[1-9][0-9]*$/.test(String(n));

async function artifact(project: string, job: number, filename: string) {
  return gl(project, '/jobs/' + job + '/artifacts/' + filename);
}
async function trustedJob(id: string, name: string) {
  check(positive(id), 400, 'INVALID_PIPELINE_ID');
  const pipeline = await runner('/pipelines/' + id);
  if (!pipeline) return null;
  check(
    pipeline.ref === env('GITLAB_CONTROL_TAG') &&
      pipeline.sha === env('GITLAB_CONTROL_SHA') &&
      pipeline.source === 'api',
    409,
    'UNTRUSTED_PIPELINE',
  );
  const jobs = await runner('/pipelines/' + id + '/jobs?per_page=100');
  const rows = jobs.filter(
    (j: Data) => j.name === name && ['success', 'failed'].includes(j.status),
  );
  check(rows.length <= 1, 409, 'AMBIGUOUS_JOB');
  return rows[0] ?? null;
}
async function gitEffect(
  b: Data,
  send: boolean,
  saved: string | undefined,
  save: (id: string) => void,
) {
  check(b.target === env('GITLAB_REPOSITORY'), 409, 'REPOSITORY_MISMATCH');
  const ref = env('GITLAB_CONTROL_TAG');
  let id = saved;
  if (!id && send) {
    const tag = await runner('/repository/tags/' + enc(ref));
    check(
      tag?.protected === true && tag.commit?.id === env('GITLAB_CONTROL_SHA'),
      409,
      'UNTRUSTED_CONTROL_TAG',
    );
    const pipe = await runner('/pipeline', 'POST', {
      ref,
      variables: [{ key: 'ENTERPRISE_ACTION', value: JSON.stringify(b) }],
    });
    check(positive(pipe?.id), 502, 'PIPELINE_ID_REQUIRED');
    id = String(pipe.id);
    save(id);
  } else if (!id) {
    // A lost create response never authorizes a second pipeline. Inspect recent API runs.
    const recent = await runner(
      '/pipelines?source=api&ref=' + enc(ref) + '&per_page=100',
    );
    for (const pipe of recent ?? []) {
      const vars = await runner('/pipelines/' + pipe.id + '/variables');
      const raw = vars?.find((v: Data) => v.key === 'ENTERPRISE_ACTION')?.value;
      if (!raw) continue;
      const input = JSON.parse(raw);
      if (input.key === b.key && input.digest === b.digest) {
        id = String(pipe.id);
        save(id);
        break;
      }
    }
  }
  if (!id) return null;
  const job = await trustedJob(id, env('GITLAB_DRAFT_JOB'));
  if (!job || job.status !== 'success') return null;
  const draft = await artifact(
    env('GITLAB_CONTROL_PROJECT'),
    job.id,
    'enterprise-draft.json',
  );
  check(
    draft?.key === b.key &&
      draft.digest === b.digest &&
      positive(draft.mr_iid) &&
      draft.artifact_sha256 === b.payload.artifact.sha256,
    409,
    'DRAFT_RECEIPT_MISMATCH',
  );
  const mr = await repo('/merge_requests/' + draft.mr_iid);
  check(
    mr?.diff_refs?.head_sha === draft.commit &&
      mr.diff_refs.base_sha === b.payload.base_commit &&
      mr.source_project_id === mr.target_project_id &&
      mr.source_branch === 'enterprise/' + b.key,
    409,
    'MR_MISMATCH',
  );
  return {
    external_id: id,
    merge_request_iid: draft.mr_iid,
    merge_request_url: mr.web_url,
    commit: draft.commit,
    base_commit: b.payload.base_commit,
    artifact_sha256: draft.artifact_sha256,
  };
}
export async function ciStatus(id: string) {
  check(
    env('GITLAB_TEST_JOB') !== env('GITLAB_DRAFT_JOB'),
    503,
    'INDEPENDENT_TEST_JOB_REQUIRED',
  );
  const job = await trustedJob(id, env('GITLAB_TEST_JOB'));
  if (!job) return null;
  const report = await artifact(
    env('GITLAB_CONTROL_PROJECT'),
    job.id,
    'enterprise-ci.json',
  );
  if (!report) return null;
  check(
    report.repository === env('GITLAB_REPOSITORY') &&
      Array.isArray(report.checks),
    409,
    'CI_REPORT_MISMATCH',
  );
  return {
    run_id: String(job.id),
    commit: report.commit,
    checks: report.checks,
    repository: report.repository,
    release_artifact_sha256: report.release_artifact_sha256,
    status: job.status === 'success' ? 'PASSED' : 'FAILED',
    config: env('GITLAB_CONTROL_SHA'),
    artifact_sha256: hash(JSON.stringify(report)),
  };
}
export async function deploymentStatus(id: string) {
  check(positive(id), 400, 'INVALID_DEPLOYMENT_ID');
  const d = await repo('/deployments/' + id);
  if (!d || d.status !== 'success') return null;
  check(
    String(d.id) === id &&
      d.environment?.name === env('GITLAB_PRODUCTION_ENV') &&
      positive(d.deployable?.id) &&
      d.deployable.name === env('GITLAB_RELEASE_JOB'),
    409,
    'DEPLOYMENT_JOB_MISMATCH',
  );
  const proof = await artifact(
    env('GITLAB_REPOSITORY'),
    d.deployable.id,
    'enterprise-release.json',
  );
  check(
    proof &&
      proof.commit === d.sha &&
      ['deploy', 'rollback'].includes(proof.operation),
    409,
    'RELEASE_PROOF_MISMATCH',
  );
  return {
    id,
    case_id: proof.case_id,
    project: proof.project,
    previous_commit: proof.previous_commit,
    commit: d.sha,
    release_artifact_sha256: proof.release_artifact_sha256,
    previous_artifact_sha256: proof.previous_artifact_sha256,
    operation: proof.operation,
    rollback_of: proof.rollback_of,
    repository: env('GITLAB_REPOSITORY'),
    status: d.status,
    environment: 'production',
    finished_at: d.finished_at ?? d.deployable.finished_at,
  };
}

export async function vendorEffect(
  b: Data,
  send: boolean,
  saved?: string,
  save: (id: string) => void = () => {},
) {
  let r;
  if (['oa.request', 'finance.handoff'].includes(b.kind))
    r = await oaEffect(b, send);
  else if (
    ['project.create', 'project.amend', 'project.attach'].includes(b.kind)
  )
    r = await jiraEffect(b, send);
  else if (b.kind === 'git.draft') r = await gitEffect(b, send, saved, save);
  else throw Error('unknown action');
  return (
    r && { ...r, key: b.key, digest: b.digest, target: b.target, kind: b.kind }
  );
}
