import React, { useState } from 'react';
type Obj = Record<string, any>;
export const states: Record<string, string> = {
  READY: '待上线',
  OBSERVING: '上线观察',
  INCIDENT: '观察异常',
  ROLLED_BACK: '已回滚',
  AWAITING_CLOSURE: '待结项',
  CLOSED: '已结项',
};
export function Delivery({
  item,
  busy,
  act,
  download,
}: {
  item: Obj;
  busy: boolean;
  act: (b: Obj) => Promise<void>;
  download: () => void;
}) {
  const d = item.delivery ?? { status: 'READY', deployments: [] };
  const [incident, setIncident] = useState(false);
  const submit = (op: string) => (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    void act({
      ...Object.fromEntries(new FormData(e.currentTarget)),
      operation: op,
      deployment_id: d.deployments.at(-1)?.id,
    });
  };
  const field = (name: string, label: string, type = 'text') => (
    <label>
      {label}
      <input required name={name} type={type} />
    </label>
  );
  return (
    <section>
      <h2>生产交付 · {states[d.status]}</h2>
      {d.deployments.map((x: Obj) => (
        <p key={x.id}>
          {x.operation === 'deploy' ? '上线' : '回滚'} · {x.id} ·{' '}
          <code>{x.commit}</code>
          {x.release_artifact_sha256 && (
            <>
              {' '}
              · 制品 <code>{x.release_artifact_sha256}</code>
            </>
          )}
        </p>
      ))}
      {['READY', 'ROLLED_BACK', 'OBSERVING', 'INCIDENT'].includes(d.status) && (
        <form
          onSubmit={submit(
            ['READY', 'ROLLED_BACK'].includes(d.status) ? 'deploy' : 'rollback',
          )}
        >
          {field('receipt_id', '发布系统部署编号')}
          <button disabled={busy}>
            核对{['READY', 'ROLLED_BACK'].includes(d.status) ? '上线' : '回滚'}
            回执
          </button>
        </form>
      )}
      {d.status === 'OBSERVING' && (
        <form onSubmit={submit('observe')}>
          {field('started_at', '观察开始（含时区）')}
          {field('ended_at', '观察结束（含时区）')}
          {field('technical', '技术指标实测值与阈值')}
          {field('business', '业务指标实测值与阈值')}
          {field('reference', '监控报告位置')}
          <label>
            观察结果
            <select
              name="result"
              onChange={(e) => setIncident(e.target.value === 'INCIDENT')}
            >
              <option value="PASS">达标</option>
              <option value="INCIDENT">异常</option>
            </select>
          </label>
          {incident && field('incident', '事故编号')}
          <button disabled={busy}>登记观察</button>
        </form>
      )}
      {d.observation && (
        <p>
          {d.observation.technical} · {d.observation.business} ·{' '}
          {d.observation.reference}
        </p>
      )}
      {d.status === 'AWAITING_CLOSURE' && (
        <form onSubmit={submit('close')}>
          {field('owner', '值守接手人')}
          {field('residuals', '遗留事项、责任人或无')}
          {field('feedback', '给发起人的交付结果')}
          <button disabled={busy}>移交并结项</button>
        </form>
      )}
      {d.closure && (
        <>
          <p>
            {d.closure.feedback} · {d.closure.owner}
          </p>
          <button onClick={download}>下载生产交付记录</button>
        </>
      )}
    </section>
  );
}
export function Criteria({ initial }: { initial: Obj[] }) {
  const [rows, setRows] = useState(() =>
    initial.map((item, key) => ({ key, ...item })),
  );
  return (
    <fieldset>
      <legend>正式需求条目</legend>
      {rows.map((r: Obj) => (
        <div key={r.key}>
          {['id', 'owner', 'acceptance', 'check'].map((f, i) => (
            <label key={f}>
              {['条目编号', '负责人', '验收条件', '冻结检查名'][i]}
              <input required name={'criterion_' + f} defaultValue={r[f]} />
            </label>
          ))}
          <button
            type="button"
            onClick={() => setRows(rows.filter((x) => x.key !== r.key))}
          >
            移除此条目
          </button>
        </div>
      ))}
      <button
        type="button"
        onClick={() =>
          setRows([
            ...rows,
            { key: Math.max(-1, ...rows.map((x) => x.key)) + 1 },
          ])
        }
      >
        添加需求条目
      </button>
    </fieldset>
  );
}
