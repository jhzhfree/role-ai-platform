import React, { useEffect, useState } from 'react';
import { PageNav } from './overview';

type Group = 'pending' | 'answered';
type Report = {
  pending: number;
  answered: number;
  median_seconds: number | null;
  page: number;
  pages: number;
  as_of: string;
  items: {
    id: string;
    source_id: string;
    problem: string;
    intake_owner: string | null;
    submitted_at: string;
    answered_at: string | null;
    elapsed_seconds: number;
  }[];
};

const date = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});
function duration(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  if (minutes < 1) return '不足 1 分钟';
  if (minutes < 60) return minutes + ' 分钟';
  const hours = Math.floor(minutes / 60);
  if (hours < 24)
    return (
      hours + ' 小时' + (minutes % 60 ? ' ' + (minutes % 60) + ' 分钟' : '')
    );
  return (
    Math.floor(hours / 24) +
    ' 天' +
    (hours % 24 ? ' ' + (hours % 24) + ' 小时' : '')
  );
}

export function IntakeResponses({
  load,
  open,
  back,
}: {
  load: (url: string) => Promise<Report>;
  open: (id: string) => void;
  back: () => void;
}) {
  const [group, setGroup] = useState<Group>('pending');
  const [page, setPage] = useState(1);
  const [refresh, setRefresh] = useState(0);
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    setReport(null);
    setError('');
    void load('/v1/intake-responses?group=' + group + '&page=' + page)
      .then((result) => {
        if (live) setReport(result);
      })
      .catch((reason) => {
        if (live)
          setError(
            reason instanceof Error ? reason.message : '需求响应读取失败',
          );
      });
    return () => {
      live = false;
    };
  }, [group, page, refresh, load]);

  return (
    <section className="responseReport">
      <div className="sectionTitle">
        <button className="secondary" onClick={back}>
          返回概览
        </button>
        <button className="secondary" onClick={() => setRefresh((n) => n + 1)}>
          刷新
        </button>
      </div>
      <h1>需求首次响应</h1>
      <p>按自然时间统计，从员工提交需求到负责人首次登记评估意见。</p>
      <div className="metrics responseMetrics">
        {(['pending', 'answered'] as const).map((key) => (
          <button
            key={key}
            className="metric"
            aria-pressed={group === key}
            onClick={() => {
              setGroup(key);
              setPage(1);
            }}
          >
            <span>{key === 'pending' ? '待首次答复' : '已首次答复'}</span>
            <strong>{report?.[key] ?? '—'}</strong>
          </button>
        ))}
        <div className="metric">
          <span>首次答复耗时中位数</span>
          <strong>
            {report?.median_seconds == null
              ? '—'
              : duration(report.median_seconds)}
          </strong>
        </div>
      </div>
      {error ? (
        <p role="alert">{error}</p>
      ) : !report ? (
        <p role="status">正在读取需求记录…</p>
      ) : (
        <>
          <h2>
            {group === 'pending' ? '等待最久的需求' : '最近首次答复的需求'}
          </h2>
          <small>截至 {date.format(new Date(report.as_of))}</small>
          {report.items.map((item) => (
            <button
              className="recentCase responseRow"
              key={item.id}
              onClick={() => open(item.id)}
            >
              <span>
                <strong>{item.problem}</strong>
                <small>{item.source_id}</small>
                <small>提交于 {date.format(new Date(item.submitted_at))}</small>
                {item.answered_at ? (
                  <small>
                    首次答复于 {date.format(new Date(item.answered_at))}
                  </small>
                ) : (
                  <small>
                    {item.intake_owner
                      ? '办理人 · ' + item.intake_owner
                      : '待认领'}
                  </small>
                )}
              </span>
              <span>
                {group === 'pending' ? '已等待 ' : '用时 '}
                {duration(item.elapsed_seconds)}
              </span>
            </button>
          ))}
          {!report.items.length && (
            <p>
              {group === 'pending'
                ? '目前没有等待首次答复的需求。'
                : '暂无已首次答复的需求。'}
            </p>
          )}
          <PageNav page={report.page} pages={report.pages} change={setPage} />
        </>
      )}
    </section>
  );
}
