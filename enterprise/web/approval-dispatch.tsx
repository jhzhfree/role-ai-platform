import React, { useState } from 'react';
import { PageNav } from './overview';
import { useReport } from './use-report';
import { duration } from './duration';
import { approvalSteps } from './approval-steps';

const states = ['QUEUED', 'SENDING', 'VERIFYING', 'EXPIRED'];
type Report = {
  page: number;
  pages: number;
  as_of: string;
  counts: Record<string, number>;
  items: {
    id: string;
    source_id: string;
    goal: string | null;
    revision: number;
    state: string;
    requested_at: string | null;
    notified_at: string | null;
    elapsed_seconds: number | null;
  }[];
};

export function ApprovalDispatch({
  load,
  open,
  back,
}: {
  load: (path: string) => Promise<Report>;
  open: (id: string) => void;
  back: () => void;
}) {
  const [state, setState] = useState('ALL');
  const [page, setPage] = useState(1);
  const { report, error, refresh } = useReport(
    load,
    '/v1/approval-dispatch?state=' + state + '&page=' + page,
  );
  return (
    <section className="dispatchReport">
      <div className="sectionTitle">
        <button className="secondary" onClick={back}>
          返回概览
        </button>
        <button className="secondary" onClick={refresh}>
          刷新
        </button>
      </div>
      <h1>OA 请示派发</h1>
      <p>查看当前项目仍待确认 OA 受理的请示，等待最久的排在前面。</p>
      <label>
        派发状态
        <select
          value={state}
          onChange={(e) => {
            setState(e.target.value);
            setPage(1);
          }}
        >
          {['ALL', ...states].map((s) => (
            <option key={s} value={s}>
              {s === 'ALL' ? '全部待确认' : approvalSteps[s][0]}
              {report && '（' + (report.counts[s] ?? 0) + '）'}
            </option>
          ))}
        </select>
      </label>
      {error ? (
        <p role="alert">{error}</p>
      ) : !report ? (
        <p role="status">正在读取派发记录…</p>
      ) : (
        <>
          <small>截至 {new Date(report.as_of).toLocaleString('zh-CN')}</small>
          {report.items.map((item) => (
            <button
              className="recentCase"
              key={item.id}
              onClick={() => open(item.id)}
            >
              <span>
                <strong>{item.goal || item.source_id}</strong>
                <small>
                  {item.source_id} · 方案 v{item.revision} ·{' '}
                  {approvalSteps[item.state][0]}
                </small>
                {item.requested_at ? (
                  <small>
                    请示提交于{' '}
                    {new Date(item.requested_at).toLocaleString('zh-CN')} ·
                    已等待 {duration(item.elapsed_seconds!)}
                  </small>
                ) : (
                  <small>缺少请示提交时间</small>
                )}
                {item.state === 'QUEUED' && item.requested_at && (
                  <small>
                    {item.notified_at
                      ? '请示事件已投递至工作流'
                      : '请示事件待投递至工作流'}
                  </small>
                )}
              </span>
            </button>
          ))}
          {!report.items.length && <p>当前没有符合条件的请示。</p>}
          <PageNav page={report.page} pages={report.pages} change={setPage} />
        </>
      )}
    </section>
  );
}
