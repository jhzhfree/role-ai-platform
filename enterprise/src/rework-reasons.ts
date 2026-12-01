export const reworkReasons = {
  IMPLEMENTATION: '实现不符合要求',
  UNCLEAR_CRITERION: '验收条件不清',
  EVIDENCE: '交付证据不足',
  OTHER: '其他原因',
} as const;

export type ReworkReason = keyof typeof reworkReasons;

export function isReworkReason(value: unknown): value is ReworkReason {
  return typeof value === 'string' && Object.hasOwn(reworkReasons, value);
}
