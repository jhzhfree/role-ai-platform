import { spawn } from 'node:child_process';
const children = [];
let stopping = false;
function stop(code) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  for (const child of children) {
    if (child.exitCode === null) child.kill('SIGTERM');
  }
  const cutoff = setTimeout(() => {
    for (const child of children)
      if (child.exitCode === null) child.kill('SIGKILL');
  }, 8000);
  cutoff.unref();
}
process.loadEnvFile('.env');
const peer = process.env.ENTERPRISE_PEER ?? 'simulator';
if (!['simulator', 'integrations', 'external'].includes(peer))
  throw Error('ENTERPRISE_PEER');
for (const service of [
  ...(peer === 'external' ? [] : [peer]),
  'server',
  'worker',
]) {
  const child = spawn(
    process.execPath,
    ['--env-file=.env', 'dist/' + service + '.js'],
    { stdio: 'inherit' },
  );
  children.push(child);
  child.on('exit', (code) => {
    if (!stopping) stop(code ?? 1);
  });
}
process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));
