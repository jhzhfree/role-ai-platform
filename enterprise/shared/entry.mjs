// Only these destinations can cross from messaging clients into the workbench.
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;

export function readEntry(search) {
  const params = new URLSearchParams(search);
  for (const key of ['case', 'issue']) {
    const value = params.get(key);
    if (value && uuid.test(value)) return { [key]: value };
  }
  return params.get('view') === 'intake' ? { view: 'intake' } : {};
}

export function entryQuery(destination) {
  const clean = readEntry(new URLSearchParams(destination).toString());
  const query = new URLSearchParams(clean).toString();
  return query ? '?' + query : '';
}

export function entryUrl(address, destination) {
  const url = new URL(address);
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (
    !(url.protocol === 'https:' || (url.protocol === 'http:' && loopback)) ||
    url.username ||
    url.password
  )
    throw new Error('请使用企业 HTTPS 入口或本机调试地址。');
  url.search = entryQuery(destination);
  url.hash = '';
  return url.href;
}
