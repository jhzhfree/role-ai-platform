import React, { useState } from 'react';

export type InvoiceLine = {
  invoice: string;
  amount_minor: string;
  currency: string;
  source_ref: string;
};
type ReviewLine = InvoiceLine & { line: number };
type Issue = {
  line?: number;
  invoice?: string;
  rule: string;
  reasons?: string[];
  prior_case_id?: string;
};
type Review = {
  fields: ReviewLine[];
  totals_minor: Record<string, string>;
  exceptions: Issue[];
  policy: string;
};
const currencies = new Set<string>(
  Intl.supportedValuesOf?.('currency') ?? [
    'CNY',
    'USD',
    'EUR',
    'GBP',
    'JPY',
    'KWD',
  ],
);
const decimalPlaces = new Map<string, number>();
function scale(currency: string) {
  if (!currencies.has(currency)) return 0;
  let places = decimalPlaces.get(currency);
  if (places === undefined) {
    places =
      new Intl.NumberFormat('zh-CN', {
        style: 'currency',
        currency,
      }).resolvedOptions().maximumFractionDigits ?? 0;
    decimalPlaces.set(currency, places);
  }
  return places;
}
function unit(currency: string) {
  if (!currency) return '金额';
  return currencies.has(currency) ? currency : currency + ' 最小单位';
}
function decimal(minor: string, currency: string) {
  const places = scale(currency);
  const s = BigInt(minor)
    .toString()
    .padStart(places + 1, '0');
  return places ? s.slice(0, -places) + '.' + s.slice(-places) : s;
}
function minor(value: string, currency: string) {
  if (!/^[A-Z]{3}$/.test(currency) || !/^\d+(?:\.\d+)?$/.test(value))
    return null;
  const [whole, fraction = ''] = value.split('.');
  const places = scale(currency);
  if (fraction.length > places) return null;
  const digits = (whole + fraction.padEnd(places, '0')).replace(
    /^0+(?=\d)/,
    '',
  );
  return digits.length <= 15 ? digits : null;
}
export function invoiceInputs(form: FormData): InvoiceLine[] {
  const numbers = form.getAll('invoice'),
    amounts = form.getAll('amount'),
    refs = form.getAll('source_ref');
  return form.getAll('currency').map((code, i) => {
    const currency = String(code).trim().toUpperCase(),
      amount_minor = minor(String(amounts[i]), currency);
    if (amount_minor === null) throw Error('请检查第 ' + (i + 1) + ' 行金额');
    return {
      invoice: String(numbers[i]).trim(),
      currency,
      amount_minor,
      source_ref: String(refs[i]).trim(),
    };
  });
}
function Totals({ values }: { values: Record<string, string> }) {
  return (
    <dl className="expenseTotals" aria-label="分币种合计">
      {Object.entries(values)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([code, value]) => (
          <div key={code}>
            <dt>{unit(code)}</dt>
            <dd>{decimal(value, code)}</dd>
          </div>
        ))}
    </dl>
  );
}
function editLine(line?: InvoiceLine) {
  return {
    id: crypto.randomUUID(),
    invoice: line?.invoice ?? '',
    currency: line?.currency ?? 'CNY',
    amount: line ? decimal(line.amount_minor, line.currency) : '',
    source_ref: line?.source_ref ?? '',
  };
}
export function InvoiceEditor({ initial }: { initial?: InvoiceLine[] }) {
  const [rows, setRows] = useState(() =>
    initial?.length ? initial.map(editLine) : [editLine()],
  );
  function update(
    id: string,
    key: 'invoice' | 'amount' | 'currency' | 'source_ref',
    value: string,
  ) {
    setRows((list) =>
      list.map((r) => (r.id === id ? { ...r, [key]: value } : r)),
    );
  }
  const totals: Record<string, string> = {};
  const validAmounts = rows.every((r) => minor(r.amount, r.currency) !== null);
  if (validAmounts)
    for (const r of rows)
      totals[r.currency] = String(
        BigInt(totals[r.currency] ?? '0') +
          BigInt(minor(r.amount, r.currency)!),
      );
  return (
    <section className="invoiceEditor">
      <h2>票据明细</h2>
      {rows.map((r, i) => {
        const invalid = !!r.amount && minor(r.amount, r.currency) === null;
        const hint =
          '请填写非负金额，本币种最多 ' +
          scale(r.currency) +
          ' 位小数，换算后最多 15 位整数。';
        return (
          <fieldset key={r.id}>
            <legend>第 {i + 1} 行票据</legend>
            <div className="invoiceGrid">
              <label>
                票号
                <input
                  name="invoice"
                  value={r.invoice}
                  maxLength={100}
                  placeholder="缺票可留空"
                  onChange={(e) => update(r.id, 'invoice', e.target.value)}
                />
              </label>
              <label>
                币种
                <input
                  name="currency"
                  required
                  pattern="[A-Z]{3}"
                  maxLength={3}
                  value={r.currency}
                  onChange={(e) =>
                    update(r.id, 'currency', e.target.value.toUpperCase())
                  }
                />
              </label>
              <label>
                金额（{unit(r.currency)}）
                <input
                  name="amount"
                  required
                  inputMode="decimal"
                  value={r.amount}
                  maxLength={32}
                  aria-invalid={invalid}
                  aria-describedby={
                    invalid ? r.id + '-amount-error' : undefined
                  }
                  ref={(el) => {
                    el?.setCustomValidity(invalid ? hint : '');
                  }}
                  onChange={(e) => update(r.id, 'amount', e.target.value)}
                />
              </label>
            </div>
            {invalid && (
              <p className="fieldError" id={r.id + '-amount-error'}>
                {hint}
              </p>
            )}
            <label>
              原件定位
              <input
                name="source_ref"
                required
                value={r.source_ref}
                maxLength={250}
                placeholder="例如：附件 2，第 1 页"
                onChange={(e) => update(r.id, 'source_ref', e.target.value)}
              />
            </label>
            <button
              type="button"
              className="secondary"
              disabled={rows.length === 1}
              onClick={() =>
                setRows((list) => list.filter((row) => row.id !== r.id))
              }
            >
              删除第 {i + 1} 行
            </button>
          </fieldset>
        );
      })}
      <button
        type="button"
        className="secondary"
        disabled={rows.length >= 80}
        onClick={() => setRows((list) => [...list, editLine()])}
      >
        添加票据行
      </button>
      {validAmounts && <Totals values={totals} />}
    </section>
  );
}
const rules: Record<string, string> = {
  missing_invoice: '缺少票号',
  duplicate_invoice: '本单票号重复',
  previous_case_candidate: '历史案件中出现相同票号',
  finance_review_required: '需财务复核',
};
const reasons: Record<string, string> = {
  foreign_currency: '外币费用',
  above_limit: '单行超过 5,000 元',
  zero_amount: '金额为零',
};
function issueText(issue: Issue) {
  return issue.reasons?.length
    ? issue.reasons.map((r) => reasons[r] ?? r).join('、')
    : (rules[issue.rule] ?? issue.rule);
}
export function ExpenseReview({
  lines,
  review,
  openCase,
}: {
  lines: InvoiceLine[];
  review?: Review;
  openCase: (id: string) => void;
}) {
  const [onlyIssues, setOnlyIssues] = useState(false);
  const fields = review?.fields ?? lines.map((l, i) => ({ ...l, line: i + 1 }));
  // Older cross-case observations refer to the normalized invoice number without a line number.
  const rows = fields.map((f) => ({
    field: f,
    issues: (review?.exceptions ?? []).filter(
      (e) =>
        e.line === f.line ||
        (!e.line && !!e.invoice && e.invoice === f.invoice),
    ),
  }));
  const flagged = rows.filter((r) => r.issues.length);
  const visible = onlyIssues && flagged.length ? flagged : rows;
  return (
    <section>
      <h2>{review ? '财务预审' : '票据明细'}</h2>
      {review && (
        <>
          <Totals values={review.totals_minor} />
          <p>
            制度版本 {review.policy} · {fields.length} 行票据 · {flagged.length}{' '}
            行需复核
          </p>
          {flagged.length > 0 && (
            <label className="issueFilter">
              <input
                type="checkbox"
                checked={onlyIssues}
                onChange={(e) => setOnlyIssues(e.target.checked)}
              />
              仅看需复核行
            </label>
          )}
        </>
      )}
      <div className="invoiceTable">
        <table>
          <thead>
            <tr>
              <th>行 / 票号</th>
              <th>金额</th>
              <th>原件定位</th>
              {review && <th>预审结果</th>}
            </tr>
          </thead>
          <tbody>
            {visible.map(({ field: f, issues }) => (
              <tr key={f.line}>
                <th scope="row">
                  第 {f.line} 行<br />
                  {f.invoice || '缺票'}
                </th>
                <td>
                  {decimal(f.amount_minor, f.currency)} {unit(f.currency)}
                </td>
                <td>{f.source_ref}</td>
                {review && (
                  <td>
                    {issues.length ? (
                      <ul>
                        {issues.map((e, i) => (
                          <li key={i}>
                            {issueText(e)}
                            {e.prior_case_id && (
                              <button
                                type="button"
                                className="inlineLink"
                                onClick={() => openCase(e.prior_case_id!)}
                              >
                                查看关联费用单
                              </button>
                            )}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      '规则通过'
                    )}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
