import React, { useEffect, useState } from 'react';

export const actionNames: Record<string, string> = {
  'oa.request': '发起 OA 请示',
  'project.create': '创建项目包',
  'project.amend': '修订项目包',
  'git.draft': '提交草稿 PR',
  'project.attach': '回填验收证据',
  'finance.handoff': '财务草稿交接',
};
const outcomes: Record<string, string> = {
  PENDING: '已申请，等待连接器回查',
  NOT_FOUND: '外部系统暂未返回回执',
  UNAVAILABLE: '回查服务暂时不可用',
  MISMATCH: '回执与冻结动作不一致',
  CONFIRMED: '已确认外部回执',
  FAILED_NO_EFFECT: '外部系统确认未执行',
};
export const reviewEvents: Record<string, string> = {
  ReceiptClaimed: '已认领回执',
  ReceiptReleased: '已释放认领',
  ReceiptLookupRequested: '已申请回查',
  ReceiptLookupFinished: '回查完成',
};
export function lookupResult(code: string) {
  return outcomes[code] ?? code;
}
type Review = {
  action_id: string;
  kind: string;
  target: string;
  assignee: string | null;
  note: string | null;
  lookup_result: string | null;
  checked_at: string | null;
  revision: number;
};
type Entry = Review & {
  case_id: string;
  source_id: string;
  goal: string;
  deadline: string | null;
};
type Page = { items: Entry[]; next_offset: number | null };
export function ReceiptQueue({
  load,
  open,
}: {
  load: (url: string) => Promise<Page>;
  open: (id: string) => void;
}) {
  const [q, setQ] = useState(''),
    [offset, setOffset] = useState(0),
    [page, setPage] = useState<Page | null>(null),
    [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    setPage(null);
    setError('');
    async function refresh() {
      try {
        const result = await load(
          '/v1/receipt-exceptions?' +
            new URLSearchParams({ q, offset: String(offset) }),
        );
        if (live) {
          if (!result.items.length && offset > 0)
            setOffset(Math.max(0, offset - 30));
          else setPage(result);
          setError('');
        }
      } catch (e) {
        if (live) setError(e instanceof Error ? e.message : String(e));
      }
      if (live) timer = setTimeout(refresh, 3000);
    }
    void refresh();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [load, q, offset]);
  return (
    <section className="receiptQueue">
      <h1>待核回执</h1>
      <p>外部写入已发出，正在等待确认。选择案件可认领并核对原业务键。</p>
      <label>
        筛选待核回执
        <input
          value={q}
          maxLength={200}
          placeholder="源单号、办理目标、业务键或外部目标"
          onChange={(e) => {
            setOffset(0);
            setQ(e.target.value);
          }}
        />
      </label>
      {error && <p role="alert">{error}</p>}
      {!page && !error && <p role="status">正在读取回执…</p>}
      {page && !page.items.length && (
        <p role="status">
          {q ? '没有找到匹配的回执。' : '当前项目没有待核回执。'}
        </p>
      )}
      {page?.items.map((r) => (
        <button
          className="queueRow"
          key={r.action_id}
          onClick={() => open(r.case_id)}
        >
          <span>
            <strong>
              {r.source_id} · {r.goal}
            </strong>
            <small>
              {actionNames[r.kind] ?? r.kind} · {r.target}
            </small>
          </span>
          <span>
            {r.assignee ?? '待认领'}
            <small>
              {r.lookup_result ? lookupResult(r.lookup_result) : '等待核对'}
            </small>
          </span>
        </button>
      ))}
      {page && (offset > 0 || page.next_offset !== null) && (
        <div className="controls">
          <button
            className="secondary"
            disabled={!offset}
            onClick={() => setOffset(Math.max(0, offset - 30))}
          >
            上一页
          </button>
          <span>第 {Math.floor(offset / 30) + 1} 页</span>
          <button
            className="secondary"
            disabled={page.next_offset === null}
            onClick={() => setOffset(page.next_offset!)}
          >
            下一页
          </button>
        </div>
      )}
    </section>
  );
}
export function ReceiptCard({
  review,
  user,
  owner,
  busy,
  submit,
}: {
  review: Review;
  user: string;
  owner: boolean;
  busy: boolean;
  submit: (b: {
    action_id: string;
    operation: string;
    note: string;
  }) => Promise<void>;
}) {
  const [note, setNote] = useState('');
  useEffect(() => setNote(''), [review.assignee]);
  const mine = review.assignee === user;
  const send = (operation: string) =>
    submit({ action_id: review.action_id, operation, note: note.trim() });
  return (
    <section className="receiptCard">
      <h2>待核回执 · {actionNames[review.kind] ?? review.kind}</h2>
      <dl>
        <dt>原业务键</dt>
        <dd>
          <code>{review.action_id}</code>
        </dd>
        <dt>外部目标</dt>
        <dd>
          {review.target} · 方案 v{review.revision}
        </dd>
        <dt>核单人</dt>
        <dd>{review.assignee ?? '待认领'}</dd>
        {review.note && (
          <>
            <dt>处置备注</dt>
            <dd>{review.note}</dd>
          </>
        )}
        {review.lookup_result && (
          <>
            <dt>最近回查</dt>
            <dd role="status">
              {lookupResult(review.lookup_result)} ·{' '}
              {new Date(review.checked_at!).toLocaleString('zh-CN')}
            </dd>
          </>
        )}
      </dl>
      {owner && (!review.assignee || mine) && (
        <>
          <label>
            处置说明
            <input
              maxLength={500}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder={
                mine ? '释放认领时填写交接说明' : '填写本次核对的事项'
              }
            />
          </label>
          <div className="controls">
            {mine ? (
              <>
                <button
                  disabled={busy || review.lookup_result === 'PENDING'}
                  onClick={() => send('lookup')}
                >
                  按原业务键回查
                </button>
                <button
                  className="secondary"
                  disabled={busy || !note.trim()}
                  onClick={() => send('release')}
                >
                  释放认领
                </button>
              </>
            ) : (
              <button
                disabled={busy || !note.trim()}
                onClick={() => send('claim')}
              >
                认领回执
              </button>
            )}
          </div>
        </>
      )}
    </section>
  );
}
