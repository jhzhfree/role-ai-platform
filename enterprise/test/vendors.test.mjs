import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import {
  vendorEffect,
  ciStatus,
  deploymentStatus,
  oaStatus,
} from '../dist/vendors.js';
import { digest } from '../dist/common.js';

test('通用 OA、Jira v2/v3 和 GitLab v4 请求、权威回查及不一致拒绝', async (t) => {
  const sha = 'a'.repeat(40),
    base = 'b'.repeat(40),
    pinned = 'c'.repeat(40),
    key = randomUUID();
  const request = (kind, target, payload) => ({
    case_id: randomUUID(),
    key,
    kind,
    target,
    payload,
    digest: digest('action', { kind, target, payload }),
  });
  let label,
    oa,
    git,
    gitPosts = 0,
    wrong = false;
  const server = createServer(async (req, res) => {
    try {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const body = raw ? JSON.parse(raw) : undefined,
        path = decodeURIComponent(req.url.split('?')[0]);
      let result;
      if (path.includes('/api/v4/')) {
        assert.equal(req.headers['private-token'], 'gl-test');
        if (path.endsWith('/repository/tags/control'))
          result = { protected: true, commit: { id: pinned } };
        else if (path.endsWith('/pipeline')) {
          gitPosts++;
          git = JSON.parse(body.variables[0].value);
          result = { id: 88 };
        } else if (path.endsWith('/pipelines')) result = [{ id: 88 }];
        else if (path.endsWith('/variables'))
          result = [{ key: 'ENTERPRISE_ACTION', value: JSON.stringify(git) }];
        else if (path.endsWith('/pipelines/88'))
          result = { ref: 'control', sha: pinned, source: 'api' };
        else if (path.endsWith('/jobs'))
          result = [
            { id: 1, name: 'draft', status: 'success' },
            { id: 2, name: 'check', status: 'success' },
          ];
        else if (path.endsWith('/enterprise-draft.json'))
          result = {
            key,
            digest: git.digest,
            mr_iid: 17,
            artifact_sha256: git.payload.artifact.sha256,
            commit: sha,
          };
        else if (path.endsWith('/merge_requests/17'))
          result = {
            source_project_id: 1,
            target_project_id: 1,
            source_branch: 'enterprise/' + key,
            diff_refs: { head_sha: wrong ? base : sha, base_sha: base },
          };
        else if (path.endsWith('/enterprise-ci.json'))
          result = {
            repository: 'example/repo',
            commit: sha,
            checks: [{ name: 'build', passed: true }],
          };
        else if (path.endsWith('/deployments/32'))
          result = {
            id: 32,
            sha,
            status: 'success',
            environment: { name: 'prod' },
            deployable: { id: 3, name: 'release' },
          };
        else if (path.endsWith('/enterprise-release.json'))
          result = {
            commit: sha,
            case_id: git.case_id,
            project: 'test',
            previous_commit: base,
            operation: 'deploy',
          };
      } else if (path.includes('/rest/api/')) {
        assert.equal(req.headers.authorization, 'Bearer jira-test');
        if (req.method === 'POST') {
          label = body.fields.labels[0];
          result = { key: 'OPS-12' };
        } else if (path.includes('/search')) {
          assert.ok(req.url.includes(label));
          result = { issues: [{ key: 'OPS-12' }] };
        } else if (req.method === 'PUT') {
          label = body.update.labels[0].add;
          res.writeHead(204).end();
          return;
        } else result = { fields: { labels: [label] } };
      } else {
        assert.equal(req.headers.authorization, 'Bearer oa-test');
        if (req.method === 'POST') {
          assert.equal(req.headers['idempotency-key'], key);
          oa = { key, digest: body.digest, external_id: 'OA-9' };
        }
        result =
          path === '/approvals/OA-9'
            ? { instance: 'OA-9', status: 'REVOKED' }
            : oa;
      }
      assert.ok(result, 'unexpected path ' + path);
      res.end(JSON.stringify(result));
    } catch (e) {
      res.writeHead(500).end(String(e));
    }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const url = 'http://127.0.0.1:' + server.address().port;
  Object.assign(process.env, {
    OA_URL: url,
    JIRA_URL: url,
    GITLAB_URL: url,
    OA_TOKEN: 'oa-test',
    JIRA_TOKEN: 'jira-test',
    GITLAB_TOKEN: 'gl-test',
    JIRA_ISSUE_TYPE: 'Task',
    JIRA_PROJECT_KEY: 'OPS',
    GITLAB_REPOSITORY: 'example/repo',
    GITLAB_CONTROL_PROJECT: 'control',
    GITLAB_CONTROL_TAG: 'control',
    GITLAB_CONTROL_SHA: pinned,
    GITLAB_DRAFT_JOB: 'draft',
    GITLAB_TEST_JOB: 'check',
    GITLAB_RELEASE_JOB: 'release',
    GITLAB_PRODUCTION_ENV: 'prod',
  });
  for (const kind of ['oa.request', 'finance.handoff']) {
    const b = request(kind, 'project', {});
    assert.deepEqual(await vendorEffect(b, true), await vendorEffect(b, false));
  }
  assert.equal((await oaStatus('OA-9')).status, 'REVOKED');
  for (const v of ['2', '3']) {
    process.env.JIRA_API_VERSION = v;
    for (const kind of ['project.create', 'project.amend', 'project.attach']) {
      const b = request(
        kind,
        kind === 'project.create' ? 'project' : 'OPS-12',
        { plan: { goal: '需求' } },
      );
      assert.deepEqual(
        await vendorEffect(b, true),
        await vendorEffect(b, false),
      );
    }
  }
  const b = request('git.draft', 'example/repo', {
    artifact: { sha256: 'd'.repeat(64) },
    base_commit: base,
  });
  assert.deepEqual(await vendorEffect(b, true), await vendorEffect(b, false));
  assert.equal(gitPosts, 1);
  assert.equal((await ciStatus('88')).commit, sha);
  assert.equal((await deploymentStatus('32')).commit, sha);
  wrong = true;
  await assert.rejects(vendorEffect(b, false, '88'), /MR_MISMATCH/);
});
