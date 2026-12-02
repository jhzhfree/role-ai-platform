import React from 'react';
type CaseRow = Record<string, any>;
export type QueueFilter = 'all' | 'action' | 'claimed' | 'finished';
export const actionLabel = (role: string) =>
  role === 'requester'
    ? '待我补充'
    : role === 'finance'
      ? '待我复核'
      : '待我办理';

export type Directory = {
  items: CaseRow[];
  counts: Record<Exclude<QueueFilter, 'claimed'>, number>;
  claimed_count: number;
  page: number;
  pages: number;
};

export function PageNav({
  page,
  pages,
  change,
}: {
  page: number;
  pages: number;
  change: (page: number) => void;
}) {
  if (pages < 2) return null;
  return (
    <nav className="pageNav" aria-label="案件分页">
      <button disabled={page <= 1} onClick={() => change(page - 1)}>
        上一页
      </button>
      <span>
        第 {page} / {pages} 页
      </span>
      <button disabled={page >= pages} onClick={() => change(page + 1)}>
        下一页
      </button>
    </nav>
  );
}
const dateFormat = new Intl.DateTimeFormat('zh-CN', {
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});
export function Overview({
  directory,
  search,
  turn,
  role,
  label,
  open,
  filter,
  change,
  dispatch,
  rework,
  responses,
  loading,
}: {
  directory: Directory | null;
  search: string;
  turn: (page: number) => void;
  role: string;
  label: (item: CaseRow) => string;
  open: (id: string) => void;
  filter: QueueFilter;
  change: (filter: QueueFilter) => void;
  dispatch: () => void;
  rework: () => void;
  responses: () => void;
  loading: boolean;
}) {
  const filtered = directory?.items ?? [];
  const queues: QueueFilter[] =
    role === 'owner'
      ? ['all', 'action', 'claimed', 'finished']
      : ['all', 'action', 'finished'];
  const labels: Record<QueueFilter, string> = {
    all: '全部记录',
    action: actionLabel(role),
    claimed: '我认领的需求',
    finished: '已结束',
  };
  return (
    <div className="overview">
      <div className="overviewHead">
        <div className="sectionTitle">
          <h1>办理概览</h1>
          {role === 'owner' && (
            <div className="reportLinks">
              <button className="secondary" onClick={dispatch}>
                OA 请示派发
              </button>
              <button className="secondary" onClick={rework}>
                项目返工统计
              </button>
              <button className="secondary" onClick={responses}>
                需求首次响应
              </button>
            </div>
          )}
        </div>
        <p>
          {search
            ? '搜索「' + search + '」的可见案件'
            : '当前项目中你可查看的案件'}
        </p>
      </div>
      <div
        className={role === 'owner' ? 'metrics ownerMetrics' : 'metrics'}
        role="group"
        aria-label="按办理进度筛选"
      >
        {queues.map((key) => (
          <button
            key={key}
            type="button"
            aria-pressed={filter === key}
            className={'metric metric-' + key}
            onClick={() => change(key)}
          >
            <span>{labels[key]}</span>
            <strong>
              {loading
                ? '—'
                : key === 'claimed'
                  ? directory?.claimed_count
                  : directory?.counts[key]}
            </strong>
          </button>
        ))}
      </div>
      <div className="recentList">
        <h2>{filter === 'all' ? '最近更新' : labels[filter]}</h2>
        {loading ? (
          <p role="status">正在加载案件…</p>
        ) : filtered.length ? (
          filtered.map((r) => (
            <button
              key={r.id}
              className="recentCase"
              onClick={() => open(r.id)}
            >
              <span>
                <strong>{r.goal}</strong>
                <small>
                  {dateFormat.format(new Date(r.updated_at))}
                  {r.intake_owner &&
                    filter !== 'claimed' &&
                    ' · 办理人 ' + r.intake_owner}
                </small>
              </span>
              <span className="caseStatus">
                {filter === 'action' ? r.next_action : label(r)}
              </span>
            </button>
          ))
        ) : (
          <p>当前没有符合条件的案件。</p>
        )}
      </div>
      {directory && (
        <PageNav page={directory.page} pages={directory.pages} change={turn} />
      )}
    </div>
  );
}
