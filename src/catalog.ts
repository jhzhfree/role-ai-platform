import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PoolClient } from 'pg';
import { check, digest, type Data } from './common';
type Step = {
  key: string;
  name: string;
  role: string;
  needs: string[];
  effect?: string;
  receipt?: string;
};
type Manifest = {
  id: string;
  name: string;
  policy: string;
  owner: string;
  nodes: Step[];
};
const files = ['software_change', 'expense_precheck'];
export function validate(m: Manifest) {
  const byKey = new Map(m.nodes.map((n) => [n.key, n])),
    done = new Set<string>(),
    visiting = new Set<string>();
  check(
    byKey.size === m.nodes.length && m.nodes.length > 0 && m.owner && m.policy,
    500,
    'INVALID_MANIFEST',
  );
  function visit(key: string) {
    if (done.has(key)) return;
    const n = byKey.get(key);
    check(
      n &&
        !visiting.has(key) &&
        n.role &&
        n.name &&
        (!n.effect || n.receipt === 'lookup'),
      500,
      'INVALID_PACK_DEPENDENCY',
    );
    visiting.add(key);
    for (const parent of n.needs) visit(parent);
    visiting.delete(key);
    done.add(key);
  }
  for (const key of byKey.keys()) visit(key);
  return {
    ...m,
    digest: digest('work-pack', m),
    steps: m.nodes.map((n) => n.name),
  };
}
export const packs = files.map((f) =>
  validate(
    JSON.parse(
      readFileSync(join(__dirname, '../work-packs', f + '.json'), 'utf8'),
    ),
  ),
);
export async function pin(
  db: PoolClient,
  tenant: string,
  id: string,
): Promise<Data> {
  const pack = packs.find((p) => p.id === id);
  check(pack, 400, 'UNKNOWN_WORK_PACK');
  await db.query(
    'INSERT INTO work_pack_versions VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',
    [tenant, id, pack.digest, pack],
  );
  const r = await db.query(
    'SELECT digest FROM work_pack_versions WHERE code=$1',
    [id],
  );
  check(
    r.rows[0].digest === pack.digest,
    409,
    'PACK_VERSION_ALREADY_PUBLISHED',
  );
  return { id, digest: pack.digest, policy: pack.policy };
}
