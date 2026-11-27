import {
  condition,
  continueAsNew,
  defineSignal,
  proxyActivities,
  setHandler,
  workflowInfo,
} from '@temporalio/workflow';
const { advance } = proxyActivities<{
  advance: (id: string) => Promise<{ terminal: boolean }>;
}>({
  startToCloseTimeout: '20 seconds',
  scheduleToCloseTimeout: '60 seconds',
  retry: { maximumAttempts: 3 },
});
const changed = defineSignal<[string, number]>('businessChanged');
export async function caseWorkflow(id: string): Promise<void> {
  let wake = 0;
  setHandler(changed, () => {
    wake++;
  });
  for (;;) {
    const before = wake;
    try {
      if ((await advance(id)).terminal) return;
    } catch {
      /* Durable timer retries the database read after a service outage. */
    }
    if (workflowInfo().continueAsNewSuggested)
      return continueAsNew<typeof caseWorkflow>(id);
    await condition(() => wake !== before, '5 seconds');
  }
}
