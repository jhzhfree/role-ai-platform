import { useEffect, useState } from 'react';
export function useReport<T>(load: (path: string) => Promise<T>, url: string) {
  const [refresh, setRefresh] = useState(0);
  const [result, setResult] = useState<{
    key: string;
    report?: T;
    error?: string;
  }>();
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
  return { report, error, refresh: () => setRefresh((n) => n + 1) };
}
