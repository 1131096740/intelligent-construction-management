#!/usr/bin/env bash
set -Eeuo pipefail
name="jg427-pitr-$RANDOM-$RANDOM"
image='lnl-pg16-local:16'
cleanup() { code=$?; trap - EXIT; if docker inspect "$name" >/dev/null 2>&1; then docker rm -f "$name" >/dev/null || { echo 'cleanup=FAILED'; exit 1; }; fi; echo 'cleanup=container_removed'; echo "exit_code=$code"; exit "$code"; }
trap cleanup EXIT
printf 'image=%s\n' "$(docker image inspect --platform linux/amd64 "$image" --format '{{.Id}}')"
docker create --platform linux/amd64 --pull never --name "$name" --network none -e POSTGRES_PASSWORD=synthetic-only --tmpfs /var/lib/postgresql:rw,size=384m --tmpfs /var/lib/postgresql/data:rw,size=192m "$image" -c wal_level=replica -c archive_mode=on -c "archive_command=test ! -f /var/lib/postgresql/archive/%f && cp %p /var/lib/postgresql/archive/%f" >/dev/null
mounts=$(docker inspect "$name" --format '{{json .Mounts}}')
printf 'mounts=%s\n' "$mounts"
if [[ "$mounts" != '[]' ]]; then echo 'unexpected_mounts=FAIL'; exit 1; fi
for mount in /var/lib/postgresql /var/lib/postgresql/data; do
  option=$(docker inspect "$name" --format "{{index .HostConfig.Tmpfs \"$mount\"}}")
  if [[ -z "$option" || "$option" == '<no value>' ]]; then echo 'tmpfs_missing=FAIL'; exit 1; fi
done
docker start "$name" >/dev/null
for i in $(seq 1 90); do docker logs "$name" 2>&1 | grep "database system is ready to accept connections" >/dev/null && docker exec "$name" psql -U postgres -At -c "SELECT 1" 2>/dev/null | grep -qx 1 && break; sleep 1; done
docker exec "$name" psql -U postgres -v ON_ERROR_STOP=1 -c "SELECT 1" >/dev/null
docker exec -u postgres "$name" mkdir -p /var/lib/postgresql/archive
# Archive directory must exist before any WAL switch.
docker exec -i "$name" psql -U postgres -v ON_ERROR_STOP=1 <<'SQL'
CREATE TABLE ledger (id int primary key, value text NOT NULL);
CREATE TABLE audit (id int primary key, detail text NOT NULL);
INSERT INTO ledger VALUES (1,'before'),(2,'delete-me');
CHECKPOINT;
SQL
docker exec -u postgres "$name" pg_basebackup -U postgres -h 127.0.0.1 -D /var/lib/postgresql/recovery -X stream -c fast
# Commit one cross-table transaction before the named target; a later one must not survive.
docker exec -i "$name" psql -U postgres -v ON_ERROR_STOP=1 <<'SQL'
BEGIN;
UPDATE ledger SET value='committed-before-target' WHERE id=1;
DELETE FROM ledger WHERE id=2;
INSERT INTO audit VALUES (1,'update-and-delete');
COMMIT;
BEGIN;
INSERT INTO audit VALUES (3,'rolled-back');
ROLLBACK;
SELECT pg_create_restore_point('jg427_target');
BEGIN;
UPDATE ledger SET value='after-target' WHERE id=1;
INSERT INTO audit VALUES (2,'after-target');
COMMIT;
SELECT pg_switch_wal();
SQL
# Ensure requested WAL is archived before recovery starts.
docker exec -u postgres "$name" sh -c 'for i in $(seq 1 60); do n=$(find /var/lib/postgresql/archive -type f | wc -l); [ "$n" -gt 0 ] && exit 0; sleep 1; done; exit 1'
docker exec -i -u postgres "$name" sh -c 'cat >> /var/lib/postgresql/recovery/postgresql.conf' <<'CONFIG'
port = 5433
restore_command = 'cp /var/lib/postgresql/archive/%f %p'
recovery_target_name = 'jg427_target'
recovery_target_action = 'promote'
CONFIG
docker exec -u postgres "$name" touch /var/lib/postgresql/recovery/recovery.signal
docker exec -u postgres "$name" pg_ctl -D /var/lib/postgresql/recovery -l /var/lib/postgresql/recovery.log -w start
result=$(docker exec "$name" psql -U postgres -p 5433 -At -v ON_ERROR_STOP=1 -c "SELECT (SELECT string_agg(id||':'||value,',' ORDER BY id) FROM ledger)||'|'||(SELECT string_agg(id||':'||detail,',' ORDER BY id) FROM audit)")
printf 'recovered=%s\n' "$result"
if [[ "$result" != '1:committed-before-target|1:update-and-delete' ]]; then echo "result=ASSERTION_FAILED"; docker exec "$name" cat /var/lib/postgresql/recovery.log; exit 1; fi
docker exec "$name" sh -c 'printf "archived_wal_files="; find /var/lib/postgresql/archive -type f | wc -l; sha256sum /var/lib/postgresql/archive/*'
docker exec -u postgres "$name" pg_ctl -D /var/lib/postgresql/recovery -m fast -w stop
printf 'result=PASS\n'
