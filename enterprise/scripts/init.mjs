import { randomBytes, randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  appendFileSync,
} from 'node:fs';
mkdirSync('.local', { recursive: true, mode: 0o700 });
if (!existsSync('.env')) {
  const names = [
    'DB_ADMIN_PASSWORD',
    'DB_PASSWORD',
    'OWNER_TOKEN',
    'SECOND_OWNER_TOKEN',
    'REQUESTER_TOKEN',
    'FINANCE_TOKEN',
    'NODE_TOKEN',
    'CONNECTOR_TOKEN',
    'SIM_ADMIN_TOKEN',
    'CALLBACK_KEY',
    'OTHER_PROJECT_TOKEN',
    'PEER_READ_TOKEN',
    'PEER_WRITE_TOKEN',
    'ARTIFACT_TOKEN',
  ];
  const secrets = names.map((k) => k + '=' + randomBytes(32).toString('hex'));
  const ports = {
    PORT: 4691,
    SIM_PORT: 4692,
    PG_PORT: 55436,
    TEMPORAL_PORT: 57237,
  };
  for (const [name, value] of Object.entries(ports)) {
    const port = Number(process.env[name] ?? value);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error(name);
    secrets.push(name + '=' + port);
  }
  writeFileSync(
    '.env',
    [...secrets, 'TENANT_ID=' + randomUUID(), 'PROJECT_ID=pilot-alpha'].join(
      '\n',
    ) + '\n',
    { flag: 'wx', mode: 0o600 },
  );
}

for (const name of ['REQUESTER_TOKEN', 'SECOND_OWNER_TOKEN']) {
  if (
    !new RegExp('^' + name + '=.+$', 'm').test(readFileSync('.env', 'utf8'))
  ) {
    appendFileSync(
      '.env',
      '\n' + name + '=' + randomBytes(32).toString('hex') + '\n',
    );
  }
}
