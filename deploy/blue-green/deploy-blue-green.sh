#!/usr/bin/env bash
# =============================================================================
# JiangKong True 0ms Blue-Green Deployment Script (Issue #664 / Wave 3B)
#
# Key guarantees on single-host jgzg-prod (2 vCPU / 3.6 GiB RAM / 60 PG conns):
#   1. Zero on-host builds: deploys pre-built, SHA256SUMS-verified, OS/arch-matched
#      release bundles (linux/x64 for jgzg-prod).
#   2. Co-hosted safety: refuses to touch Nginx if jxc-erp (/jxc/ -> 127.0.0.1:18732
#      and /jxc/api/v1/sso/callback) is missing from the Nginx site config.
#   3. True 0ms HTTP cutover + 0ms duplicate background worker overlap:
#      - Phase A: writes PORT=<standby> & BACKGROUND_WORKERS_ENABLED=false into
#        /etc/jiangkong/slot-<standby>.env (overriding api.env per systemd.exec(5)),
#        starts standby slot, polls /health/readiness == 200 (45s timeout; auto-aborts
#        untouched if unhealthy).
#      - Phase B: atomically swaps Nginx upstream include + current-web symlink,
#        runs nginx -t AND reloads Nginx (atomically reverts upstream, current-web,
#        and standby slot symlink on ANY nginx -t or reload failure!).
#      - Phase C: gracefully stops old active slot (#660 enters 503 draining & finishes
#        in-flight requests cleanly, stopping old background workers completely).
#      - Phase D (default zero-downtime-promote): boots primary slot on the new release
#        with PORT=<active> & BACKGROUND_WORKERS_ENABLED=true while standby serves 100%
#        of live traffic, polls readiness == 200, atomically swaps Nginx back (0ms cutover),
#        and stops standby slot so steady state remains 1 resident Node process.
#   4. Safe migrations: reads root:root 0600 db-migration.env inside privileged context,
#      passes libpq creds via private PGSERVICEFILE/pgpass (NEVER in ps argv!), takes
#      pre-deploy pg_dump snapshot before prisma migrate deploy + ordered runtime-role
#      grants, and records migrationsApplied=true for rollback-blue-green.sh warnings.
# =============================================================================
set -euo pipefail
umask 077

DRY_RUN=false
BUNDLE_PATH=""
WORKER_HANDOFF_MODE="${WORKER_HANDOFF_MODE:-zero-downtime-promote}"
SKIP_MIGRATIONS=false
SKIP_JXC_SITE_CHECK="${SKIP_JXC_SITE_CHECK:-false}"

JIANGKONG_BASE_DIR="${JIANGKONG_BASE_DIR:-/srv/jiangkong}"
RELEASES_DIR="${RELEASES_DIR:-$JIANGKONG_BASE_DIR/releases}"
SLOTS_DIR="${SLOTS_DIR:-$JIANGKONG_BASE_DIR/slots}"
STATE_DIR="${STATE_DIR:-$JIANGKONG_BASE_DIR/state}"
CURRENT_WEB_LINK="${CURRENT_WEB_LINK:-$JIANGKONG_BASE_DIR/current-web}"
SLOT_ENV_DIR="${SLOT_ENV_DIR:-/etc/jiangkong}"
API_ENV_FILE="${API_ENV_FILE:-/etc/jiangkong/api.env}"
DATABASE_MIGRATION_ENV_FILE="${DATABASE_MIGRATION_ENV_FILE:-/etc/jiangkong/db-migration.env}"
PRE_DEPLOY_BACKUP_DIR="${PRE_DEPLOY_BACKUP_DIR:-/srv/jiangkong-backups/pre-deploy}"
NGINX_UPSTREAM_CONF="${NGINX_UPSTREAM_CONF:-/etc/nginx/conf.d/jiangkong-upstream-active.conf}"
NGINX_SITE_CONF="${NGINX_SITE_CONF:-/etc/nginx/sites-available/jiangkong}"
SLOT_PRIMARY="${SLOT_PRIMARY:-3000}"
SLOT_SECONDARY="${SLOT_SECONDARY:-3001}"
MIN_FREE_DISK_MIB="${MIN_FREE_DISK_MIB:-4096}"
READINESS_TIMEOUT_SEC="${READINESS_TIMEOUT_SEC:-45}"
READINESS_INTERVAL_SEC="${READINESS_INTERVAL_SEC:-1}"
SERVICE_PREFIX="${SERVICE_PREFIX:-jiangkong-api}"
USE_SUDO="${USE_SUDO:-auto}"
PRE_DEPLOY_BACKUP_CMD="${PRE_DEPLOY_BACKUP_CMD:-}"
PRISMA_MIGRATE_CMD="${PRISMA_MIGRATE_CMD:-}"
FORCE_PENDING_MIGRATIONS="${FORCE_PENDING_MIGRATIONS:-auto}"
HOST_PLATFORM_OVERRIDE="${HOST_PLATFORM_OVERRIDE:-}"
HOST_ARCH_OVERRIDE="${HOST_ARCH_OVERRIDE:-}"

usage() {
  cat <<'EOF'
用法: deploy-blue-green.sh --bundle <release.tar.gz> [选项]

选项:
  --bundle <path>             必填：由 package-release-bundle.mjs 生成的发布包路径
  --dry-run                   仅做只读校验与全步骤预演，不修改任何服务/Nginx/数据库
  --worker-handoff <mode>     后台任务接力模式：
                                zero-downtime-promote (默认，0ms停服 + 0ms重复worker + 稳态单槽)
                                standby-only          (仅切流至备用槽且暂停后台worker)
  --skip-migrations           显式跳过 Prisma 迁移检查与执行（仅限确认无表结构变更）
  -h, --help                  显示帮助
EOF
}

log() {
  printf '[deploy-blue-green] %s\n' "$*"
}

err() {
  printf '[deploy-blue-green] ERROR: %s\n' "$*" >&2
}

run_priv() {
  if [[ "$USE_SUDO" == false || "$EUID" -eq 0 ]]; then
    "$@"
  else
    sudo --non-interactive "$@"
  fi
}

sha256_file() {
  local file=$1
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$file" | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$file" | awk '{print $1}'
  else
    err "既未找到 sha256sum 也未找到 shasum，无法校验文件哈希"
    return 1
  fi
}

verify_sha256sums_in_dir() {
  local dir=$1
  local sums_file="$dir/SHA256SUMS"
  if [[ ! -f "$sums_file" ]]; then
    err "发布包缺少 SHA256SUMS 清单: $sums_file"
    return 1
  fi
  if command -v sha256sum >/dev/null 2>&1; then
    (cd "$dir" && sha256sum -c SHA256SUMS >/dev/null)
  elif command -v shasum >/dev/null 2>&1; then
    (cd "$dir" && shasum -a 256 -c SHA256SUMS >/dev/null)
  else
    err "既未找到 sha256sum 也未找到 shasum，无法校验 SHA256SUMS"
    return 1
  fi
}

ensure_dir_mode() {
  local dir_path=$1
  local mode=$2
  [[ -d "$dir_path" ]] && return 0
  local missing=()
  local cur="$dir_path"
  while [[ ! -d "$cur" && "$cur" != "/" && "$cur" != "." ]]; do
    missing+=("$cur")
    cur="$(dirname "$cur")"
  done
  run_priv mkdir -p "$dir_path"
  local idx
  for (( idx=${#missing[@]}-1; idx>=0; idx-- )); do
    run_priv chmod "$mode" "${missing[$idx]}"
  done
}

atomic_symlink() {
  local target=$1
  local link_path=$2
  local parent_dir
  parent_dir="$(dirname "$link_path")"
  ensure_dir_mode "$parent_dir" 0755

  if mv --version >/dev/null 2>&1; then
    local tmp_dir
    tmp_dir="$(run_priv mktemp -d "${parent_dir}/.$(basename "$link_path").tmp.XXXXXX")"
    if ! run_priv ln -s "$target" "$tmp_dir/link" || ! run_priv mv -Tf "$tmp_dir/link" "$link_path"; then
      run_priv rm -rf "$tmp_dir" || true
      return 1
    fi
    run_priv rmdir "$tmp_dir"
  else
    run_priv ln -sfn "$target" "$link_path"
  fi
}

restore_file_atomic() {
  local src_file=$1
  local target_file=$2
  local mode=${3:-0644}
  local tmp_file
  tmp_file="$(run_priv mktemp "${target_file}.restore.XXXXXX")"
  run_priv tee "$tmp_file" >/dev/null < "$src_file"
  run_priv chmod "$mode" "$tmp_file"
  run_priv mv -f "$tmp_file" "$target_file"
}

write_upstream_conf_atomic() {
  local port=$1
  local target_file=$2
  local parent_dir
  parent_dir="$(dirname "$target_file")"
  ensure_dir_mode "$parent_dir" 0755
  local tmp_file
  tmp_file="$(run_priv mktemp "${target_file}.tmp.XXXXXX")"
  run_priv tee "$tmp_file" >/dev/null <<EOF
# Managed atomically by deploy/blue-green/deploy-blue-green.sh
upstream jiangkong_api_active {
    server 127.0.0.1:${port} max_fails=2 fail_timeout=5s;
    keepalive 16;
    keepalive_timeout 3s;
    keepalive_requests 1000;
}
EOF
  run_priv chmod 0644 "$tmp_file"
  run_priv mv -f "$tmp_file" "$target_file"
}

write_slot_env() {
  local slot_port=$1
  local workers_enabled=$2
  local env_file="$SLOT_ENV_DIR/slot-${slot_port}.env"
  ensure_dir_mode "$SLOT_ENV_DIR" 0755
  local tmp_file
  tmp_file="$(run_priv mktemp "${env_file}.tmp.XXXXXX")"
  # systemd.exec(5): EnvironmentFile= overrides Environment=, so slot-%i.env MUST set PORT=%i
  # explicitly to prevent /etc/jiangkong/api.env's PORT=3000 from colliding with standby @3001.
  run_priv tee "$tmp_file" >/dev/null <<EOF
# Managed by deploy/blue-green/deploy-blue-green.sh (slot ${slot_port})
PORT=${slot_port}
BACKGROUND_WORKERS_ENABLED=${workers_enabled}
EOF
  run_priv chmod 0640 "$tmp_file"
  run_priv mv -f "$tmp_file" "$env_file"
}

detect_active_slot() {
  if [[ ! -f "$NGINX_UPSTREAM_CONF" ]]; then
    if [[ "$DRY_RUN" == true ]]; then
      printf '%s' "$SLOT_PRIMARY"
      return 0
    fi
    err "未找到 Nginx 蓝绿上游配置文件: $NGINX_UPSTREAM_CONF"
    return 1
  fi

  local has_primary=false
  local has_secondary=false
  if grep -Eq "127\.0\.0\.1:${SLOT_PRIMARY}([^0-9]|$)" "$NGINX_UPSTREAM_CONF"; then
    has_primary=true
  fi
  if grep -Eq "127\.0\.0\.1:${SLOT_SECONDARY}([^0-9]|$)" "$NGINX_UPSTREAM_CONF"; then
    has_secondary=true
  fi

  if [[ "$has_primary" == true && "$has_secondary" == false ]]; then
    printf '%s' "$SLOT_PRIMARY"
    return 0
  fi
  if [[ "$has_secondary" == true && "$has_primary" == false ]]; then
    printf '%s' "$SLOT_SECONDARY"
    return 0
  fi

  err "无法从 $NGINX_UPSTREAM_CONF 唯一识别当前活跃槽位 (${SLOT_PRIMARY} vs ${SLOT_SECONDARY})"
  return 1
}

verify_jxc_erp_preserved() {
  if [[ "$SKIP_JXC_SITE_CHECK" == true ]]; then
    return 0
  fi
  if [[ ! -f "$NGINX_SITE_CONF" ]]; then
    err "未找到 Nginx 站点配置 ($NGINX_SITE_CONF)，无法确认同机 jxc-erp (/jxc/) 安全红线"
    return 1
  fi
  if ! grep -Fq "127.0.0.1:18732" "$NGINX_SITE_CONF"; then
    err "Nginx 站点配置缺少同机 jxc-erp 上游 127.0.0.1:18732，已中止以防误伤 jxc-erp"
    return 1
  fi
  if ! grep -Fq "/jxc/" "$NGINX_SITE_CONF"; then
    err "Nginx 站点配置缺少 /jxc/ 路由，已中止以防误伤 jxc-erp"
    return 1
  fi
  if ! grep -Fq "/jxc/api/v1/sso/callback" "$NGINX_SITE_CONF"; then
    err "Nginx 站点配置缺少 /jxc/api/v1/sso/callback 路由，已中止以防误伤 jxc-erp"
    return 1
  fi
  return 0
}

check_free_disk_mib() {
  local probe_path="$JIANGKONG_BASE_DIR"
  while [[ ! -d "$probe_path" && "$probe_path" != "/" ]]; do
    probe_path="$(dirname "$probe_path")"
  done
  local avail_kib
  avail_kib="$(df -Pk "$probe_path" | awk 'NR==2 {print $4}')"
  if [[ ! "$avail_kib" =~ ^[0-9]+$ ]]; then
    err "无法解析磁盘可用空间 (path=$probe_path)"
    return 1
  fi
  local avail_mib=$((avail_kib / 1024))
  if (( avail_mib < MIN_FREE_DISK_MIB )); then
    err "磁盘可用空间不足: ${avail_mib} MiB < ${MIN_FREE_DISK_MIB} MiB (path=$probe_path)"
    return 1
  fi
  printf '%s' "$avail_mib"
}

poll_readiness() {
  local port=$1
  local url="http://127.0.0.1:${port}/health/readiness"
  local elapsed=0
  while (( elapsed < READINESS_TIMEOUT_SEC )); do
    local code="000"
    code="$(curl --silent --output /dev/null --write-out '%{http_code}' --max-time 3 "$url" || true)"
    if [[ "$code" == "200" ]]; then
      log "槽位 ${port} 就绪检查通过: HTTP 200 ($url)"
      return 0
    fi
    sleep "$READINESS_INTERVAL_SEC"
    elapsed=$((elapsed + READINESS_INTERVAL_SEC))
  done
  err "槽位 ${port} 在 ${READINESS_TIMEOUT_SEC}s 内未返回 200 OK ($url)"
  return 1
}

run_nginx_test() {
  run_priv nginx -t
}

reload_nginx() {
  if command -v systemctl >/dev/null 2>&1; then
    run_priv systemctl reload nginx
  else
    run_priv nginx -s reload
  fi
}

service_start() {
  local port=$1
  run_priv systemctl start "${SERVICE_PREFIX}@${port}.service"
}

service_stop() {
  local port=$1
  run_priv systemctl stop "${SERVICE_PREFIX}@${port}.service"
}

detect_pending_migrations() {
  local release_dir=$1
  if [[ "$SKIP_MIGRATIONS" == true ]]; then
    printf 'false'
    return 0
  fi
  if [[ "$FORCE_PENDING_MIGRATIONS" == true ]]; then
    printf 'true'
    return 0
  fi
  if [[ "$FORCE_PENDING_MIGRATIONS" == false ]]; then
    printf 'false'
    return 0
  fi

  local prisma_schema="$release_dir/api/prisma/schema.prisma"
  if [[ ! -f "$prisma_schema" ]]; then
    printf 'false'
    return 0
  fi

  # In dry-run, compare current-release.json vs release-manifest.json without invoking run_priv
  if [[ "$DRY_RUN" == true ]]; then
    if [[ -f "$STATE_DIR/current-release.json" ]]; then
      local current_count target_count
      current_count="$(node -e 'const fs=require("fs");const j=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));console.log(j.migrationCount??"");' "$STATE_DIR/current-release.json" 2>/dev/null || true)"
      target_count="$(node -e 'const fs=require("fs");const j=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));console.log(j.migrationCount??"");' "$release_dir/release-manifest.json" 2>/dev/null || true)"
      if [[ -n "$current_count" && -n "$target_count" && "$current_count" != "$target_count" ]]; then
        printf 'true'
        return 0
      fi
    fi
    printf 'false'
    return 0
  fi

  # In non-privileged test sandboxes without root-readable db-migration.env, fall back to manifest comparison
  if ! run_priv test -f "$DATABASE_MIGRATION_ENV_FILE" 2>/dev/null; then
    if [[ -f "$STATE_DIR/current-release.json" ]]; then
      local current_count target_count
      current_count="$(node -e 'const fs=require("fs");const j=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));console.log(j.migrationCount??"");' "$STATE_DIR/current-release.json" 2>/dev/null || true)"
      target_count="$(node -e 'const fs=require("fs");const j=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));console.log(j.migrationCount??"");' "$release_dir/release-manifest.json" 2>/dev/null || true)"
      if [[ -n "$current_count" && -n "$target_count" && "$current_count" != "$target_count" ]]; then
        printf 'true'
        return 0
      fi
    fi
    printf 'false'
    return 0
  fi

  local libpq_helper="$release_dir/scripts/ops/private-libpq-service.mjs"
  if [[ ! -f "$libpq_helper" ]]; then
    err "发布包缺少 private-libpq-service.mjs，无法安全连接数据库核对迁移状态"
    return 1
  fi

  # Query applied migration count inside privileged context using private PGSERVICEFILE (never ps argv!)
  local applied_count target_count
  applied_count="$(
    run_priv bash -s -- "$DATABASE_MIGRATION_ENV_FILE" "$libpq_helper" <<'PRIV_CHECK'
set -euo pipefail
umask 077
env_file=$1
libpq_helper=$2
db_url="$(node - "$env_file" <<'NODE'
const { readFileSync } = require("node:fs");
const lines = readFileSync(process.argv[2], "utf8").split(/\r?\n/u);
let found = "";
for (const raw of lines) {
  const m = /^\s*(?:export\s+)?DATABASE_MIGRATION_URL\s*=\s*(.+)$/u.exec(raw);
  if (!m) continue;
  let val = m[1].trim();
  if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
    val = val.slice(1, -1);
  }
  found = val;
}
if (!found) process.exit(1);
const u = new URL(found);
for (const k of ["schema","connection_limit","pool_timeout","socket_timeout","pgbouncer","statement_cache_size","sslaccept"]) {
  u.searchParams.delete(k);
}
process.stdout.write(u.toString());
NODE
)"
conn_dir="$(printf '%s' "$db_url" | env -u PGPASSWORD -u PGDATABASE node "$libpq_helper")"
trap 'rm -rf -- "$conn_dir"' EXIT
env -u PGPASSWORD -u PGDATABASE PGSERVICEFILE="$conn_dir/service.conf" \
  psql --no-password --tuples-only --no-align --dbname=service=jgzg_backup \
  --command 'SELECT COUNT(*) FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL;' \
  | tr -d '[:space:]'
PRIV_CHECK
  )"
  target_count="$(find "$release_dir/api/prisma/migrations" -mindepth 2 -maxdepth 2 -type f -name migration.sql | wc -l | tr -d '[:space:]')"
  if [[ ! "$applied_count" =~ ^[0-9]+$ || ! "$target_count" =~ ^[0-9]+$ ]]; then
    err "无法比较线上已执行迁移数 (${applied_count}) 与发布包迁移数 (${target_count})"
    return 1
  fi
  if (( target_count > applied_count )); then
    printf 'true'
  else
    printf 'false'
  fi
}

run_pre_deploy_snapshot() {
  local release_id=$1
  local release_dir=$2
  if [[ -n "$PRE_DEPLOY_BACKUP_CMD" ]]; then
    log "执行自定义部署前备份钩子: $PRE_DEPLOY_BACKUP_CMD"
    "$PRE_DEPLOY_BACKUP_CMD" "$release_id" "$PRE_DEPLOY_BACKUP_DIR"
    return 0
  fi
  local libpq_helper="$release_dir/scripts/ops/private-libpq-service.mjs"
  if [[ ! -f "$libpq_helper" ]]; then
    err "发布包缺少 private-libpq-service.mjs，中止部署前 pg_dump 安全快照"
    return 1
  fi
  log "正在生成迁移前 pg_dump 安全快照 (目录: $PRE_DEPLOY_BACKUP_DIR)"
  run_priv bash -s -- "$DATABASE_MIGRATION_ENV_FILE" "$libpq_helper" "$PRE_DEPLOY_BACKUP_DIR" "$release_id" <<'PRIV_DUMP'
set -euo pipefail
umask 077
env_file=$1
libpq_helper=$2
backup_dir=$3
release_id=$4
if [[ ! -r "$env_file" ]]; then
  echo "DATABASE_MIGRATION_ENV_FILE is not readable: $env_file" >&2
  exit 1
fi
mkdir -p "$backup_dir"
chmod 0700 "$backup_dir"
dump_file="$backup_dir/pre-deploy-${release_id}-$(date -u +%Y%m%dT%H%M%SZ).dump"
db_url="$(node - "$env_file" <<'NODE'
const { readFileSync } = require("node:fs");
const lines = readFileSync(process.argv[2], "utf8").split(/\r?\n/u);
let found = "";
for (const raw of lines) {
  const m = /^\s*(?:export\s+)?DATABASE_MIGRATION_URL\s*=\s*(.+)$/u.exec(raw);
  if (!m) continue;
  let val = m[1].trim();
  if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
    val = val.slice(1, -1);
  }
  found = val;
}
if (!found) process.exit(1);
const u = new URL(found);
for (const k of ["schema","connection_limit","pool_timeout","socket_timeout","pgbouncer","statement_cache_size","sslaccept"]) {
  u.searchParams.delete(k);
}
process.stdout.write(u.toString());
NODE
)"
conn_dir="$(printf '%s' "$db_url" | env -u PGPASSWORD -u PGDATABASE node "$libpq_helper")"
trap 'rm -rf -- "$conn_dir"' EXIT
env -u PGPASSWORD -u PGDATABASE PGSERVICEFILE="$conn_dir/service.conf" \
  pg_dump --no-password --format=custom --no-owner --no-privileges \
  --dbname=service=jgzg_backup --file="$dump_file"
if command -v sha256sum >/dev/null 2>&1; then
  digest="$(sha256sum "$dump_file" | awk '{print $1}')"
else
  digest="$(shasum -a 256 "$dump_file" | awk '{print $1}')"
fi
printf '%s  %s\n' "$digest" "$(basename "$dump_file")" > "${dump_file}.sha256"
chmod 0600 "$dump_file" "${dump_file}.sha256"
printf '[deploy-blue-green] 部署前快照完成: %s (SHA-256: %s)\n' "$dump_file" "$digest"
PRIV_DUMP
}

run_release_migrations() {
  local release_dir=$1
  if [[ -n "$PRISMA_MIGRATE_CMD" ]]; then
    log "执行自定义迁移钩子: $PRISMA_MIGRATE_CMD"
    "$PRISMA_MIGRATE_CMD" "$release_dir"
    return 0
  fi
  local prisma_bin="${PRISMA_CLI_BIN:-}"
  if [[ -z "$prisma_bin" ]]; then
    if [[ -x "$release_dir/api/node_modules/.bin/prisma" ]]; then
      prisma_bin="$release_dir/api/node_modules/.bin/prisma"
    elif [[ -x "/opt/jiangkong/services/api/node_modules/.bin/prisma" ]]; then
      prisma_bin="/opt/jiangkong/services/api/node_modules/.bin/prisma"
    elif command -v prisma >/dev/null 2>&1; then
      prisma_bin="$(command -v prisma)"
    else
      err "未找到 prisma CLI（可通过 PRISMA_CLI_BIN 指定）"
      return 1
    fi
  fi

  log "执行 prisma migrate deploy 与顺序运行角色授权 (schema=$release_dir/api/prisma/schema.prisma)"
  run_priv bash -s -- "$DATABASE_MIGRATION_ENV_FILE" "$API_ENV_FILE" "$release_dir" "$prisma_bin" <<'PRIV_MIGRATE'
set -euo pipefail
umask 077
migration_env_file=$1
api_env_file=$2
release_dir=$3
prisma_bin=$4

read_env_key() {
  node - "$1" "$2" <<'NODE'
const { readFileSync } = require("node:fs");
const [file, key] = process.argv.slice(2);
const lines = readFileSync(file, "utf8").split(/\r?\n/u);
let value = "";
let count = 0;
const re = new RegExp(`^\\s*(?:export\\s+)?${key}\\s*=\\s*(.+)$`, "u");
for (const raw of lines) {
  const m = re.exec(raw);
  if (!m) continue;
  count += 1;
  let val = m[1].trim();
  if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
    val = val.slice(1, -1);
  }
  value = val;
}
if (count !== 1 || !value) process.exit(1);
process.stdout.write(value);
NODE
}

if [[ ! -r "$migration_env_file" ]]; then
  echo "DATABASE_MIGRATION_ENV_FILE is not readable: $migration_env_file" >&2
  exit 1
fi
db_url="$(read_env_key "$migration_env_file" "DATABASE_MIGRATION_URL")"
DATABASE_URL="$db_url" "$prisma_bin" migrate deploy --schema="$release_dir/api/prisma/schema.prisma"

if [[ -r "$api_env_file" && -x "$release_dir/scripts/ops/operating-ledger-owner-psql.sh" ]]; then
  runtime_role="$(read_env_key "$api_env_file" "OPERATING_LEDGER_RUNTIME_ROLE" || true)"
  if [[ -n "$runtime_role" ]]; then
    # Exact grant order matching scripts/ops/deploy-production-server.sh:247-264:
    # 1) employee-onboarding, 2) general-procurement, 3) contract-bank-verification,
    # 4) grant-project-participating-company-fence-runtime-role.sh,
    # 5) operating-ledger-v2-runtime-grants.sql, 6) verify-operating-ledger-runtime-role.sh
    for grant_sql in \
      employee-onboarding-runtime-grants.sql \
      general-procurement-runtime-grants.sql \
      contract-bank-verification-runtime-grants.sql; do
      if [[ -f "$release_dir/api/prisma/$grant_sql" ]]; then
        DATABASE_OWNER_URL="$db_url" OPERATING_LEDGER_RUNTIME_ROLE="$runtime_role" \
          "$release_dir/scripts/ops/operating-ledger-owner-psql.sh" --set=ON_ERROR_STOP=1 \
          --file="$release_dir/api/prisma/$grant_sql"
      fi
    done
    if [[ -x "$release_dir/scripts/ops/grant-project-participating-company-fence-runtime-role.sh" ]]; then
      DATABASE_OWNER_URL="$db_url" OPERATING_LEDGER_RUNTIME_ROLE="$runtime_role" \
        ALLOW_PROJECT_PARTICIPANT_FENCE_ROLE_GRANT=true \
        "$release_dir/scripts/ops/grant-project-participating-company-fence-runtime-role.sh"
    fi
    if [[ -f "$release_dir/api/prisma/operating-ledger-v2-runtime-grants.sql" ]]; then
      DATABASE_OWNER_URL="$db_url" OPERATING_LEDGER_RUNTIME_ROLE="$runtime_role" \
        "$release_dir/scripts/ops/operating-ledger-owner-psql.sh" --set=ON_ERROR_STOP=1 \
        --file="$release_dir/api/prisma/operating-ledger-v2-runtime-grants.sql"
    fi
    if [[ -x "$release_dir/scripts/ops/verify-operating-ledger-runtime-role.sh" ]]; then
      DATABASE_OWNER_URL="$db_url" OPERATING_LEDGER_RUNTIME_ROLE="$runtime_role" \
        "$release_dir/scripts/ops/verify-operating-ledger-runtime-role.sh"
    fi
  fi
fi
PRIV_MIGRATE
}

write_release_state() {
  local release_id=$1
  local git_sha=$2
  local migration_count=$3
  local migrations_applied=$4
  local active_slot=$5
  local release_dir=$6
  local deployed_at
  deployed_at="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

  ensure_dir_mode "$STATE_DIR" 0755
  if [[ -f "$STATE_DIR/current-release.json" ]]; then
    run_priv cp -f "$STATE_DIR/current-release.json" "$STATE_DIR/previous-release.json"
    run_priv chmod 0644 "$STATE_DIR/previous-release.json"
  fi

  local tmp_state
  tmp_state="$(run_priv mktemp "$STATE_DIR/current-release.json.tmp.XXXXXX")"
  run_priv tee "$tmp_state" >/dev/null <<EOF
{
  "schemaVersion": 1,
  "releaseId": "${release_id}",
  "gitSha": "${git_sha}",
  "migrationCount": ${migration_count},
  "migrationsApplied": ${migrations_applied},
  "activeSlot": ${active_slot},
  "releaseDir": "${release_dir}",
  "workerHandoffMode": "${WORKER_HANDOFF_MODE}",
  "deployedAt": "${deployed_at}"
}
EOF
  run_priv chmod 0644 "$tmp_state"
  run_priv mv -f "$tmp_state" "$STATE_DIR/current-release.json"
  printf '{"event":"deploy","releaseId":"%s","gitSha":"%s","migrationsApplied":%s,"activeSlot":%s,"deployedAt":"%s"}\n' \
    "$release_id" "$git_sha" "$migrations_applied" "$active_slot" "$deployed_at" \
    | run_priv tee -a "$STATE_DIR/deploy-history.jsonl" >/dev/null
  run_priv chmod 0644 "$STATE_DIR/deploy-history.jsonl"
}

# --- Parse arguments ---------------------------------------------------------
while (( $# > 0 )); do
  case "$1" in
    --bundle)
      if (( $# < 2 )); then err "--bundle 缺少路径参数"; exit 2; fi
      BUNDLE_PATH=$2
      shift 2
      ;;
    --dry-run)
      DRY_RUN=true
      shift
      ;;
    --worker-handoff)
      if (( $# < 2 )); then err "--worker-handoff 缺少模式参数"; exit 2; fi
      WORKER_HANDOFF_MODE=$2
      shift 2
      ;;
    --skip-migrations)
      SKIP_MIGRATIONS=true
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      err "未知参数: $1"
      usage >&2
      exit 2
      ;;
  esac
done

case "$WORKER_HANDOFF_MODE" in
  zero-downtime-promote | standby-only) ;;
  *)
    err "不支持的 --worker-handoff 模式: $WORKER_HANDOFF_MODE"
    exit 2
    ;;
esac

if [[ -z "$BUNDLE_PATH" ]]; then
  err "必须通过 --bundle 指定发布包路径"
  exit 2
fi
if [[ -L "$BUNDLE_PATH" || ! -f "$BUNDLE_PATH" || ! -r "$BUNDLE_PATH" ]]; then
  err "发布包不存在、为符号链接或不可读: $BUNDLE_PATH"
  exit 1
fi

# --- Step 1: Bundle verification, disk space, active slot & jxc-erp guard ----
bundle_sha_file="${BUNDLE_PATH}.sha256"
if [[ -L "$bundle_sha_file" || ! -f "$bundle_sha_file" || ! -r "$bundle_sha_file" ]]; then
  err "缺少有效的外部发布包校验文件: ${bundle_sha_file}（已拒绝解压）"
  exit 1
fi
expected_bundle_sha="$(awk '{print $1}' "$bundle_sha_file" | tr '[:upper:]' '[:lower:]')"
if [[ ! "$expected_bundle_sha" =~ ^[0-9a-f]{64}$ ]]; then
  err "外部 .sha256 文件格式无效: $bundle_sha_file"
  exit 1
fi
actual_bundle_sha="$(sha256_file "$BUNDLE_PATH" | tr '[:upper:]' '[:lower:]')"
if [[ "$expected_bundle_sha" != "$actual_bundle_sha" ]]; then
  err "发布包外部 .sha256 校验失败: expected=${expected_bundle_sha}, actual=${actual_bundle_sha}"
  exit 1
fi
log "外部发布包 SHA-256 校验通过: ${actual_bundle_sha}"

free_disk_mib="$(check_free_disk_mib)"
log "磁盘空间校验通过: 可用 ${free_disk_mib} MiB >= ${MIN_FREE_DISK_MIB} MiB"

verify_jxc_erp_preserved
log "同机 jxc-erp 保护红线校验通过 (/jxc/ & /jxc/api/v1/sso/callback -> 127.0.0.1:18732)"

active_slot="$(detect_active_slot)"
if [[ "$active_slot" == "$SLOT_PRIMARY" ]]; then
  standby_slot="$SLOT_SECONDARY"
else
  standby_slot="$SLOT_PRIMARY"
fi
log "槽位识别完成: active=${active_slot}, standby=${standby_slot}"

staging_dir="$(mktemp -d "${TMPDIR:-/tmp}/jiangkong-bg-stage.XXXXXX")"
cleanup_staging() {
  if [[ -n "${staging_dir:-}" && -d "$staging_dir" ]]; then
    chmod -R u+w "$staging_dir" 2>/dev/null || true
    rm -rf "$staging_dir"
  fi
}
trap cleanup_staging EXIT

(umask 022 && tar -xzf "$BUNDLE_PATH" -C "$staging_dir")
if [[ ! -d "$staging_dir/release" ]]; then
  err "发布包内部缺少顶层 release/ 目录"
  exit 1
fi

verify_sha256sums_in_dir "$staging_dir/release"
log "发布包内部 SHA256SUMS 逐文件校验通过"

if [[ ! -f "$staging_dir/release/release-manifest.json" || ! -f "$staging_dir/release/api/dist/main.js" || ! -f "$staging_dir/release/web-admin/dist/index.html" ]]; then
  err "发布包缺少必要产物 (release-manifest.json / api/dist/main.js / web-admin/dist/index.html)"
  exit 1
fi

manifest_meta="$(node - "$staging_dir/release/release-manifest.json" <<'NODE'
const { readFileSync } = require("node:fs");
const m = JSON.parse(readFileSync(process.argv[2], "utf8"));
if (!m.releaseId || !m.gitSha || typeof m.migrationCount !== "number") {
  process.exit(1);
}
process.stdout.write([
  m.releaseId,
  m.gitSha,
  String(m.migrationCount),
  m.platform || "",
  m.arch || ""
].join("\t"));
NODE
)" || {
  err "release-manifest.json 缺少 releaseId / gitSha / migrationCount"
  exit 1
}
IFS=$'\t' read -r release_id git_sha migration_count manifest_platform manifest_arch <<< "$manifest_meta"
if [[ ! "$release_id" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$ ]]; then
  err "release-manifest.json 中的 releaseId 非法: $release_id"
  exit 1
fi

# Verify target platform/arch match (native sharp & Prisma Query Engine are OS/arch-specific)
host_platform="${HOST_PLATFORM_OVERRIDE:-$(node -e 'process.stdout.write(process.platform)')}"
host_arch="${HOST_ARCH_OVERRIDE:-$(node -e 'process.stdout.write(process.arch)')}"
if [[ -n "$manifest_platform" && "$manifest_platform" != "$host_platform" ]] ||
   [[ -n "$manifest_arch" && "$manifest_arch" != "$host_arch" ]]; then
  err "发布包平台 (${manifest_platform}/${manifest_arch}) 与当前主机 (${host_platform}/${host_arch}) 不匹配；生产包须在同构 Linux x64 脱机构建"
  exit 1
fi

target_release_dir="$RELEASES_DIR/$release_id"

if [[ "$DRY_RUN" == true ]]; then
  pending_migrations="$(detect_pending_migrations "$staging_dir/release")"
  log "发布元数据 (DRY-RUN): releaseId=${release_id}, gitSha=${git_sha}, platform=${manifest_platform:-unspecified}/${manifest_arch:-unspecified}, migrations=${migration_count}, pendingMigrations=${pending_migrations}"
  cat <<EOF
[deploy-blue-green] DRY-RUN 预演通过（未修改任何生产状态）:
  1. 发布包校验      : PASS (${BUNDLE_PATH}, releaseId=${release_id}, sha=${git_sha}, host=${host_platform}/${host_arch})
  2. 磁盘与共存检查  : PASS (可用 ${free_disk_mib} MiB >= ${MIN_FREE_DISK_MIB} MiB; jxc-erp 127.0.0.1:18732 保留)
  3. 不可变落盘路径  : ${target_release_dir} (chmod -R a-w)
  4. 数据库迁移计划  : pendingMigrations=${pending_migrations} (如有迁移，先 pg_dump 快照再 prisma migrate deploy)
  5. 备用槽冷启动    : ${SERVICE_PREFIX}@${standby_slot}.service (PORT=${standby_slot}, BACKGROUND_WORKERS_ENABLED=false, 轮询 /health/readiness <= ${READINESS_TIMEOUT_SEC}s)
  6. 0ms 原子切流    : 更新 ${NGINX_UPSTREAM_CONF} -> 127.0.0.1:${standby_slot} + 切换 ${CURRENT_WEB_LINK} -> ${target_release_dir}/web-admin -> nginx -t -> reload
  7. 旧槽优雅排空    : 停止 ${SERVICE_PREFIX}@${active_slot}.service (触发 #660 503 draining 并等待在途请求完成)
  8. 后台任务接力    : mode=${WORKER_HANDOFF_MODE} (零重叠：先确认旧槽退出，再以 PORT=${active_slot} & BACKGROUND_WORKERS_ENABLED=true 启动 ${SERVICE_PREFIX}@${active_slot}.service 并 0ms 回切)
EOF
  exit 0
fi

# --- Step 2: Materialize immutable release directory -------------------------
ensure_dir_mode "$RELEASES_DIR" 0755
ensure_dir_mode "$SLOTS_DIR" 0755
ensure_dir_mode "$STATE_DIR" 0755
if [[ -e "$target_release_dir" ]]; then
  err "目标发布目录已存在（禁止覆盖不可变发布目录）: $target_release_dir"
  exit 1
fi
run_priv mv "$staging_dir/release" "$target_release_dir"
if [[ "$EUID" -eq 0 || "$USE_SUDO" != false ]]; then
  run_priv chown -R root:root "$target_release_dir"
fi
run_priv chmod -R a+rX "$target_release_dir"
run_priv chmod -R a-w "$target_release_dir"
log "已落盘不可变发布目录: $target_release_dir"

# --- Step 3: Pre-deploy backup & migrations from immutable release_dir -------
pending_migrations="$(detect_pending_migrations "$target_release_dir")"
log "发布元数据: releaseId=${release_id}, gitSha=${git_sha}, platform=${manifest_platform:-unspecified}/${manifest_arch:-unspecified}, migrations=${migration_count}, pendingMigrations=${pending_migrations}"
migrations_applied=false
if [[ "$pending_migrations" == true ]]; then
  run_pre_deploy_snapshot "$release_id" "$target_release_dir"
  run_release_migrations "$target_release_dir"
  migrations_applied=true
  log "数据库迁移执行完成 (migrationsApplied=true)"
else
  log "无待执行 Prisma 迁移，跳过迁移步骤"
fi

# --- Step 4: Start standby slot with PORT=<standby> & WORKERS=false ----------
prev_standby_target=""
if [[ -L "$SLOTS_DIR/$standby_slot" ]]; then
  prev_standby_target="$(readlink "$SLOTS_DIR/$standby_slot")"
fi

restore_standby_slot_link() {
  if [[ -n "$prev_standby_target" ]]; then
    atomic_symlink "$prev_standby_target" "$SLOTS_DIR/$standby_slot" || true
  else
    run_priv rm -f "$SLOTS_DIR/$standby_slot" || true
  fi
}

atomic_symlink "$target_release_dir" "$SLOTS_DIR/$standby_slot"
write_slot_env "$standby_slot" "false"

log "启动备用槽 ${SERVICE_PREFIX}@${standby_slot}.service (PORT=${standby_slot}, BACKGROUND_WORKERS_ENABLED=false)"
service_start "$standby_slot"

if ! poll_readiness "$standby_slot"; then
  err "备用槽 ${standby_slot} 未通过就绪检查，立即停止备用槽并保持线上流量零受影响"
  service_stop "$standby_slot" || true
  restore_standby_slot_link
  exit 1
fi

# --- Step 5: Atomic Nginx upstream + web symlink cutover (0ms) ---------------
upstream_backup="$staging_dir/upstream.prev.conf"
cp -f "$NGINX_UPSTREAM_CONF" "$upstream_backup"
prev_web_target=""
if [[ -L "$CURRENT_WEB_LINK" ]]; then
  prev_web_target="$(readlink "$CURRENT_WEB_LINK")"
fi

revert_cutover() {
  err "切流校验或重载失败，正在原子回退 Nginx 上游、静态资源软链与备用槽软链..."
  restore_file_atomic "$upstream_backup" "$NGINX_UPSTREAM_CONF" 0644 || true
  if [[ -n "$prev_web_target" ]]; then
    atomic_symlink "$prev_web_target" "$CURRENT_WEB_LINK" || true
  fi
  service_stop "$standby_slot" || true
  restore_standby_slot_link
}

write_upstream_conf_atomic "$standby_slot" "$NGINX_UPSTREAM_CONF"
atomic_symlink "$target_release_dir/web-admin" "$CURRENT_WEB_LINK"

if ! verify_jxc_erp_preserved || ! run_nginx_test || ! reload_nginx; then
  revert_cutover
  run_nginx_test || true
  exit 1
fi

log "阶段一 0ms 切流完成: Nginx -> 127.0.0.1:${standby_slot} + ${CURRENT_WEB_LINK} -> ${target_release_dir}/web-admin"

# --- Step 6: Gracefully drain old slot, then zero-downtime worker promotion --
log "优雅停止旧活跃槽 ${SERVICE_PREFIX}@${active_slot}.service (503 draining)..."
service_stop "$active_slot"
log "旧活跃槽 ${active_slot} 已完全退出，旧后台任务归零"

final_active_slot="$standby_slot"
if [[ "$WORKER_HANDOFF_MODE" == "zero-downtime-promote" ]]; then
  log "启动后台任务接力：指向 ${active_slot} -> ${target_release_dir} (PORT=${active_slot}, BACKGROUND_WORKERS_ENABLED=true)"
  atomic_symlink "$target_release_dir" "$SLOTS_DIR/$active_slot"
  write_slot_env "$active_slot" "true"
  service_start "$active_slot"

  if ! poll_readiness "$active_slot"; then
    err "主槽 ${active_slot} 后台接力启动失败！线上流量仍由备用槽 ${standby_slot} 健康承载（后台 worker 暂关闭），请人工排查"
    service_stop "$active_slot" || true
    write_release_state "$release_id" "$git_sha" "$migration_count" "$migrations_applied" "$standby_slot" "$target_release_dir"
    exit 1
  fi

  standby_upstream_backup="$staging_dir/upstream.standby.conf"
  cp -f "$NGINX_UPSTREAM_CONF" "$standby_upstream_backup"
  write_upstream_conf_atomic "$active_slot" "$NGINX_UPSTREAM_CONF"
  if ! verify_jxc_erp_preserved || ! run_nginx_test || ! reload_nginx; then
    err "主槽回切 nginx -t 或 reload 失败，原子还原上游至备用槽 ${standby_slot} 并更新真实状态文件"
    restore_file_atomic "$standby_upstream_backup" "$NGINX_UPSTREAM_CONF" 0644 || true
    service_stop "$active_slot" || true
    write_release_state "$release_id" "$git_sha" "$migration_count" "$migrations_applied" "$standby_slot" "$target_release_dir"
    exit 1
  fi

  log "阶段二 0ms 回切完成: Nginx -> 127.0.0.1:${active_slot} (PORT=${active_slot}, BACKGROUND_WORKERS_ENABLED=true)"
  service_stop "$standby_slot"
  log "备用槽 ${standby_slot} 已平滑停止，稳态恢复为单槽常驻"
  final_active_slot="$active_slot"
else
  log "standby-only 模式：当前由槽位 ${standby_slot} 承接流量，BACKGROUND_WORKERS_ENABLED=false"
fi

write_release_state "$release_id" "$git_sha" "$migration_count" "$migrations_applied" "$final_active_slot" "$target_release_dir"
log "蓝绿部署成功完成: releaseId=${release_id}, activeSlot=${final_active_slot}, migrationsApplied=${migrations_applied}"
