"""Narrow isolated PostgreSQL test; Docker image must already exist locally."""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import secrets
import subprocess
import time

spec = importlib.util.spec_from_file_location('frozen', Path(__file__).with_name('frozen-migration.py'))
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
name = 'frozen-migration-test-' + secrets.token_hex(6)
image = 'sha256:3950ad7c3148ca2175ef1b6c36c9efbf78957ae8fbe8b3a5d7c35af50500382f'
created = False
client = None

def run(args, *, check=True):
    p = subprocess.run(args, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=30)
    if check and p.returncode:
        raise RuntimeError('isolated command failed')
    return p

def sql(command):
    return run(['docker', 'exec', name, 'psql', '-U', 'postgres', '-d', 'postgres', '-qAt', '-v', 'ON_ERROR_STOP=1', '-c', command]).stdout

try:
    run(['docker', 'run', '-d', '--pull', 'never', '--name', name, '--network', 'none', '--tmpfs', '/var/lib/postgresql/data:rw,size=128m', '-e', 'POSTGRES_HOST_AUTH_METHOD=trust', image])
    created = True
    for _ in range(100):
        if b'PostgreSQL init process complete' in run(['docker', 'logs', name], check=False).stdout:
            break
        time.sleep(.2)
    else:
        raise RuntimeError('isolated postgres unavailable')
    sql('CREATE ROLE fixture_runtime LOGIN; CREATE ROLE fixture_owner LOGIN;')
    identity = json.loads(sql(m.IDENTITY_SQL))
    admin_identity = json.loads(sql(m.ADMIN_IDENTITY_SQL))
    if admin_identity[:4] != identity or len(admin_identity) != 5:
        raise RuntimeError('administrator identity mismatch')
    system = admin_identity[4]
    expected = hashlib.sha256(json.dumps([identity[0], identity[1], system, identity[3]], separators=(',', ':')).encode()).hexdigest()
    if m.backup_identity_sha256(identity, system) != expected:
        raise RuntimeError('snapshot identity algorithm mismatch')
    assertion = m.admin_observation_sql('fixture_runtime', 'fixture_owner')
    first = json.loads(sql(assertion))
    if first['identity'] != admin_identity or first['writers'] != 0:
        raise RuntimeError('unexpected baseline')
    client = subprocess.Popen(['docker', 'exec', '-i', name, 'psql', '-U', 'fixture_runtime', '-d', 'postgres', '-qAt'], stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    for _ in range(100):
        observed = json.loads(sql(assertion))
        if observed['identity'] == admin_identity and observed['writers'] == 1:
            break
        time.sleep(.05)
    else:
        raise RuntimeError('idle application connection missed')
    client.stdin.close()
    client.wait(timeout=10)
    client = None
    if json.loads(sql(assertion))['writers'] != 0:
        raise RuntimeError('disconnected application still visible')
    print('ISOLATED_POSTGRES_IDLE_WRITER_CONNECTION_CHECK_PASSED')
    test = Path(__file__).resolve().parents[2] / 'services/api/prisma/task16-isolated-cutover.test.cjs'
    subprocess.run(['node', '--test', '--test-name-pattern=^frozen reconciliation', str(test)],
                   env={**os.environ, 'TASK16_FROZEN_PG_FIXTURE': name}, check=True, timeout=90)
finally:
    if client is not None:
        client.kill()
        client.wait()
    if created:
        run(['docker', 'rm', '-f', name])
