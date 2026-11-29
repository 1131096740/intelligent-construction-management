#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
[[ $# == 1 && ! -e $1 ]] || { echo 'usage: run.sh NEW_RECEIPT_DIRECTORY' >&2; exit 64; }
output=$1
mkdir -m 700 "$output"
name="jg427-logical-$RANDOM-$RANDOM"
image='sha256:75adc2a65806c96bc0e59030230bfe3f1c1b0d6d8f8181a8913e2b8b53bdc166'
phase=CREATE
cleanup() {
 code=$?; trap - EXIT
 printf 'phase=%s\nexit_code=%s\n' "$phase" "$code" > "$output/result.txt"
 if docker inspect "$name" >/dev/null 2>&1; then
   if docker rm -f "$name" > "$output/container-removed.txt" 2>&1 && ! docker inspect "$name" >/dev/null 2>&1; then echo 'container=removed' >> "$output/result.txt"; else echo 'container=UNPROVEN' >> "$output/result.txt"; code=1; fi
 else echo 'container=absent' >> "$output/result.txt"; fi
 printf 'final_exit_code=%s\n' "$code" >> "$output/result.txt"
 exit "$code"
}
trap cleanup EXIT
docker create --platform linux/amd64 --pull never --name "$name" --label org.jg427.purpose=logical-capture --network none -e POSTGRES_PASSWORD=synthetic-only --tmpfs /var/lib/postgresql:rw,size=256m --tmpfs /var/lib/postgresql/data:rw,size=192m "$image" postgres -c wal_level=logical -c max_replication_slots=4 > "$output/container-id.txt"
docker inspect "$name" --format '{{json .Mounts}}' > "$output/mounts.json"
docker inspect "$name" --format '{{json .HostConfig.Tmpfs}}' > "$output/tmpfs.json"
node - "$output" <<'JS'
const fs=require('fs'),assert=require('assert/strict'),p=process.argv[2];
assert.deepEqual(JSON.parse(fs.readFileSync(p+'/mounts.json')),[]);
const t=JSON.parse(fs.readFileSync(p+'/tmpfs.json'));assert.ok(t['/var/lib/postgresql']&&t['/var/lib/postgresql/data']);
JS
phase=PLUGIN_PREFLIGHT
docker cp "$name:/usr/lib/postgresql/16/lib/test_decoding.so" - | tar -tf - > "$output/plugin-check.txt"
phase=START
docker start "$name" >/dev/null
ready=false
for i in $(seq 1 90); do
 if docker logs "$name" 2>&1 | grep 'PostgreSQL init process complete' >/dev/null && docker exec "$name" psql -U postgres -At -c 'SELECT 1' 2>/dev/null | grep -x 1 >/dev/null; then ready=true; break; fi
 sleep 1
done
if [[ $ready != true ]]; then docker logs "$name" > "$output/startup.log" 2>&1 || true; echo 'DATABASE_STARTUP_FAILED' >&2; exit 1; fi
phase=RUNTIME_MOUNTS
docker exec "$name" cat /proc/self/mountinfo | awk '$5 == "/var/lib/postgresql" || $5 == "/var/lib/postgresql/data"' > "$output/runtime-mountinfo.txt"
node - "$output/runtime-mountinfo.txt" <<'JS'
const fs=require('fs'),assert=require('assert/strict');const lines=fs.readFileSync(process.argv[2],'utf8').trim().split('\n');
for(const point of ['/var/lib/postgresql','/var/lib/postgresql/data'])assert.ok(lines.some(line=>line.split(' ')[4]===point&&line.includes(' - tmpfs ')),'RUNTIME_TMPFS_MISSING');
JS
phase=SETUP
docker exec -i "$name" psql -U postgres -X -qAt -v ON_ERROR_STOP=1 <<'SQL' > "$output/setup.txt"
SELECT current_setting('server_version_num'),current_setting('wal_level');
CREATE TABLE logical_alpha (id integer PRIMARY KEY, value text NOT NULL);
CREATE TABLE logical_beta (id integer PRIMARY KEY, value text NOT NULL);
INSERT INTO logical_alpha VALUES(1,'before');
INSERT INTO logical_beta VALUES(2,'to-delete');
SELECT slot_name,lsn FROM pg_create_logical_replication_slot('jg427_logical_capture','test_decoding');
SELECT 'B',pg_current_wal_lsn();
SQL
phase=TRANSACTIONS
docker exec -i "$name" psql -U postgres -X -qAt -v ON_ERROR_STOP=1 <<'SQL' > "$output/transactions.txt"
BEGIN;
INSERT INTO logical_alpha VALUES(3,'inserted');
UPDATE logical_alpha SET value='updated' WHERE id=1;
DELETE FROM logical_beta WHERE id=2;
COMMIT;
BEGIN;
INSERT INTO logical_alpha VALUES(999,'rolled-back');
ROLLBACK;
SELECT 'F',pg_current_wal_lsn();
SQL
phase=CAPTURE
sql="SELECT COALESCE(json_agg(json_build_object('lsn',lsn::text,'xid',xid::text,'data',data) ORDER BY n),'[]'::json)::text FROM pg_logical_slot_peek_changes('jg427_logical_capture',NULL,NULL,'include-xids','1') WITH ORDINALITY AS t(lsn,xid,data,n);"
docker exec "$name" psql -U postgres -X -qAt -v ON_ERROR_STOP=1 -c "$sql" > "$output/peek-1.json"
docker exec "$name" psql -U postgres -X -qAt -v ON_ERROR_STOP=1 -c "$sql" > "$output/peek-reconnect.json"
docker exec "$name" psql -U postgres -X -qAt -v ON_ERROR_STOP=1 -c "SELECT confirmed_flush_lsn FROM pg_replication_slots WHERE slot_name='jg427_logical_capture'" > "$output/slot-before.txt"
sql="SELECT COALESCE(json_agg(json_build_object('lsn',lsn::text,'xid',xid::text,'data',data) ORDER BY n),'[]'::json)::text FROM pg_logical_slot_get_changes('jg427_logical_capture',NULL,NULL,'include-xids','1') WITH ORDINALITY AS t(lsn,xid,data,n);"
docker exec "$name" psql -U postgres -X -qAt -v ON_ERROR_STOP=1 -c "$sql" > "$output/consumed.json"
docker exec "$name" psql -U postgres -X -qAt -v ON_ERROR_STOP=1 -c "SELECT confirmed_flush_lsn FROM pg_replication_slots WHERE slot_name='jg427_logical_capture'" > "$output/slot-after.txt"
docker exec "$name" psql -U postgres -X -qAt -v ON_ERROR_STOP=1 -c "$sql" > "$output/consumed-again.json"
phase=ASSERT
node - "$output" <<'JS'
const fs=require('fs'),assert=require('assert/strict'),p=process.argv[2],load=n=>JSON.parse(fs.readFileSync(p+'/'+n));
const a=load('peek-1.json'),b=load('peek-reconnect.json'),c=load('consumed.json'),d=load('consumed-again.json');
assert.deepEqual(a,b);assert.deepEqual(a,c);assert.deepEqual(d,[]);
assert.equal(a.length,5);assert.match(a[0].data,/^BEGIN /);assert.match(a[1].data,/table public\.logical_alpha: INSERT:/);assert.match(a[2].data,/table public\.logical_alpha: UPDATE:/);assert.match(a[3].data,/table public\.logical_beta: DELETE:/);assert.match(a[4].data,/^COMMIT /);
assert.ok(a.every(x=>x.xid===a[0].xid && /^[0-9A-F]+\/[0-9A-F]+$/i.test(x.lsn)));assert.ok(!JSON.stringify(a).includes('999'));
const lsn=s=>{const [a,b]=s.trim().split('/');return (BigInt('0x'+a)<<32n)+BigInt('0x'+b)};
assert.ok(lsn(fs.readFileSync(p+'/slot-after.txt','utf8'))>lsn(fs.readFileSync(p+'/slot-before.txt','utf8')));
JS
phase=DONE
