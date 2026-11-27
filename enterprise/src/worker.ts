import {
  Client,
  Connection,
  WorkflowExecutionAlreadyStartedError,
  WorkflowNotFoundError,
} from '@temporalio/client';
import { NativeConnection, Worker } from '@temporalio/worker';
import { setTimeout as delay } from 'node:timers/promises';
import { apiBase, env, pool, rpc, tenant, tx } from './common';
const queue = 'role-ai-v11';
async function main() {
  const address = '127.0.0.1:' + env('TEMPORAL_PORT'),
    connection = await Connection.connect({ address });
  const client = new Client({ connection }),
    native = await NativeConnection.connect({ address });
  const worker = await Worker.create({
    connection: native,
    taskQueue: queue,
    workflowsPath: require.resolve('./workflows'),
    activities: {
      advance: async (id: string) => {
        const r = await rpc('/v1/internal/advance/' + id, {}, apiBase);
        if (!r) throw Error('案件暂不可用');
        return r;
      },
    },
  });
  let running = true;
  const relay = async () => {
    while (running) {
      try {
        const events = await tx(
          tenant,
          async (db) =>
            (
              await db.query(`WITH batch AS (SELECT id FROM history WHERE delivered_at IS NULL
          AND (claim_until IS NULL OR claim_until<clock_timestamp()) ORDER BY occurred_at,version FOR UPDATE SKIP LOCKED LIMIT 16)
          UPDATE history h SET claim_until=clock_timestamp()+interval '15 seconds' FROM batch WHERE h.id=batch.id
          RETURNING h.id,h.case_id,h.version,h.kind`)
            ).rows,
        );
        for (const e of events) {
          const workflowId = 'case/' + tenant + '/' + e.case_id;
          try {
            if (e.kind === 'CaseCreated') {
              try {
                await client.workflow.start('caseWorkflow', {
                  workflowId,
                  taskQueue: queue,
                  args: [e.case_id],
                  workflowIdReusePolicy: 'REJECT_DUPLICATE',
                });
              } catch (err) {
                if (!(err instanceof WorkflowExecutionAlreadyStartedError))
                  throw err;
              }
            } else
              await client.workflow
                .getHandle(workflowId)
                .signal('businessChanged', e.id, e.version);
          } catch (err) {
            if (!(err instanceof WorkflowNotFoundError)) throw err;
            const terminal = await tx(
              tenant,
              async (db) =>
                (
                  await db.query(
                    "SELECT 1 FROM cases WHERE id=$1 AND stage IN ('ACCEPTED','CANCELED')",
                    [e.case_id],
                  )
                ).rowCount,
            );
            if (!terminal) continue;
          }
          await tx(tenant, (db) =>
            db.query(
              'UPDATE history SET delivered_at=now(),claim_until=NULL WHERE id=$1',
              [e.id],
            ),
          );
        }
      } catch (e) {
        console.error('事件投递等待重试', e instanceof Error ? e.message : '');
      }
      await delay(300);
    }
  };
  const delivery = relay();
  try {
    await worker.run();
  } finally {
    running = false;
    await delivery;
    await native.close();
    await connection.close();
    await pool.end();
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
