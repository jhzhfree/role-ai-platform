import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Client, Connection } from '@temporalio/client';
import { Worker } from '@temporalio/worker';
import { ok, change } from '../scripts/pilot.mjs';
test('已办流程历史可用当前 Workflow 回放', async () => {
  const result = await ok('/v1/cases', {
    body: {
      project: process.env.PROJECT_ID,
      work_pack_version: 'expense_precheck@1.0.0',
      source_system: 'replay',
      source_id: randomUUID(),
      plan: {
        goal: '回放样例',
        applicant: '经办人',
        source_version: '1',
        lines: [
          {
            currency: 'CNY',
            amount_minor: '1',
            invoice: 'replay',
            source_ref: 'page 1',
          },
        ],
      },
    },
  });
  const id = result.case_id;
  await change(id, 'cancellations', { reason: '回放取消后的历史' });
  const con = await Connection.connect({
    address: '127.0.0.1:' + process.env.TEMPORAL_PORT,
  });
  try {
    const client = new Client({ connection: con });
    const handle = client.workflow.getHandle(
      'case/' + process.env.TENANT_ID + '/' + id,
    );
    let history;
    for (let i = 0; i < 100; i++) {
      try {
        const info = await handle.describe();
        if (info.status.name === 'COMPLETED') {
          history = await handle.fetchHistory();
          break;
        }
      } catch (e) {
        if (e.name !== 'WorkflowNotFoundError') throw e;
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.ok(history?.events?.length);
    await Worker.runReplayHistory(
      {
        workflowsPath: new URL('../dist/workflows.js', import.meta.url)
          .pathname,
      },
      history,
    );
  } finally {
    await con.close();
  }
});

test('人工评估进入长等待，取消信号即时唤醒并结束工作流', async () => {
  const { case_id: id } = await ok('/v1/intakes', {
    token: process.env.REQUESTER_TOKEN,
    body: {
      problem: '验证人工等待',
      impact: '测试',
      expected: '办理时及时唤醒',
    },
  });
  const connection = await Connection.connect({
    address: '127.0.0.1:' + process.env.TEMPORAL_PORT,
  });
  const handle = new Client({ connection }).workflow.getHandle(
    'case/' + process.env.TENANT_ID + '/' + id,
  );
  try {
    let idle = false;
    for (let i = 0; i < 100 && !idle; i++) {
      try {
        await handle.describe();
        const history = await handle.fetchHistory();
        idle = history.events.some(
          (e) =>
            Number(
              e.timerStartedEventAttributes?.startToFireTimeout?.seconds,
            ) === 1800,
        );
      } catch (err) {
        if (err.name !== 'WorkflowNotFoundError') throw err;
      }
      if (!idle) await new Promise((r) => setTimeout(r, 150));
    }
    assert.ok(idle, '应创建 30 分钟兜底定时器');
    await change(id, 'cancellations', { reason: '验证完成' });
    let finished = false;
    for (let i = 0; i < 100 && !finished; i++) {
      finished = (await handle.describe()).status.name === 'COMPLETED';
      if (!finished) await new Promise((r) => setTimeout(r, 150));
    }
    assert.ok(finished, '取消应在长定时器前唤醒并结束');
  } finally {
    await connection.close();
  }
});
