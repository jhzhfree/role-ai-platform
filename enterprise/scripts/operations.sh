#!/usr/bin/env bash
# Run in the installation directory with its .env and compose.yaml.
set -euo pipefail
umask 077
if [[ -z "${DOCKER_HOST:-}" && -S /run/codex-docker/docker.sock ]]; then
  export DOCKER_HOST=unix:///run/codex-docker/docker.sock
fi
compose=(docker compose)
die() { echo "$*" >&2; exit 1; }
db() { "${compose[@]}" exec -T postgres psql -X -qAt -v ON_ERROR_STOP=1 -U postgres -d platform "$@"; }
project=$("${compose[@]}" config --format json | node -e 'let s="";process.stdin.on("data",x=>s+=x).on("end",()=>console.log(JSON.parse(s).name))')
identity() { node --env-file=.env -e 'console.log(JSON.stringify([process.env.TENANT_ID,process.env.PROJECT_ID,process.env.ENTERPRISE_COMPANY_ID??null,process.env.ENTERPRISE_PEER??"simulator"]))'; }
offline() {
  node --env-file=.env --input-type=module - <<'JS'
import net from 'node:net';
for(const port of [process.env.PORT,process.env.SIM_PORT]) {
  const server=net.createServer();
  await new Promise((ok,fail)=>server.once('error',fail).listen(Number(port),'127.0.0.1',ok));
  await new Promise(ok=>server.close(ok));
}
JS
  [[ -z "$("${compose[@]}" ps -q --status running temporal)" ]] || die '先停止本安装的办理服务、Worker 和 Temporal'
}
case "${1:-}" in
backup)
  offline
  dest=${2:?指定全新备份目录}
  mkdir -m 700 "$dest"
  identity > "$dest/identity.json"
  "${compose[@]}" exec -T postgres pg_dump -U postgres -Fc --no-owner platform > "$dest/business.dump"
  "${compose[@]}" run -T --rm --no-deps --entrypoint /bin/sh history-init -c 'tar -C /tmp/history -cf - .' > "$dest/history.tar"
  parts=()
  for folder in provider gateway; do [[ ! -d .local/$folder ]] || parts+=("$folder"); done
  if (( ${#parts[@]} )); then tar -C .local -cf "$dest/peer.tar" "${parts[@]}"; else tar -cf "$dest/peer.tar" -T /dev/null; fi
  (cd "$dest" && sha256sum identity.json business.dump history.tar peer.tar > SHA256SUMS)
  ;;
restore)
  src=${2:?指定可信备份目录}
  (cd "$src" && sha256sum -c --quiet SHA256SUMS)
  [[ "$(identity)" = "$(cat "$src/identity.json")" ]] || die '目标身份或连接方式不一致'
  [[ -z "$(docker ps -aq --filter "label=com.docker.compose.project=$project")" &&
     -z "$(docker volume ls -q --filter "label=com.docker.compose.project=$project")" &&
     ! -e .local/provider && ! -e .local/gateway ]] || die '还原需要全新的 Compose 项目、卷和本地工作目录'
  chmod 0755 db
  chmod 0644 db/*.sql db/00-role.sh
  "${compose[@]}" up -d --wait postgres
  "${compose[@]}" exec -T postgres pg_restore -U postgres -d platform --single-transaction --clean --if-exists --no-owner < "$src/business.dump"
  "${compose[@]}" run -T --rm --no-deps --entrypoint /bin/sh history-init -c 'tar -C /tmp/history -xf - && chown -R temporal /tmp/history' < "$src/history.tar"
  mkdir -p .local
  tar -C .local -xf "$src/peer.tar"
  "${compose[@]}" up -d --wait temporal
  ;;
upgrade)
  offline
  [[ "$(db -c "SELECT to_regclass('public.work_pack_versions') IS NOT NULL")" = t ]] || die '此升级入口要求 V1.1.4 或更新的业务库'
  db -f - < db/50-operations.sql
  ;;
report)
  db -P format=aligned -P tuples_only=off -f - < scripts/reconcile.sql
  ;;
*) die 'operations.sh backup 新目录 | restore 备份目录 | upgrade | report';;
esac
