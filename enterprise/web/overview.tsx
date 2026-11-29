import React from 'react';
type CaseRow = Record<string, any>;
export type QueueFilter = 'all' | 'action' | 'finished';
export const actionLabel = (role: string) =>
  role === 'requester'
    ? '待我补充'
    : role === 'finance'
      ? '待我复核'
      : '待评估';
export function matchesQueue(item: CaseRow, role: string, filter: QueueFilter) {
  if (filter === 'all') return true;
  if (filter === 'finished')
    return (
      item.stage === 'CANCELED' ||
      item.delivery_status === 'CLOSED' ||
      (item.stage === 'ACCEPTED' && item.pack === 'expense_precheck@1.0.0')
    );
  return (
    item.stage ===
    (role === 'requester'
      ? 'INTAKE_SUPPLEMENT'
      : role === 'finance'
        ? 'AWAITING_ACCEPTANCE'
        : 'INTAKE_REVIEW')
  );
}
const dateFormat = new Intl.DateTimeFormat('zh-CN', {
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});
export function Overview({
  list,
  role,
  label,
  open,
  filter,
  change,
  loading,
}: {
  list: CaseRow[];
  role: string;
  label: (item: CaseRow) => string;
  open: (id: string) => void;
  filter: QueueFilter;
  change: (filter: QueueFilter) => void;
  loading: boolean;
}) {
  const filtered = list.filter((r) => matchesQueue(r, role, filter));
  return (
    <div className="overview">
      <div className="overviewHead">
        <h1>办理概览</h1>
        <p>统计范围为当前可见的最近 {list.length} 笔记录</p>
      </div>
      <div className="metrics" role="group" aria-label="按办理进度筛选">
        {(['all', 'action', 'finished'] as const).map((key) => (
          <button
            key={key}
            type="button"
            aria-pressed={filter === key}
            className={'metric metric-' + key}
            onClick={() => change(key)}
          >
            <span>
              {key === 'all'
                ? '全部记录'
                : key === 'action'
                  ? actionLabel(role)
                  : '已结束'}
            </span>
            <strong>
              {loading
                ? '—'
                : list.filter((r) => matchesQueue(r, role, key)).length}
            </strong>
          </button>
        ))}
      </div>
      <div className="recentList">
        <h2>
          {filter === 'all'
            ? '最近更新'
            : filter === 'action'
              ? actionLabel(role)
              : '已结束'}
        </h2>
        {loading ? (
          <p role="status">正在加载案件…</p>
        ) : filtered.length ? (
          filtered.slice(0, 8).map((r) => (
            <button
              key={r.id}
              className="recentCase"
              onClick={() => open(r.id)}
            >
              <span>
                <strong>{r.goal}</strong>
                <small>{dateFormat.format(new Date(r.updated_at))}</small>
              </span>
              <span className="caseStatus">{label(r)}</span>
            </button>
          ))
        ) : (
          <p>当前没有符合条件的案件。</p>
        )}
      </div>
    </div>
  );
}
