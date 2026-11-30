import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync, renameSync } from 'node:fs';
const allowed = [
  'OWNER_TOKEN',
  'SECOND_OWNER_TOKEN',
  'REQUESTER_TOKEN',
  'FINANCE_TOKEN',
  'OTHER_PROJECT_TOKEN',
  'PEER_READ_TOKEN',
  'PEER_WRITE_TOKEN',
  'ARTIFACT_TOKEN',
  'NODE_TOKEN',
  'CONNECTOR_TOKEN',
  'CALLBACK_KEY',
  'SIM_ADMIN_TOKEN',
  'ENTERPRISE_BRIDGE_KEY',
];
const key = process.argv[2];
if (!allowed.includes(key)) throw Error('指定一个本地应用凭据名称');
const file = readFileSync('.env', 'utf8');
const line = new RegExp('^' + key + '=.*$', 'gm');
if ([...file.matchAll(line)].length !== 1) throw Error('凭据配置缺失或重复');
const replacement = key + '=' + randomBytes(32).toString('hex');
const temp = '.env.' + randomBytes(12).toString('hex');
writeFileSync(temp, file.replace(line, replacement), {
  mode: 0o600,
  flag: 'wx',
});
renameSync(temp, '.env');
console.log('已替换 ' + key + '。同步使用方配置后重新启动相关服务。');
