import React from 'react';

type Milestone = {
  version: number;
  occurred_at: string;
  label: string;
};

const date = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});

function entries(items: Milestone[]) {
  return (
    <ol className="milestoneList">
      {items.map((item) => (
        <li key={item.version}>
          <strong>{item.label}</strong>
          <time dateTime={item.occurred_at}>
            {date.format(new Date(item.occurred_at))}
          </time>
        </li>
      ))}
    </ol>
  );
}

export function Milestones({ items }: { items?: Milestone[] }) {
  if (!items?.length) return null;
  return (
    <section aria-label="立项与交付记录" className="milestones">
      <h2>立项与交付记录</h2>
      {entries(items.slice(0, 3))}
      {items.length > 3 && (
        <details>
          <summary>更早的 {items.length - 3} 条记录</summary>
          {entries(items.slice(3))}
        </details>
      )}
    </section>
  );
}
