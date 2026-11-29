import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readEntry, entryUrl, entryQuery } from '../shared/entry.mjs';
const id = 'f3518e42-d3af-4532-a30e-884ec48ee209';
const board = 'https://oa.example.test/ACME/enterprise';
test('入口只保留一个可识别的业务目标，排除源链接中的凭据和重定向', () => {
  assert.equal(
    entryUrl(board + '?token=secret&next=bad#secret', { case: id }),
    board + '?case=' + id,
  );
  assert.deepEqual(readEntry('?case=bad&view=intake'), { view: 'intake' });
  assert.deepEqual(readEntry('?case=' + id + '&issue=' + id), { case: id });
  assert.equal(entryQuery({ issue: id }), '?issue=' + id);
  assert.deepEqual(readEntry('?next=https://elsewhere.test'), {});
  assert.throws(() => entryUrl('https://user:pass@example.test', {}));
  assert.throws(() => entryUrl('http://oa.example.test', {}));
});
test('飞书按钮、企业微信消息和通用链接落到相同的公司入口', () => {
  const run = (channel, target) =>
    execFileSync(
      process.execPath,
      ['scripts/message-card.mjs', channel, board, target],
      { encoding: 'utf8' },
    ).trim();
  const url = run('url', id);
  assert.equal(url, board + '?case=' + id);
  assert.equal(
    JSON.parse(run('feishu', id)).card.elements[0].actions[0].url,
    url,
  );
  assert.equal(
    JSON.parse(run('wecom', id)).markdown.content,
    '[查看案件](' + url + ')',
  );
  assert.equal(run('url', 'intake'), board + '?view=intake');
  assert.equal(run('url', 'home'), board);
});
