export const approvalSteps: Record<string, [string, string]> = {
  QUEUED: ['等待送达 OA', '立项或预审方案已冻结，连接器正在等待派发。'],
  SENDING: ['正在送达 OA', '连接器已领取请示，正在等待 OA 受理回执。'],
  VERIFYING: ['核对 OA 回执', '平台正在核对原请示的受理结果，请保留当前单据。'],
  DELIVERED: ['等待 OA 审批', 'OA 已受理请示，审批人可在 OA 中办理。'],
  EXPIRED: ['请示已到期', '请项目负责人核对当前方案，重新发起有效请示。'],
};
