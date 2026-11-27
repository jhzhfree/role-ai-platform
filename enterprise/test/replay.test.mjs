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
