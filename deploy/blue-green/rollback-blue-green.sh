#!/usr/bin/env bash
# =============================================================================
# JiangKong 1-Command Instant Blue-Green Rollback Script (Issue #664 / Wave 3B)
#
# Performs a true 0ms rollback to the previous immutable release directory:
#   - Verifies target release integrity (api/dist/main.js, web-admin/dist/index.html,
#     SHA256SUMS if present) and co-hosted jxc-erp preservation in Nginx.
#   - Checks whether the current release applied forward-only Prisma migrations:
#     prints a clear warning and requires --allow-post-migration-rollback if
#     crossing a migration boundary (never modifies _prisma_migrations).
#   - Uses the exact same zero-downtime Blue-Green standby bridge (setting BOTH
#     PORT=<slot> and BACKGROUND_WORKERS_ENABLED=<bool> in slot-%i.env) to cut
#     traffic back cleanly with 0ms HTTP interruption and 0ms duplicate workers,
#     with atomic revert on any nginx -t or reload failure.
# =============================================================================
set -euo pipefail

DRY_RUN=false
TARGET_RELEASE=""
ALLOW_POST_MIGRATION_ROLLBACK=false
SKIP_JXC_SITE_CHECK="${SKIP_JXC_SITE_CHECK:-false}"

JIANGKONG_BASE_DIR="${JIANGKONG_BASE_DIR:-/srv/jiangkong}"
RELEASES_DIR="${RELEASES_DIR:-$JIANGKONG_BASE_DIR/releases}"
SLOTS_DIR="${SLOTS_DIR:-$JIANGKONG_BASE_DIR/slots}"
STATE_DIR="${STATE_DIR:-$JIANGKONG_BASE_DIR/state}"
CURRENT_WEB_LINK="${CURRENT_WEB_LINK:-$JIANGKONG_BASE_DIR/current-web}"
SLOT_ENV_DIR="${SLOT_ENV_DIR:-/etc/jiangkong}"
NGINX_UPSTREAM_CONF="${NGINX_UPSTREAM_CONF:-/etc/nginx/conf.d/jiangkong-upstream-active.conf}"
NGINX_SITE_CONF="${NGINX_SITE_CONF:-/etc/nginx/sites-available/jiangkong}"
SLOT_PRIMARY="${SLOT_PRIMARY:-3000}"
SLOT_SECONDARY="${SLOT_SECONDARY:-3001}"
READINESS_TIMEOUT_SEC="${READINESS_TIMEOUT_SEC:-45}"
READINESS_INTERVAL_SEC="${READINESS_INTERVAL_SEC:-1}"
SERVICE_PREFIX="${SERVICE_PREFIX:-jiangkong-api}"
USE_SUDO="${USE_SUDO:-auto}"

usage() {
  cat <<'EOF'
用法: rollback-blue-green.sh [选项]

选项:
  --dry-run                          仅做只读校验与回滚预演，不修改任何线上状态
  --target-release <id-or-path>      指定要回滚的目标版本（默认读取 previous-release.json）
  --allow-post-migration-rollback    当前版本含 Prisma 迁移时，显式确认已核对向后兼容并允许仅回滚应用代码
  -h, --help                         显示帮助
EOF
}

log() {
  printf '[rollback-blue-green] %s\n' "$*"
}

warn() {
  printf '[rollback-blue-green] WARNING: %s\n' "$*" >&2
}

err() {
  printf '[rollback-blue-green] ERROR: %s\n' "$*" >&2
}

run_priv() {
  if [[ "$USE_SUDO" == false || "$EUID" -eq 0 ]]; then
    "$@"
  else
    sudo --non-interactive "$@"
  fi
}

verify_sha256sums_if_present() {
  local dir=$1
  if [[ ! -f "$dir/SHA256SUMS" ]]; then
    return 0
  fi
  if command -v sha256sum >/dev/null 2>&1; then
    (cd "$dir" && sha256sum -c SHA256SUMS >/dev/null)
  elif command -v shasum >/dev/null 2>&1; then
    (cd "$dir" && shasum -a 256 -c SHA256SUMS >/dev/null)
  else
    err "既未找到 sha256sum 也未找到 shasum，无法校验目标版本 SHA256SUMS"
    return 1
  fi
}

atomic_symlink() {
  local target=$1
  local link_path=$2
  local parent_dir
  parent_dir="$(dirname "$link_path")"
  run_priv mkdir -p "$parent_dir"

  if mv --version >/dev/null 2>&1; then
    local tmp_link="${link_path}.tmp.$$"
    run_priv rm -f "$tmp_link"
    run_priv ln -s "$target" "$tmp_link"
    run_priv mv -Tf "$tmp_link" "$link_path"
  else
    run_priv ln -sfn "$target" "$link_path"
  fi
}

restore_file_atomic() {
  local src_file=$1
  local target_file=$2
  local mode=${3:-0644}
  local tmp_file="${target_file}.restore.$$"
  run_priv tee "$tmp_file" >/dev/null < "$src_file"
  run_priv chmod "$mode" "$tmp_file"
  run_priv mv -f "$tmp_file" "$target_file"
}

write_upstream_conf_atomic() {
  local port=$1
  local target_file=$2
  local parent_dir
  parent_dir="$(dirname "$target_file")"
  run_priv mkdir -p "$parent_dir"
  local tmp_file="${target_file}.tmp.$$"
  run_priv tee "$tmp_file" >/dev/null <<EOF
# Managed atomically by deploy/blue-green/rollback-blue-green.sh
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
  run_priv mkdir -p "$SLOT_ENV_DIR"
  local tmp_file="${env_file}.tmp.$$"
  run_priv tee "$tmp_file" >/dev/null <<EOF
# Managed by deploy/blue-green/rollback-blue-green.sh (slot ${slot_port})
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
    err "未找到 Nginx 站点配置 ($NGINX_SITE_CONF)，无法确认同机 jxc-erp 安全红线"
    return 1
  fi
  if ! grep -Fq "127.0.0.1:18732" "$NGINX_SITE_CONF" ||
     ! grep -Fq "/jxc/" "$NGINX_SITE_CONF" ||
     ! grep -Fq "/jxc/api/v1/sso/callback" "$NGINX_SITE_CONF"; then
    err "Nginx 站点配置缺少同机 jxc-erp 保护项 (127.0.0.1:18732 / /jxc/ / /jxc/api/v1/sso/callback)，已中止"
    return 1
  fi
}

poll_readiness() {
  local port=$1
  local url="http://127.0.0.1:${port}/health/readiness"
  local elapsed=0
  while (( elapsed < READINESS_TIMEOUT_SEC )); do
    local code="000"
    code="$(curl --silent --output /dev/null --write-out '%{http_code}' --max-time 3 "$url" || true)"
    if [[ "$code" == "200" ]]; then
      log "回滚槽位 ${port} 就绪检查通过: HTTP 200"
      return 0
    fi
    sleep "$READINESS_INTERVAL_SEC"
    elapsed=$((elapsed + READINESS_INTERVAL_SEC))
  done
  err "回滚槽位 ${port} 在 ${READINESS_TIMEOUT_SEC}s 内未返回 200 OK ($url)"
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
  run_priv systemctl start "${SERVICE_PREFIX}@${1}.service"
}

service_stop() {
  run_priv systemctl stop "${SERVICE_PREFIX}@${1}.service"
}

write_rollback_state() {
  local final_slot=$1
  run_priv mkdir -p "$STATE_DIR"
  local rolled_back_at
  rolled_back_at="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  local tmp_state="$STATE_DIR/current-release.json.tmp.$$"
  run_priv tee "$tmp_state" >/dev/null <<EOF
{
  "schemaVersion": 1,
  "releaseId": "${target_release_id}",
  "gitSha": "${target_git_sha}",
  "migrationCount": ${target_migration_count},
  "migrationsApplied": false,
  "activeSlot": ${final_slot},
  "releaseDir": "${target_release_dir}",
  "rolledBackFrom": "${current_release_id}",
  "deployedAt": "${rolled_back_at}"
}
EOF
  run_priv chmod 0644 "$tmp_state"
  run_priv mv -f "$tmp_state" "$STATE_DIR/current-release.json"
  printf '{"event":"rollback","fromReleaseId":"%s","toReleaseId":"%s","activeSlot":%s,"rolledBackAt":"%s"}\n' \
    "$current_release_id" "$target_release_id" "$final_slot" "$rolled_back_at" \
    | run_priv tee -a "$STATE_DIR/deploy-history.jsonl" >/dev/null
}

while (( $# > 0 )); do
  case "$1" in
    --dry-run)
      DRY_RUN=true
      shift
      ;;
    --target-release)
      if (( $# < 2 )); then err "--target-release 缺少参数"; exit 2; fi
      TARGET_RELEASE=$2
      shift 2
      ;;
    --allow-post-migration-rollback)
      ALLOW_POST_MIGRATION_ROLLBACK=true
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

# --- Resolve target release directory ----------------------------------------
target_release_dir=""
if [[ -n "$TARGET_RELEASE" ]]; then
  if [[ -d "$TARGET_RELEASE" ]]; then
    target_release_dir="$TARGET_RELEASE"
  elif [[ -d "$RELEASES_DIR/$TARGET_RELEASE" ]]; then
    target_release_dir="$RELEASES_DIR/$TARGET_RELEASE"
  else
    err "未找到指定的目标回滚版本: $TARGET_RELEASE"
    exit 1
  fi
elif [[ -f "$STATE_DIR/previous-release.json" ]]; then
  target_release_dir="$(node -e 'const fs=require("fs");const j=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));if(j.releaseDir)console.log(j.releaseDir);' "$STATE_DIR/previous-release.json")"
fi

if [[ -z "$target_release_dir" || ! -d "$target_release_dir" ]]; then
  err "无法定位可用的上一版本目录（请检查 $STATE_DIR/previous-release.json 或传入 --target-release）"
  exit 1
fi
if [[ ! -f "$target_release_dir/api/dist/main.js" || ! -f "$target_release_dir/web-admin/dist/index.html" ]]; then
  err "目标回滚版本不完整（缺少 api/dist/main.js 或 web-admin/dist/index.html）: $target_release_dir"
  exit 1
fi

verify_sha256sums_if_present "$target_release_dir"
log "目标回滚版本校验通过: $target_release_dir"

# --- Check forward-only migration boundary -----------------------------------
current_migrations_applied=false
current_release_id="unknown"
if [[ -f "$STATE_DIR/current-release.json" ]]; then
  current_meta="$(node - "$STATE_DIR/current-release.json" <<'NODE'
const { readFileSync } = require("node:fs");
const j = JSON.parse(readFileSync(process.argv[2], "utf8"));
process.stdout.write(`${j.releaseId || "unknown"}\t${j.migrationsApplied ? "true" : "false"}`);
NODE
)"
  IFS=$'\t' read -r current_release_id current_migrations_applied <<< "$current_meta"
fi

if [[ "$current_migrations_applied" == true ]]; then
  warn "当前线上版本 (${current_release_id}) 曾执行过数据库 Prisma 迁移！"
  warn "Prisma 迁移只向前执行，本脚本不会自动回退数据库表结构，也严禁手工篡改 _prisma_migrations。"
  warn "若新旧版本表结构向后兼容，可加 --allow-post-migration-rollback 仅回滚应用；若发生数据异常，请立即改用部署前 pg_dump 快照或 PITR 按时间点恢复！"
  if [[ "$DRY_RUN" != true && "$ALLOW_POST_MIGRATION_ROLLBACK" != true ]]; then
    err "为防跨迁移盲目回滚，已中止。请核对兼容性后传入 --allow-post-migration-rollback，或执行 PITR 数据恢复。"
    exit 1
  fi
fi

verify_jxc_erp_preserved
log "同机 jxc-erp 保护红线校验通过"

active_slot="$(detect_active_slot)"
if [[ "$active_slot" == "$SLOT_PRIMARY" ]]; then
  standby_slot="$SLOT_SECONDARY"
else
  standby_slot="$SLOT_PRIMARY"
fi

target_release_id="$(basename "$target_release_dir")"
target_git_sha="unknown"
target_migration_count=0
if [[ -f "$target_release_dir/release-manifest.json" ]]; then
  target_meta="$(node - "$target_release_dir/release-manifest.json" <<'NODE'
const { readFileSync } = require("node:fs");
const m = JSON.parse(readFileSync(process.argv[2], "utf8"));
process.stdout.write(`${m.releaseId || ""}\t${m.gitSha || "unknown"}\t${Number(m.migrationCount || 0)}`);
NODE
)"
  IFS=$'\t' read -r parsed_id target_git_sha target_migration_count <<< "$target_meta"
  if [[ -n "$parsed_id" ]]; then target_release_id="$parsed_id"; fi
fi

if [[ "$DRY_RUN" == true ]]; then
  cat <<EOF
[rollback-blue-green] DRY-RUN 回滚预演通过（未修改任何生产状态）:
  1. 当前线上版本    : ${current_release_id} (migrationsApplied=${current_migrations_applied})
  2. 目标回滚版本    : ${target_release_id} (${target_release_dir}, sha=${target_git_sha})
  3. 共存安全检查    : PASS (jxc-erp 127.0.0.1:18732 保留)
  4. 备用槽回滚预热  : ${SERVICE_PREFIX}@${standby_slot}.service -> ${target_release_dir} (PORT=${standby_slot}, BACKGROUND_WORKERS_ENABLED=false)
  5. 0ms 原子回切    : ${NGINX_UPSTREAM_CONF} -> 127.0.0.1:${standby_slot} + ${CURRENT_WEB_LINK} -> ${target_release_dir}/web-admin -> nginx -t -> reload
  6. 停止异常旧槽    : 停止 ${SERVICE_PREFIX}@${active_slot}.service
  7. 主槽恢复接力    : 启动 ${SERVICE_PREFIX}@${active_slot}.service -> ${target_release_dir} (PORT=${active_slot}, BACKGROUND_WORKERS_ENABLED=true) -> 0ms 回切 -> 停止备用槽
EOF
  exit 0
fi

rollback_tmp="$(mktemp -d "${TMPDIR:-/tmp}/jiangkong-bg-rollback.XXXXXX")"
trap 'rm -rf "$rollback_tmp"' EXIT

# --- Phase 1: Warm up standby slot on target release -------------------------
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
service_start "$standby_slot"
if ! poll_readiness "$standby_slot"; then
  err "回滚备用槽 ${standby_slot} 就绪失败，停止备用槽并保持当前配置不变"
  service_stop "$standby_slot" || true
  restore_standby_slot_link
  exit 1
fi

# --- Phase 2: Atomic Nginx + static web cutover ------------------------------
cp -f "$NGINX_UPSTREAM_CONF" "$rollback_tmp/upstream.prev.conf"
prev_web_target=""
if [[ -L "$CURRENT_WEB_LINK" ]]; then
  prev_web_target="$(readlink "$CURRENT_WEB_LINK")"
fi

write_upstream_conf_atomic "$standby_slot" "$NGINX_UPSTREAM_CONF"
atomic_symlink "$target_release_dir/web-admin" "$CURRENT_WEB_LINK"
if ! verify_jxc_erp_preserved || ! run_nginx_test || ! reload_nginx; then
  err "回滚切流 nginx -t 或 reload 失败，正在原子还原原上游、静态软链与备用槽软链"
  restore_file_atomic "$rollback_tmp/upstream.prev.conf" "$NGINX_UPSTREAM_CONF" 0644 || true
  if [[ -n "$prev_web_target" ]]; then
    atomic_symlink "$prev_web_target" "$CURRENT_WEB_LINK" || true
  fi
  service_stop "$standby_slot" || true
  restore_standby_slot_link
  run_nginx_test || true
  exit 1
fi
log "回滚阶段一 0ms 切流完成 -> 127.0.0.1:${standby_slot}"

# --- Phase 3: Stop faulty active slot, promote target on primary slot --------
service_stop "$active_slot"

atomic_symlink "$target_release_dir" "$SLOTS_DIR/$active_slot"
write_slot_env "$active_slot" "true"
service_start "$active_slot"
if ! poll_readiness "$active_slot"; then
  err "回滚主槽 ${active_slot} 恢复失败！流量仍由备用槽 ${standby_slot} 正常承载（后台 worker 暂关闭）"
  service_stop "$active_slot" || true
  write_rollback_state "$standby_slot"
  exit 1
fi

cp -f "$NGINX_UPSTREAM_CONF" "$rollback_tmp/upstream.standby.conf"
write_upstream_conf_atomic "$active_slot" "$NGINX_UPSTREAM_CONF"
if ! verify_jxc_erp_preserved || ! run_nginx_test || ! reload_nginx; then
  err "回滚主槽回切 nginx -t 或 reload 失败，原子还原上游至备用槽 ${standby_slot} 并更新状态文件"
  restore_file_atomic "$rollback_tmp/upstream.standby.conf" "$NGINX_UPSTREAM_CONF" 0644 || true
  service_stop "$active_slot" || true
  write_rollback_state "$standby_slot"
  exit 1
fi
service_stop "$standby_slot"

write_rollback_state "$active_slot"
log "秒级蓝绿回滚完成: ${current_release_id} -> ${target_release_id} (activeSlot=${active_slot})"
