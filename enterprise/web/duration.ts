export function duration(seconds: number) {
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
