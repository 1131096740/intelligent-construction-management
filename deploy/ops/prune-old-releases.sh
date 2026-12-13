#!/usr/bin/env bash
set -euo pipefail

# 建工智管发布目录与回滚快照安全留存清理脚本（默认 --dry-run 只读预览）。
# 仅在显式传入 --apply 时删除超额旧目录，且严禁删除当前生效目录、符号链接目标或受保护路径。

ROOT_DIR="${PRUNE_ROOT:-/srv/jiangkong}"
APPS_DIR="${PRUNE_APPS_DIR:-/srv/jiangkong/apps}"
KEEP_COUNT="${PRUNE_KEEP_COUNT:-3}"
SERVICE_NAME="${PRUNE_SERVICE_NAME:-jiangkong-api}"
PROC_ROOT="${PRUNE_PROC_ROOT:-/proc}"
APPLY=false
PROTECTED_ARGS=()

usage() {
  cat <<'USAGE'
用法: prune-old-releases.sh [选项]
  --dry-run             仅打印待清理列表，不执行删除（默认）
  --apply               实际删除超额历史目录
  --root <目录>         部署根目录（默认 /srv/jiangkong）
  --apps-dir <目录>     应用运行目录（默认 /srv/jiangkong/apps）
  --keep <数量>         每类目录保留最近 N 份（默认 3，必须 >= 1）
  --protect <路径>      额外保护路径（可重复传入，绝不删除）
  -h, --help            显示帮助
USAGE
}

while (( $# > 0 )); do
  case "$1" in
    --dry-run)
      APPLY=false
      shift
      ;;
    --apply)
      APPLY=true
      shift
      ;;
    --root)
      [[ $# -ge 2 ]] || { echo "缺少 --root 参数" >&2; exit 2; }
      ROOT_DIR="$2"
      shift 2
      ;;
    --apps-dir)
      [[ $# -ge 2 ]] || { echo "缺少 --apps-dir 参数" >&2; exit 2; }
      APPS_DIR="$2"
      shift 2
      ;;
    --keep)
      [[ $# -ge 2 ]] || { echo "缺少 --keep 参数" >&2; exit 2; }
      KEEP_COUNT="$2"
      shift 2
      ;;
    --protect)
      [[ $# -ge 2 ]] || { echo "缺少 --protect 参数" >&2; exit 2; }
      PROTECTED_ARGS+=("$2")
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "未知参数: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

if [[ ! "$KEEP_COUNT" =~ ^[1-9][0-9]*$ ]]; then
  echo "--keep 必须是大于等于 1 的整数，当前值: $KEEP_COUNT" >&2
  exit 2
fi

for dir_check in "$ROOT_DIR" "$APPS_DIR"; do
  if [[ "$dir_check" != /* || "$dir_check" == "/" || "$dir_check" == "/srv" ]]; then
    echo "拒绝操作不安全根目录: $dir_check" >&2
    exit 2
  fi
done

canonical_path() {
  local raw=$1
  python3 - "$raw" <<'PY'
import os, sys
print(os.path.realpath(sys.argv[1]))
PY
}

PROTECTED_REALPATHS=()
add_protected_path() {
  local target=$1
  [[ -n "$target" ]] || return 0
  if [[ -e "$target" || -L "$target" ]]; then
    PROTECTED_REALPATHS+=("$(canonical_path "$target")")
    if [[ -L "$target" ]]; then
      local link_target
      link_target="$(readlink "$target" || true)"
      if [[ -n "$link_target" ]]; then
        if [[ "$link_target" != /* ]]; then
          link_target="$(dirname "$target")/$link_target"
        fi
        PROTECTED_REALPATHS+=("$(canonical_path "$link_target")")
      fi
    fi
  elif [[ "$target" == /* ]]; then
    PROTECTED_REALPATHS+=("$(canonical_path "$target")")
  else
    PROTECTED_REALPATHS+=("$target")
  fi
}

protect_systemd_unit() {
  local unit_name=$1
  [[ -n "$unit_name" ]] || return 0

  local working_dir
  working_dir="$(systemctl show -p WorkingDirectory --value "$unit_name" 2>/dev/null || true)"
  if [[ "$working_dir" == /* ]]; then
    add_protected_path "$working_dir"
  fi

  local main_pid
  main_pid="$(systemctl show -p MainPID --value "$unit_name" 2>/dev/null || true)"
  if [[ "$main_pid" =~ ^[1-9][0-9]*$ ]]; then
    local proc_cwd="$PROC_ROOT/$main_pid/cwd"
    if [[ -e "$proc_cwd" || -L "$proc_cwd" ]]; then
      add_protected_path "$proc_cwd"
    fi
  fi
}

protect_live_systemd_service() {
  [[ -n "$SERVICE_NAME" ]] || return 0
  command -v systemctl >/dev/null 2>&1 || return 0

  protect_systemd_unit "$SERVICE_NAME"
  if [[ "$SERVICE_NAME" != *@* && "$SERVICE_NAME" != *.service ]]; then
    protect_systemd_unit "${SERVICE_NAME}@3000.service"
    protect_systemd_unit "${SERVICE_NAME}@3001.service"
  fi
  if [[ "$SERVICE_NAME" != "jiangkong-api" ]]; then
    protect_systemd_unit "jiangkong-api@3000.service"
    protect_systemd_unit "jiangkong-api@3001.service"
  fi
}

protect_release_state_json() {
  local state_file=$1
  [[ -f "$state_file" && ! -L "$state_file" ]] || return 0
  local release_dir
  release_dir="$(python3 - "$state_file" <<'PY'
import json, sys
try:
    with open(sys.argv[1], "r", encoding="utf-8") as f:
        data = json.load(f)
    val = data.get("releaseDir")
    if isinstance(val, str) and val.startswith("/"):
        print(val)
except Exception:
    pass
PY
)"
  if [[ -n "$release_dir" ]]; then
    add_protected_path "$release_dir"
  fi
}

# 始终保护运行目录、current/蓝绿槽位/state 记录目标以及正在运行的 systemd 服务工作目录。
add_protected_path "$ROOT_DIR/current"
add_protected_path "$ROOT_DIR/current-web"
add_protected_path "$ROOT_DIR/slots/3000"
add_protected_path "$ROOT_DIR/slots/3001"
add_protected_path "$APPS_DIR/current"
add_protected_path "$APPS_DIR/api"
add_protected_path "$APPS_DIR/web-admin"
protect_release_state_json "$ROOT_DIR/state/current-release.json"
protect_release_state_json "$ROOT_DIR/state/previous-release.json"
protect_live_systemd_service
if (( ${#PROTECTED_ARGS[@]} > 0 )); then
  for p in "${PROTECTED_ARGS[@]}"; do
    add_protected_path "$p"
  done
fi

is_protected_candidate() {
  local candidate_real=$1
  local prot
  for prot in "${PROTECTED_REALPATHS[@]}"; do
    [[ -n "$prot" ]] || continue
    if [[ "$candidate_real" == "$prot" || "$prot" == "$candidate_real/"* || "$candidate_real" == "$prot/"* ]]; then
      return 0
    fi
  done
  return 1
}

prune_group() {
  local label=$1
  local base_dir=$2
  local glob_pattern=$3

  if [[ ! -d "$base_dir" ]]; then
    return 0
  fi

  local sorted_entries=()
  while IFS= read -r entry; do
    [[ -n "$entry" ]] && sorted_entries+=("$entry")
  done < <(
    python3 - "$base_dir" "$glob_pattern" <<'PY'
import fnmatch, os, sys
base, pattern = sys.argv[1], sys.argv[2]
items = []
for name in os.listdir(base):
    if not fnmatch.fnmatch(name, pattern):
        continue
    full = os.path.join(base, name)
    try:
        st = os.lstat(full)
    except OSError:
        continue
    items.append((st.st_mtime, name, full))
items.sort(key=lambda item: (item[0], item[1]), reverse=True)
for _, _, full in items:
    print(full)
PY
  )

  local total=${#sorted_entries[@]}
  if (( total == 0 )); then
    return 0
  fi

  local kept=0
  local candidate
  for candidate in "${sorted_entries[@]}"; do
    local candidate_real
    candidate_real="$(canonical_path "$candidate")"
    if is_protected_candidate "$candidate_real"; then
      echo "[keep-protected] ($label) $candidate"
      kept=$((kept + 1))
      continue
    fi
    if (( kept < KEEP_COUNT )); then
      echo "[keep] ($label) $candidate"
      kept=$((kept + 1))
      continue
    fi
    if [[ "$APPLY" == true ]]; then
      echo "[remove] ($label) $candidate"
      if [[ ! -L "$candidate" ]]; then
        chmod -R u+w -- "$candidate" 2>/dev/null || true
      fi
      local rm_err=""
      if ! rm_err="$(rm -rf -- "$candidate" 2>&1)"; then
        echo "[warn] ($label) 跳过无权删除的历史目录: $candidate (${rm_err%%$'\n'*})" >&2
      fi
    else
      echo "[dry-run] would remove ($label): $candidate"
    fi
  done
}

prune_group "deploy-evidence" "$ROOT_DIR" ".deploy-evidence.*"
prune_group "deploy-rollback" "$ROOT_DIR" ".deploy-rollback.*"
prune_group "apps-rollback" "$APPS_DIR" ".rollback-*"
if [[ -d "$ROOT_DIR/releases" ]]; then
  prune_group "releases" "$ROOT_DIR/releases" "*"
fi
