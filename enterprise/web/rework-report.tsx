import React, { useEffect, useState } from 'react';
import { reworkReasons } from '../src/rework-reasons';
import { PageNav } from './overview';

const reasons = {
  ALL: '全部返工',
  ...reworkReasons,
  CI: '独立测试退回',
  UNCLASSIFIED: '未登记原因',
};
type Reason = keyof typeof reasons;
type Count = {
  reason: Reason;
  returns: number;
  cases: number;
  criteria: number;
};
type Report = {
  page: number;
  pages: number;
  counts: Count[];
  items: {
    case_id: string;
    source_id: string;
    version: number;
    occurred_at: string;
    reason: Reason;
    plan_revision: string | null;
    round: string | null;
    criterion_id: string | null;
  }[];
};

export function ReworkReport({
  load,
  open,
  back,
}: {
  load: (path: string) => Promise<Report>;
  open: (id: string) => void;
  back: () => void;
}) {
  const [reason, setReason] = useState<Reason>('ALL');
  const [page, setPage] = useState(1);
  const [refresh, setRefresh] = useState(0);
  const [result, setResult] = useState<{
    key: string;
    report?: Report;
    error?: string;
  }>();
  const url = '/v1/rework-report?reason=' + reason + '&page=' + page;
  const key = url + '#' + refresh;
  useEffect(() => {
    let live = true;
    load(url)
      .then((report) => {
        if (live) setResult({ key, report });
      })
      .catch((e) => {
        if (live) setResult({ key, error: String(e) });
      });
    return () => {
      live = false;
    };
  }, [load, url, key]);
  const report = result?.key === key ? result.report : undefined;
  const error = result?.key === key ? result.error : undefined;
  return (
    <section className="reworkReport">
      <div className="sectionTitle">
        <button className="secondary" onClick={back}>
          返回概览
        </button>
        <button className="secondary" onClick={() => setRefresh((n) => n + 1)}>
          刷新
        </button>
      </div>
      <h1>项目返工统计</h1>
      <p>每次测试或验收退回计一次。关联条目按案件和方案版本去重。</p>
      {error ? (
        <p role="alert">{error}</p>
      ) : !report ? (
        <p role="status">正在读取返工记录…</p>
      ) : (
        <>
          <table aria-label="按原因统计返工" className="reworkCounts">
            <thead>
              <tr>
                <th>原因</th>
                <th>退回次数</th>
                <th>案件数</th>
                <th>关联条目数</th>
              </tr>
            </thead>
            <tbody>
              {report.counts.map((c) => (
                <tr key={c.reason}>
                  <th scope="row">
                    <button
                      aria-pressed={reason === c.reason}
                      onClick={() => {
                        setReason(c.reason);
                        setPage(1);
                      }}
                    >
                      {reasons[c.reason]}
                    </button>
                  </th>
                  <td>{c.returns}</td>
                  <td>{c.cases}</td>
                  <td>{c.criteria}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <h2>{reasons[reason]}明细</h2>
          {report.items.map((item) => (
            <button
              className="recentCase"
              key={item.case_id + '/' + item.version}
              onClick={() => open(item.case_id)}
            >
              <span>
                <strong>{item.source_id}</strong>
                <small>
                  {reasons[item.reason]}
                  {item.criterion_id && ' · ' + item.criterion_id}
                </small>
                <small>
                  {new Date(item.occurred_at).toLocaleString('zh-CN')}
                  {item.round && ' · 第 ' + item.round + ' 轮'}
                  {item.plan_revision && ' · 方案 v' + item.plan_revision}
                </small>
              </span>
            </button>
          ))}
          {!report.items.length && <p>没有符合条件的返工记录。</p>}
          <PageNav page={report.page} pages={report.pages} change={setPage} />
        </>
      )}
    </section>
  );
}
