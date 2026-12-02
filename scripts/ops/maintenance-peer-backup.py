#!/usr/bin/env python3
"""Read-only PostgreSQL 16 custom archive of the one registered database."""
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys

# Same machine and database fingerprint as controlled-launch-preflight.py.
MACHINE = 'f909d7eaa061e2fe304778b77da1e767585fef7218d36493796efa9bfa8bb916'
DATABASE = '90e196a0abec5871d16acf38c54f4a496f749b498aaa53dbccd21c0cd75fdeb9'
BIN = '/usr/lib/postgresql/16/bin/'
SOCKET = '/var/run/postgresql'
ENV = {'PATH': '/usr/bin:/bin', 'LANG': 'C', 'LC_ALL': 'C', 'PGCONNECT_TIMEOUT': '5',
       'PGPASSFILE': '/dev/null', 'PGSSLMODE': 'disable',
       'PGOPTIONS': '-c default_transaction_read_only=on -c search_path=pg_catalog'}


def digest(value):
    return hashlib.sha256(value).hexdigest()


def verify_copy_container():
    socket = str(Path(SOCKET).resolve())
    mounts = [line.split(' - ', 1) for line in Path('/proc/self/mountinfo').read_text().splitlines()]
    if not (Path('/.dockerenv').is_file() and
            any(left.split()[4] == '/' and 'ro' in left.split()[5].split(',') for left, _ in mounts) and
            any(left.split()[3:5] == ['/', socket] and right.startswith('tmpfs ')
                for left, right in mounts) and
            {device.name for device in Path('/sys/class/net').iterdir()
             if device.is_symlink() and int((device / 'flags').read_text(), 16) & 1} == {'lo'}):
        raise ValueError('copy containment')


def command(client, port, database):
    return ['/usr/sbin/runuser', '-u', 'postgres', '--', BIN + client,
            '-w', '-h', SOCKET, '-p', str(port), '-U', 'postgres', '-d', database]


def observe(port, fingerprint, database='postgres'):
    # The discovery connection reads pg_database only. A dump connects to the
    # matched database itself and verifies that same row and instance.
    query = """SELECT json_build_array(d.datname,d.oid,s.system_identifier::text,
                    extract(epoch from pg_postmaster_start_time())::numeric::text)
      FROM pg_database d CROSS JOIN pg_control_system() s
      WHERE NOT d.datistemplate AND d.datallowconn AND d.datname <> 'postgres'
        AND encode(sha256(convert_to(s.system_identifier::text||'|'||d.datname||'|public','UTF8')),'hex')='%s'
        AND current_setting('server_version_num')::int BETWEEN 160000 AND 169999
        AND current_setting('port')='%s' AND current_setting('transaction_read_only')='on'
        AND current_user=session_user AND current_user='postgres' AND current_user::regrole::oid=10
        AND system_user='peer:postgres' AND inet_server_addr() IS NULL AND inet_client_addr() IS NULL
        AND (current_database()='postgres' OR d.datname=current_database())""" % (fingerprint, port)
    proc = subprocess.run(command('psql', port, database) + ['-X', '-qAt', '-v', 'ON_ERROR_STOP=1'],
                          input=('BEGIN READ ONLY; ' + query + '; ROLLBACK;').encode(),
                          stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, env=ENV, cwd='/', timeout=15, check=True)
    row = json.loads(proc.stdout)
    if len(row) != 4 or not re.fullmatch(r'[A-Za-z0-9_][A-Za-z0-9_-]{0,62}', row[0]):
        raise ValueError('database identity')
    return row


def main(args):
    if os.geteuid() != 0 or sys.platform != 'linux':
        raise ValueError('execution identity')
    rehearsal = len(args) == 2 and args[0] == '--rehearsal-dump'
    frozen = len(args) == 2 and args[0] == '--frozen-dump'
    if rehearsal or frozen:
        if not re.fullmatch(r'[a-f0-9]{64}', args[1]):
            raise ValueError('invalid fingerprint')
    elif args not in (['--dump'], ['--check']):
        raise ValueError('invalid mode')
    if rehearsal:
        verify_copy_container()
        port, fingerprint = 55432, args[1]
    else:
        if digest(Path('/etc/machine-id').read_bytes().strip()) != MACHINE:
            raise ValueError('machine identity')
        port, fingerprint = 5432, DATABASE
    before = observe(port, fingerprint)
    database, oid, system, started = before
    if rehearsal and database != 'rehearsal' or observe(port, fingerprint, database) != before:
        raise ValueError('database identity')
    instance = digest(json.dumps([database, oid, system, started], separators=(',', ':')).encode())
    if args == ['--check']:
        print(fingerprint)
        return
    if frozen and instance != args[1] or sys.stdout.isatty():
        raise ValueError('dump target')
    subprocess.run(command('pg_dump', port, database) + ['--format=custom', '--no-owner'],
                   stdin=subprocess.DEVNULL, stderr=subprocess.DEVNULL, env=ENV, cwd='/', check=True)
    if observe(port, fingerprint, database) != before:
        raise ValueError('database changed')


if __name__ == '__main__':
    try:
        main(sys.argv[1:])
    except (OSError, ValueError, TypeError, subprocess.SubprocessError):
        sys.exit('Single-database maintenance backup stopped.')
