import React, { useEffect, useState } from 'react';
import { PageNav } from './overview';

const queues = {
  pending: {
    label: '待首次答复',
    title: '等待最久的需求',
    empty: '目前没有等待首次答复的需求。',
  },
  answered: {
    label: '已首次答复',
    title: '最近首次答复的需求',
    empty: '暂无已首次答复的需求。',
  },
  awaiting_supplement: {
    label: '待员工补充',
    title: '等待员工补充的需求',
    empty: '目前没有等待员工补充的需求。',
  },
} as const;
type Group = keyof typeof queues;
type Report = {
  pending: number;
  answered: number;
  awaiting_supplement: number;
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
    supplement_rounds: number;
    supplements_received: number;
    supplement_requested_at: string | null;
    supplement_wait_seconds: number | null;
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
      <p>
        {group === 'awaiting_supplement'
          ? '这些需求已收到评估意见。本轮等待从负责人最近一次要求补充时算起。'
          : '按自然时间统计，从员工提交需求到负责人首次登记评估意见。'}
      </p>
      <div className="metrics responseMetrics">
        {(Object.keys(queues) as Group[]).map((key) => (
          <button
            key={key}
            className="metric"
            aria-pressed={group === key}
            onClick={() => {
              setGroup(key);
              setPage(1);
            }}
          >
            <span>{queues[key].label}</span>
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
          <h2>{queues[group].title}</h2>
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
                {group === 'awaiting_supplement' &&
                item.supplement_requested_at ? (
                  <small>
                    本轮要求补充于{' '}
                    {date.format(new Date(item.supplement_requested_at))}
                  </small>
                ) : item.answered_at ? (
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
                {item.answered_at && (
                  <small>
                    要求补充 {item.supplement_rounds} 轮 · 已提交{' '}
                    {item.supplements_received} 轮
                  </small>
                )}
              </span>
              <span>
                {group === 'awaiting_supplement' &&
                item.supplement_wait_seconds !== null
                  ? '本轮已等 ' + duration(item.supplement_wait_seconds)
                  : (group === 'pending' ? '已等待 ' : '用时 ') +
                    duration(item.elapsed_seconds)}
              </span>
            </button>
          ))}
          {!report.items.length && <p>{queues[group].empty}</p>}
          <PageNav page={report.page} pages={report.pages} change={setPage} />
        </>
      )}
    </section>
  );
}
