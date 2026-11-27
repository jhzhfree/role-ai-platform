// Install in the protected control project alongside control.gitlab-ci.yml.
// The example checks inspect a blob. No code from the proposed commit runs in the control job.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const required = (name) => {
  const value = process.env[name];
  assert.ok(value, name);
  return value;
};
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const base = new URL(required('CI_SERVER_URL'));
assert.equal(base.protocol, 'https:');
const action = JSON.parse(required('ENTERPRISE_ACTION'));
const { key, payload } = action;
assert.match(key, /^[0-9a-f-]{36}$/);
assert.match(payload.base_commit, /^[a-f0-9]{40,64}$/);
const project = required('ENTERPRISE_TARGET_REPO');
assert.equal(action.target, project);
assert.match(project, /^[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)+$/);
const token = required('TARGET_TOKEN');
const branch = 'enterprise/' + key;
const repoURL = new URL(project + '.git', base.href.replace(/\/?$/, '/'));
const root = mkdtempSync(join(tmpdir(), 'enterprise-draft-'));
function git(args, input) {
  return execFileSync('git', args, {
    cwd: root,
    input,
    maxBuffer: 64 * 1024 * 1024,
    env: {
      PATH: required('PATH'),
      HOME: root,
      GIT_TERMINAL_PROMPT: '0',
      GIT_CONFIG_COUNT: '3',
      GIT_CONFIG_KEY_0: 'http.extraHeader',
      GIT_CONFIG_VALUE_0:
        'Authorization: Basic ' +
        Buffer.from('oauth2:' + token).toString('base64'),
      GIT_CONFIG_KEY_1: 'http.followRedirects',
      GIT_CONFIG_VALUE_1: 'false',
      GIT_CONFIG_KEY_2: 'core.hooksPath',
      GIT_CONFIG_VALUE_2: '/dev/null',
      GIT_AUTHOR_NAME: 'Enterprise delivery',
      GIT_COMMITTER_NAME: 'Enterprise delivery',
      GIT_AUTHOR_EMAIL: 'delivery@localhost',
      GIT_COMMITTER_EMAIL: 'delivery@localhost',
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}
async function request(url, headers, body) {
  const response = await fetch(url, {
    redirect: 'error',
    headers,
    method: body ? 'POST' : 'GET',
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) throw Error('upstream HTTP ' + response.status);
  return response;
}
try {
  git(['init', '--quiet']);
  git(['remote', 'add', 'origin', repoURL.href]);
  if (process.argv[2] === 'draft') {
    const api = new URL(required('ENTERPRISE_ARTIFACT_URL'));
    assert.equal(api.protocol, 'https:');
    const artifact = new URL(
      '/v1/cases/' +
        encodeURIComponent(action.case_id) +
        '/artifacts/' +
        encodeURIComponent(payload.artifact.id),
      api,
    );
    const patch = Buffer.from(
      await (
        await request(artifact, {
          authorization: 'Bearer ' + required('ARTIFACT_TOKEN'),
        })
      ).arrayBuffer(),
    );
    assert.equal(sha(patch), payload.artifact.sha256);
    git(['fetch', '--no-tags', 'origin', payload.base_commit]);
    git(['read-tree', payload.base_commit]);
    git(['apply', '--cached', '--whitespace=error', '-'], patch);
    const tree = git(['write-tree']).toString().trim();
    const commit = git([
      'commit-tree',
      tree,
      '-p',
      payload.base_commit,
      '-m',
      'Enterprise draft ' + key,
    ])
      .toString()
      .trim();
    git(['push', 'origin', commit + ':refs/heads/' + branch]);
    const target = required('TARGET_BRANCH');
    const endpoint = new URL(
      '/api/v4/projects/' + encodeURIComponent(project) + '/merge_requests',
      base,
    );
    const mr = await (
      await request(
        endpoint,
        { 'PRIVATE-TOKEN': token, 'content-type': 'application/json' },
        {
          source_branch: branch,
          target_branch: target,
          title: 'Draft: ' + action.case_id,
          remove_source_branch: false,
        },
      )
    ).json();
    writeFileSync(
      'enterprise-draft.json',
      JSON.stringify({
        key,
        digest: action.digest,
        commit,
        mr_iid: mr.iid,
        artifact_sha256: sha(patch),
      }),
    );
  } else {
    assert.equal(process.argv[2], 'test');
    const draft = JSON.parse(readFileSync('enterprise-draft.json', 'utf8'));
    assert.equal(draft.key, key);
    assert.equal(draft.digest, action.digest);
    git(['fetch', '--no-tags', 'origin', 'refs/heads/' + branch]);
    const commit = git(['rev-parse', 'FETCH_HEAD']).toString().trim();
    assert.equal(commit, draft.commit);
    const content = git(['show', commit + ':message.txt'])
      .toString()
      .trimEnd();
    const supported = {
      'message.present': Boolean(content.trim()),
      'message.single-line': content.split('\n').length === 1,
      'message.changed': content !== 'initial',
    };
    const checks = payload.checks.map((name) => ({
      name,
      passed: Object.hasOwn(supported, name) && supported[name] === true,
    }));
    const archive = git(['archive', '--format=tar', commit]);
    writeFileSync('release.tar', archive);
    writeFileSync(
      'enterprise-ci.json',
      JSON.stringify({
        repository: project,
        commit,
        release_artifact_sha256: sha(archive),
        checks,
      }),
    );
    if (checks.some((x) => !x.passed)) process.exitCode = 1;
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
