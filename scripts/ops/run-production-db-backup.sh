#!/usr/bin/env bash
set -euo pipefail

if (( EUID != 0 )); then
  echo "Production database backup entrypoint must run as root" >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BUSINESS_ENV_FILE="${BUSINESS_ENV_FILE:-/etc/jiangkong/api.env}"
DB_BACKUP_ENV_FILE="${DB_BACKUP_ENV_FILE:-/etc/jiangkong/db-backup.env}"
BACKUP_DIR="${BACKUP_DIR:-/srv/jiangkong-backups/db}"

exec env -u DATABASE_URL -u PG_DATABASE_URL -u DATABASE_ENV_FILE -u DB_BACKUP_READ_ONLY_ROLE_REQUIRED \
  BUSINESS_ENV_FILE="$BUSINESS_ENV_FILE" \
  DB_BACKUP_ENV_FILE="$DB_BACKUP_ENV_FILE" \
  DB_BACKUP_OFFSITE_REQUIRED=true \
  BACKUP_DIR="$BACKUP_DIR" \
  DB_BACKUP_TRANSFER_SCRIPT="$SCRIPT_DIR/cos-backup-transfer.mjs" \
  "$SCRIPT_DIR/db-backup.sh" --maintenance-peer
