#!/usr/bin/env python3
"""Run the existing migration/grants under an already-stopped API.

This is not a backup, a traffic-drain mechanism, or a global write fence.
"""
import hashlib
import functools
import fcntl
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import pwd
import re
import select
import secrets
import shutil
import signal
import socket
import time
import stat
import subprocess
import sys
import tempfile
import threading
from urllib.parse import parse_qsl, quote, unquote, urlencode, urlsplit, urlunsplit
import xml.etree.ElementTree as ET

ROOT = Path(__file__).resolve().parents[2]
API_ENV = Path('/etc/jiangkong/api.env')
MIGRATION_ENV = Path('/etc/jiangkong/db-migration.env')
BACKUP_DATABASE_ENV = Path('/etc/jiangkong/db-backup-database.env')
CGROUP_ROOT = Path('/sys/fs/cgroup/system.slice')
ENV = {'PATH': '/usr/local/bin:/usr/bin:/bin', 'LANG': 'C', 'LC_ALL': 'C'}
_frozen_captures = {}
_archive_config_lock = threading.Lock()
_archive_url_roles = (
    ('DIRECT_ARCHIVE_ISSUER_DATABASE_URL', 'jg_c259_outside_issuer_login'),
    ('DIRECT_ARCHIVE_RUNTIME_DATABASE_URL', 'jg_c259_outside_executor_login'),
    ('UPWARD_DIRECT_ARCHIVE_ISSUER_DATABASE_URL', 'jg_c259_upward_issuer_login'),
    ('UPWARD_DIRECT_ARCHIVE_RUNTIME_DATABASE_URL', 'jg_c259_upward_runtime_login'),
)
IDENTITY_SQL = "SELECT json_build_array(current_database(),(SELECT oid FROM pg_database WHERE datname=current_database()),current_setting('port'),extract(epoch from pg_postmaster_start_time())::numeric::text)"
ADMIN_IDENTITY_SQL = "SELECT json_build_array(current_database(),(SELECT oid FROM pg_database WHERE datname=current_database()),current_setting('port'),extract(epoch from pg_postmaster_start_time())::numeric::text,(SELECT system_identifier::text FROM pg_control_system()))"


def generate_archive_runtime_secrets():
    passwords = tuple(secrets.token_hex(48) for _ in _archive_url_roles)
    if len(set(passwords)) != len(_archive_url_roles):
        raise ValueError('archive runtime secrets unavailable')
    return passwords


def prepare_archive_runtime_configuration(database_url, passwords, certificate_path, tls_host=None):
    if (not isinstance(database_url, str) or re.search(r'\s', database_url) or
            not isinstance(passwords, (tuple, list)) or len(passwords) != 4 or
            any(not isinstance(x, str) or not re.fullmatch(r'[a-f0-9]{96}', x) for x in passwords) or
            len(set(passwords)) != 4 or not isinstance(certificate_path, str) or
            not os.path.isabs(certificate_path) or re.search(r'[\x00-\x1f\x7f]', certificate_path)):
        raise ValueError('invalid archive runtime configuration')
    try:
        parsed = urlsplit(database_url)
        port, host = parsed.port, parsed.hostname
        ordinary, database = unquote(parsed.username or ''), unquote(parsed.path[1:])
    except ValueError:
        raise ValueError('invalid archive runtime configuration') from None
    if (parsed.scheme != 'postgresql' or not host or not ordinary or ordinary in dict(_archive_url_roles).values() or
            not parsed.path.startswith('/') or not database or '/' in database or parsed.fragment or
            re.search(r'[\x00-\x1f\x7f]', ordinary + database)):
        raise ValueError('invalid archive runtime configuration')
    if tls_host is not None:
        if (host not in ('127.0.0.1', '::1') or not isinstance(tls_host, str) or
                not re.fullmatch(r'[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?', tls_host)):
            raise ValueError('invalid archive runtime configuration')
        host = tls_host.lower()
    hostpart = '[' + host + ']' if ':' in host else host
    if port is not None:
        hostpart += ':' + str(port)
    query = urlencode((('schema', 'public'), ('connection_limit', '1'), ('sslmode', 'require'),
                       ('sslaccept', 'strict'), ('sslcert', certificate_path)))
    return {name: urlunsplit(('postgresql', quote(role, safe='') + ':' + password + '@' + hostpart,
                              parsed.path, query, ''))
            for (name, role), password in zip(_archive_url_roles, passwords)}


def validate_archive_hostname(host, certificate_path):
    if (not isinstance(host, str) or not re.fullmatch(r'[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?', host)
            or not isinstance(certificate_path, str) or not os.path.isabs(certificate_path)):
        raise ValueError('archive hostname unavailable')
    try:
        addresses = {item[4][0] for item in socket.getaddrinfo(host, None, type=socket.SOCK_STREAM)}
        if '127.0.0.1' not in addresses or not addresses <= {'127.0.0.1', '::1'}:
            raise ValueError()
        result = subprocess.run(['/usr/bin/openssl', 'x509', '-in', certificate_path, '-noout', '-checkhost', host],
                                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, env=ENV, timeout=10)
        if result.returncode or b'does match certificate' not in result.stdout or b'does NOT match certificate' in result.stdout:
            raise ValueError()
    except (OSError, ValueError, subprocess.SubprocessError):
        raise ValueError('archive hostname unavailable') from None


class ConfigurationWriteOutcomeUnknown(Exception):
    def __init__(self, state):
        super().__init__('configuration replacement outcome unconfirmed')
        self.state = state


def replace_archive_runtime_configuration(path, configuration, *, startup='unchanged', previous_startup=None):
    # The maintenance coordinator is the sole configuration writer. flock on
    # the old inode is only cooperative and does not survive replacement;
    # this process lock covers both sides of the rename for this coordinator.
    if not _archive_config_lock.acquire(blocking=False):
        raise ValueError('configuration update already active')
    try:
        return _replace_archive_runtime_configuration(path, configuration, startup=startup, previous_startup=previous_startup)
    finally:
        _archive_config_lock.release()


def _replace_archive_runtime_configuration(path, configuration, *, startup, previous_startup):
    """Atomically replace only the four keys in a protected local env file."""
    startup_keys = {'JG_VERIFY_ARCHIVE_AUTH_ON_START': '1', 'HOST': '127.0.0.1', 'PORT': '38127'}
    if startup not in ('unchanged', 'enable', 'restore') or (startup == 'restore' and
            (not isinstance(previous_startup, dict) or set(previous_startup) != set(startup_keys) or
             any(value is not None and (not isinstance(value, str) or not re.fullmatch(re.escape(key) + r'=[^\r\n]*\n?', value))
                 for key, value in previous_startup.items()))):
        raise ValueError('invalid archive startup configuration')
    if set(configuration) != {name for name, _ in _archive_url_roles} or any(
            not isinstance(value, str) or re.search(r"[\x00-\x1f\x7f']", value) for value in configuration.values()):
        raise ValueError('invalid archive runtime configuration')
    path = Path(path)
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    temporary = None
    replacement_started = False
    try:
        # The stopped-window coordinator owns configuration changes; this lock
        # also prevents a second cooperative invocation from racing this one.
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        before = os.fstat(fd)
        if (not stat.S_ISREG(before.st_mode) or before.st_uid != os.geteuid() or before.st_mode & 0o077 or
                before.st_nlink != 1 or before.st_size > 262144):
            raise ValueError('unsafe configuration')
        with os.fdopen(os.dup(fd), 'rb') as stream:
            raw = stream.read(262145)
        after = os.fstat(fd)
        stamp = lambda st: (st.st_dev, st.st_ino, st.st_size, st.st_mtime_ns, st.st_ctime_ns)
        if len(raw) != before.st_size or stamp(before) != stamp(after):
            raise ValueError('configuration changed')
        lines = raw.decode('utf8').splitlines(keepends=True)
        seen = set()
        result = []
        previous_flags = {key: None for key in startup_keys}
        flags_seen = set()
        for line in lines:
            match = re.match(r'^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=', line)
            key = match.group(1) if match else None
            if key in startup_keys and startup != 'unchanged':
                if key in flags_seen or not line.startswith(key + '='):
                    raise ValueError('invalid archive startup configuration')
                flags_seen.add(key)
                previous_flags[key] = line
                continue
            if key in configuration:
                if not line.startswith(key + '='):
                    raise ValueError('unsupported archive configuration syntax')
                if key in seen:
                    raise ValueError('duplicate archive configuration')
                if startup == 'restore' and line != key + "='" + configuration[key] + "'\n":
                    raise ValueError('archive startup configuration changed')
                seen.add(key)
                continue
            result.append(line)
        if startup == 'restore' and seen != set(configuration):
            raise ValueError('archive startup configuration changed')
        if result and not result[-1].endswith(('\n', '\r')):
            result[-1] += '\n'
        result.extend(name + "='" + configuration[name] + "'\n" for name, _ in _archive_url_roles)
        if startup == 'enable':
            result.extend(key + "='" + value + "'\n" for key, value in startup_keys.items())
        elif startup == 'restore':
            for key, value in startup_keys.items():
                if previous_flags[key] not in (key + "='" + value + "'\n", key + '=' + value + '\n'):
                    raise ValueError('archive startup configuration changed')
                old = previous_startup[key]
                if old is not None:
                    result.append(old if old.endswith('\n') else old + '\n')
        data = ''.join(result).encode('utf8')
        if len(data) > 262144:
            raise ValueError('configuration too large')
        out, temporary = tempfile.mkstemp(prefix='.archive-config-', dir=path.parent)
        try:
            os.fchmod(out, stat.S_IMODE(before.st_mode))
            os.fchown(out, before.st_uid, before.st_gid)
            with os.fdopen(out, 'wb') as stream:
                out = None
                stream.write(data)
                stream.flush()
                os.fsync(stream.fileno())
        finally:
            if out is not None:
                os.close(out)
        current = os.stat(path, follow_symlinks=False)
        if not stat.S_ISREG(current.st_mode) or stamp(current) != stamp(before):
            raise ValueError('configuration changed')
        replacement_started = True
        os.replace(temporary, path)
        temporary = None
        directory = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(directory)
        finally:
            os.close(directory)
        return previous_flags if startup == 'enable' else None
    except Exception:
        if replacement_started:
            state = 'UNKNOWN'
            try:
                observed_fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
                try:
                    observed_before = os.fstat(observed_fd)
                    with os.fdopen(os.dup(observed_fd), 'rb') as stream:
                        observed = stream.read(262145)
                    observed_after = os.fstat(observed_fd)
                    observed_path = os.stat(path, follow_symlinks=False)
                    if (stat.S_ISREG(observed_before.st_mode) and observed_before.st_uid == before.st_uid and
                            stat.S_IMODE(observed_before.st_mode) == stat.S_IMODE(before.st_mode) and
                            observed_before.st_nlink == 1 and stamp(observed_before) == stamp(observed_after) == stamp(observed_path)):
                        if observed == raw and stamp(observed_before) == stamp(before):
                            state = 'ORIGINAL_PRESENT'
                        elif observed == data:
                            state = 'REPLACEMENT_PRESENT_DURABILITY_UNKNOWN'
                finally:
                    os.close(observed_fd)
            except (OSError, ValueError):
                pass
            if state == 'ORIGINAL_PRESENT':
                raise ValueError('configuration replacement not applied') from None
            raise ConfigurationWriteOutcomeUnknown(state) from None
        raise
    finally:
        os.close(fd)
        if temporary is not None:
            os.unlink(temporary)


def assert_api_loopback_listener(pid):
    if not re.fullmatch(r'[1-9][0-9]*', pid):
        raise ValueError('API listener unconfirmed')
    with open('/proc/' + pid + '/net/tcp', 'r', encoding='ascii') as stream:
        raw = stream.read(1024 * 1024 + 1)
    if len(raw) > 1024 * 1024:
        raise ValueError('API listener unconfirmed')
    rows = [line.split() for line in raw.splitlines()[1:]]
    listeners = [row[9] for row in rows if len(row) > 9 and row[1] == '0100007F:94EF' and row[3] == '0A']
    if len(listeners) != 1 or not listeners[0].isdigit():
        raise ValueError('API listener unconfirmed')
    expected = 'socket:[' + listeners[0] + ']'
    fd_directory = '/proc/' + pid + '/fd'
    try:
        descriptors = os.listdir(fd_directory)
        found = False
        for entry in descriptors:
            try:
                if os.readlink(fd_directory + '/' + entry) == expected:
                    found = True
                    break
            except FileNotFoundError:
                # A descriptor may close between listing and inspection.
                continue
    except OSError:
        raise ValueError('API listener unconfirmed') from None
    if not found:
        raise ValueError('API listener unconfirmed')


def verify_archive_runtime_start(configuration):
    """Start the API on a temporary loopback port for authentication.

    This is called only after the complete frozen migration and credential
    installation succeed. The maintenance coordinator remains the sole writer.
    """
    stopped()
    previous = replace_archive_runtime_configuration(API_ENV, configuration, startup='enable')
    restore_attempted = False
    try:
        run(['systemctl', 'start', 'jiangkong-api.service'])
        def api_pid():
            fields = dict(line.split('=', 1) for line in run(['systemctl', 'show', 'jiangkong-api.service',
                '--property=ActiveState,MainPID']).decode().splitlines() if '=' in line)
            pid = fields.get('MainPID', '')
            if fields.get('ActiveState') != 'active' or not re.fullmatch(r'[1-9][0-9]*', pid):
                raise ValueError('API startup unconfirmed')
            return pid
        pid = api_pid()
        with open('/proc/' + pid + '/environ', 'rb') as stream:
            raw = stream.read(1024 * 1024 + 1)
        if len(raw) > 1024 * 1024:
            raise ValueError('API startup unconfirmed')
        expected = dict(configuration, HOST='127.0.0.1', PORT='38127', JG_VERIFY_ARCHIVE_AUTH_ON_START='1')
        entries = raw.split(b'\0')
        for key, value in expected.items():
            matches = [entry for entry in entries if entry.startswith(key.encode() + b'=')]
            if matches != [(key + '=' + value).encode()]:
                raise ValueError('API startup unconfirmed')
        deadline = time.monotonic() + 30
        while True:
            try:
                assert_api_loopback_listener(pid)
                run(['/usr/bin/curl', '--fail', '--silent', '--show-error', '--max-time', '2', 'http://127.0.0.1:38127/health/readiness'])
                break
            except ValueError:
                if time.monotonic() >= deadline or api_pid() != pid:
                    raise ValueError('API startup unconfirmed') from None
                time.sleep(0.5)
        if api_pid() != pid:
            raise ValueError('API startup unconfirmed')
        assert_api_loopback_listener(pid)
        # Keep the service stopped for reconciliation. The eventual release
        # must repeat startup authentication on the process it actually exposes.
        run(['systemctl', 'stop', 'jiangkong-api.service'])
        stopped()
        restore_attempted = True
        replace_archive_runtime_configuration(API_ENV, configuration, startup='restore', previous_startup=previous)
    except Exception as failure:
        try:
            run(['systemctl', 'stop', 'jiangkong-api.service'])
            stopped()
        except Exception:
            raise ValueError('API stop unconfirmed') from None
        if not restore_attempted and not isinstance(failure, ConfigurationWriteOutcomeUnknown):
            replace_archive_runtime_configuration(API_ENV, configuration, startup='restore', previous_startup=previous)
        raise
    return {'status': 'ARCHIVE_RUNTIME_START_VERIFIED_API_STOPPED', 'executionAllowed': False}


def values(path, keys):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o077 or info.st_nlink != 1 or info.st_size > 262144:
            raise ValueError('unsafe configuration')
        with os.fdopen(os.dup(fd), 'r') as stream:
            raw = stream.read(262145)
        after = os.fstat(fd)
        if (len(raw.encode()) != info.st_size or
                (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns) !=
                (after.st_dev, after.st_ino, after.st_size, after.st_mtime_ns, after.st_ctime_ns)):
            raise ValueError('configuration changed')
    finally:
        os.close(fd)
    out = {}
    for line in raw.splitlines():
        for key in keys:
            if line.startswith(key + '='):
                if key in out:
                    raise ValueError('duplicate configuration')
                value = line[len(key) + 1:]
                if value.startswith(('"', "'")):
                    if len(value) < 2 or value[-1] != value[0]:
                        raise ValueError('invalid configuration')
                    value = value[1:-1]
                out[key] = value
    if set(out) != set(keys) or not all(out.values()):
        raise ValueError('missing configuration')
    return out


def parse_url(raw):
    u = urlsplit(raw)
    pairs = parse_qsl(u.query, keep_blank_values=True, strict_parsing=True) if u.query else []
    params = dict(pairs)
    if len(params) != len(pairs):
        raise ValueError('duplicate database options')
    if u.scheme not in ('postgres', 'postgresql') or not u.hostname or not u.username or not u.path.startswith('/') or u.fragment:
        raise ValueError('invalid database target')
    if set(params) - {'schema', 'sslmode', 'connection_limit', 'pool_timeout', 'connect_timeout'}:
        raise ValueError('unsupported database options')
    db, user = unquote(u.path[1:]), unquote(u.username)
    if not re.fullmatch(r'[a-z_][a-z0-9_]{0,62}', user) or not re.fullmatch(r'[A-Za-z0-9_]+', db):
        raise ValueError('invalid database target')
    port = 5432 if u.port is None else u.port
    if port < 1:
        raise ValueError('invalid database port')
    env = dict(ENV, PGHOST=u.hostname, PGPORT=str(port), PGDATABASE=db, PGUSER=user, PGPASSWORD=unquote(u.password or ''), PGCONNECT_TIMEOUT='5')
    if 'sslmode' in params:
        env['PGSSLMODE'] = params['sslmode']
    return (u.hostname.lower(), port, db), user, env


def same_backup_endpoint(target, backup_target):
    if target == backup_target:
        return True
    if target[0] != 'localhost' or backup_target[0] != '127.0.0.1' or target[1:] != backup_target[1:]:
        return False
    addresses = {entry[4][0] for entry in socket.getaddrinfo('localhost', None, type=socket.SOCK_STREAM)}
    return '127.0.0.1' in addresses and addresses <= {'127.0.0.1', '::1'}


def run(cmd, env=ENV, sql=None):
    p = subprocess.run(cmd, input=sql, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env, timeout=1800)
    if p.returncode:
        raise ValueError('command failed')
    return p.stdout


def assert_empty_service_cgroup(unit):
    root = CGROUP_ROOT / unit
    try:
        info = root.lstat()
    except FileNotFoundError:
        return
    if not stat.S_ISDIR(info.st_mode):
        raise ValueError('unexpected maintenance cgroup')
    def fail(error):
        raise error
    for directory, subdirs, _ in os.walk(root, topdown=True, onerror=fail, followlinks=False):
        for name in subdirs:
            if not stat.S_ISDIR((Path(directory) / name).lstat().st_mode):
                raise ValueError('unexpected maintenance cgroup')
        if (Path(directory) / 'cgroup.procs').read_text().strip():
            raise ValueError('maintenance processes remain')


def stopped():
    services = ('jiangkong-api.service', 'jiangkong-draft-retention.service',
                'jiangkong-pristine-draft-deletion-receipt-purge.service')
    timers = ('jiangkong-draft-retention.timer', 'jiangkong-pristine-draft-deletion-receipt-purge.timer')
    for unit in services + timers:
        fields = 'LoadState,ActiveState' if unit in timers else 'LoadState,ActiveState,MainPID,ControlPID,ControlGroup,KillMode'
        raw = run(['systemctl', 'show', unit, '--property=' + fields]).decode()
        props = dict(x.split('=', 1) for x in raw.splitlines() if '=' in x)
        if props.get('ActiveState') != 'inactive':
            raise ValueError('maintenance unit not stopped')
        if props.get('LoadState') == 'not-found' and unit != 'jiangkong-api.service':
            if unit in services:
                assert_empty_service_cgroup(unit)
            continue
        if props.get('LoadState') != 'loaded':
            raise ValueError('maintenance unit unavailable')
        if unit in timers:
            continue
        if props.get('MainPID') != '0' or props.get('ControlPID') != '0' or props.get('KillMode') != 'control-group':
            raise ValueError('maintenance service not stopped')
        if props.get('ControlGroup') not in ('', '/system.slice/' + unit):
            raise ValueError('unexpected maintenance cgroup')
        assert_empty_service_cgroup(unit)


def query(env, sql):
    return json.loads(run(['psql', '-X', '-w', '-qAt', '-v', 'ON_ERROR_STOP=1'], env, ('BEGIN READ ONLY; ' + sql + '; ROLLBACK;').encode()))


def backup_identity_sha256(identity, system):
    if not isinstance(identity, list) or len(identity) != 4 or not isinstance(system, str) or not re.fullmatch('[0-9]{1,20}', system):
        raise ValueError('invalid instance identity')
    return hashlib.sha256(json.dumps([identity[0], identity[1], system, identity[3]], separators=(',', ':')).encode()).hexdigest()


def private_file_sha256(path):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        before = os.fstat(fd)
        if not stat.S_ISREG(before.st_mode) or before.st_uid != os.geteuid() or before.st_mode & 0o077 or before.st_nlink != 1:
            raise ValueError('unsafe private file')
        digest = hashlib.sha256()
        while True:
            chunk = os.read(fd, 1024 * 1024)
            if not chunk:
                break
            digest.update(chunk)
        after = os.fstat(fd)
        if (before.st_dev, before.st_ino, before.st_size, before.st_mtime_ns, before.st_ctime_ns) != (after.st_dev, after.st_ino, after.st_size, after.st_mtime_ns, after.st_ctime_ns):
            raise ValueError('private file changed')
        return digest.hexdigest()
    finally:
        os.close(fd)


def capture_frozen_database(guard, target, identity, backup_root):
    """Run the frozen instance-bound local maintenance dump in an empty private directory.

    The result is not a restore or same-point acceptance receipt.
    """
    root = Path(backup_root)
    if not root.is_absolute() or root.resolve() != root or root == ROOT or ROOT in root.parents:
        raise ValueError('unsafe backup directory')
    meta = root.lstat()
    if not stat.S_ISDIR(meta.st_mode) or meta.st_uid != os.geteuid() or meta.st_mode & 0o077 or any(root.iterdir()):
        raise ValueError('unsafe backup directory')
    config_sha = private_file_sha256(BACKUP_DATABASE_ENV)
    source = values(BACKUP_DATABASE_ENV, ('DATABASE_URL',))['DATABASE_URL']
    backup_target, _, backup_env = parse_url(source)
    if not same_backup_endpoint(target, backup_target):
        raise ValueError('backup target mismatch')
    instance = guard()
    if (not isinstance(instance, str) or not re.fullmatch('[a-f0-9]{64}', instance) or
            query(backup_env, IDENTITY_SQL) != identity):
        raise ValueError('backup instance mismatch')
    run(['/bin/bash', str(ROOT / 'scripts/ops/db-backup.sh'), '--maintenance-peer', instance],
        dict(ENV, DB_BACKUP_OFFSITE_REQUIRED='false', BACKUP_DIR=str(root)))
    if (guard() != instance or private_file_sha256(BACKUP_DATABASE_ENV) != config_sha or
            query(backup_env, IDENTITY_SQL) != identity):
        raise ValueError('backup source changed')
    dumps = list(root.glob('jiangkong-*.dump'))
    if len(dumps) != 1:
        raise ValueError('backup artifact unavailable')
    digest = private_file_sha256(dumps[0])
    checksum_path = Path(str(dumps[0]) + '.sha256')
    private_file_sha256(checksum_path)
    if checksum_path.read_text() != digest + '  ' + dumps[0].name + '\n':
        raise ValueError('backup checksum mismatch')
    return {'dumpPath': dumps[0], 'dumpSha256': digest}


def capture_frozen_role_materials(guard, target, identity, runtime, owner, private_root):
    """Capture role definitions without credentials and the runtime ACL projection."""
    if not all(re.fullmatch(r'[a-z_][a-z0-9_]{0,62}', x) for x in (runtime, owner)) or runtime == owner:
        raise ValueError('invalid role mapping')
    root = Path(private_root)
    meta = root.lstat()
    if not root.is_absolute() or root.resolve() != root or not stat.S_ISDIR(meta.st_mode) or meta.st_uid != os.geteuid() or meta.st_mode & 0o077:
        raise ValueError('unsafe role material directory')
    node = shutil.which('node', path=ENV['PATH'])
    if not node:
        raise ValueError('node unavailable')
    guard()
    queries = json.loads(run([node, str(ROOT / 'services/api/prisma/task16-backup-acl-baseline.cjs'), '--source-acl-sql'],
                             sql=json.dumps({'runtime': runtime}).encode()))
    if not isinstance(queries, dict) or set(queries) != {'aclSql', 'roleSql', 'otherAclSql', 'aclObjectsSql', 'extensionSql', 'referenceCatalogSql'} or not all(isinstance(x, str) for x in queries.values()):
        raise ValueError('role snapshot unavailable')
    acl_sql, roles_sql, other_acl_sql, objects_sql, reference_sql = queries['aclSql'], queries['roleSql'], queries['otherAclSql'], queries['aclObjectsSql'], queries['referenceCatalogSql']
    local = dict(ENV, PGHOST='/var/run/postgresql', PGPORT=str(target[1]), PGDATABASE=target[2], PGUSER='postgres')
    sql = "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SET LOCAL TIME ZONE 'UTC'; " + '; '.join(
        (ADMIN_IDENTITY_SQL, roles_sql, acl_sql, other_acl_sql, objects_sql, reference_sql, queries['extensionSql'])) + '; ROLLBACK;'
    raw = run(['/usr/sbin/runuser', '-u', 'postgres', '--', 'psql', '-X', '-w', '-qAt', '-v', 'ON_ERROR_STOP=1'], local, sql.encode())
    lines = raw.decode().splitlines()
    if len(lines) != 8:
        raise ValueError('role snapshot unavailable')
    observed, catalog, selected_runtime, acl, other_acl, objects, reference_catalog, extensions = (
        json.loads(line) if index != 2 else line for index, line in enumerate(lines))
    if not isinstance(observed, list) or len(observed) != 5 or observed[:4] != identity or selected_runtime != runtime:
        raise ValueError('role snapshot instance mismatch')
    if not isinstance(catalog, dict) or not isinstance(catalog.get('roles'), list) or not isinstance(catalog.get('memberships'), list):
        raise ValueError('role snapshot unavailable')
    def ident(value):
        if not isinstance(value, str) or not value or '\x00' in value or len(value.encode()) > 63:
            raise ValueError('invalid role snapshot')
        return '"' + value.replace('"', '""') + '"'
    names = [row.get('name') for row in catalog['roles'] if isinstance(row, dict)]
    if len(names) != len(catalog['roles']) or len(set(names)) != len(names) or not {'postgres', runtime, owner}.issubset(names):
        raise ValueError('invalid role snapshot')
    lines = ['CREATE ROLE postgres;']
    for role in catalog['roles']:
        name = role['name']; ident(name)
        if name != 'postgres': lines.append('CREATE ROLE ' + ident(name) + ';')
        flags = [('super', 'SUPERUSER'), ('inherit', 'INHERIT'), ('createRole', 'CREATEROLE'), ('createDb', 'CREATEDB'),
                 ('login', 'LOGIN'), ('replication', 'REPLICATION'), ('bypass', 'BYPASSRLS')]
        if any(type(role.get(key)) is not bool for key, _ in flags) or type(role.get('limit')) is not int or role['limit'] < -1:
            raise ValueError('invalid role snapshot')
        options = [('' if role[key] else 'NO') + option for key, option in flags]
        options.append('CONNECTION LIMIT ' + str(role['limit']))
        if role.get('until') is not None:
            if not isinstance(role['until'], str): raise ValueError('invalid role snapshot')
            options.append("VALID UNTIL '" + role['until'].replace("'", "''") + "'")
        lines.append('ALTER ROLE ' + ident(name) + ' WITH ' + ' '.join(options) + ';')
    for member in catalog['memberships']:
        if not isinstance(member, dict) or any(type(member.get(key)) is not bool for key in ('admin', 'inherit', 'set')):
            raise ValueError('invalid role snapshot')
        lines.append('GRANT ' + ident(member.get('role')) + ' TO ' + ident(member.get('member')) + ' WITH ' +
                     ', '.join(key.upper() + ' ' + str(member[key]).upper() for key in ('admin', 'inherit', 'set')) +
                     ' GRANTED BY ' + ident(member.get('grantor')) + ';')
    if not isinstance(acl, dict) or not all(isinstance(rows, list) for rows in (other_acl, objects, reference_catalog, extensions)): raise ValueError('invalid ACL snapshot')
    guard()
    payloads = {'globals.sql': ('\n'.join(lines) + '\n').encode(), 'catalog.json': json.dumps(
        {'runtime': runtime, 'owner': owner, 'runtimeExists': True, 'apiExists': True, 'apiRole': runtime,
         'aclSource': acl, 'otherAclSource': other_acl, 'aclObjectsSource': objects, 'roleSource': catalog,
         'referenceCatalog': reference_catalog, 'extensionSource': extensions}, sort_keys=True, separators=(',', ':')).encode()}
    for name, data in payloads.items():
        fd = os.open(root / name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
        with os.fdopen(fd, 'wb') as output: output.write(data)
    return {'globalsPath': root / 'globals.sql', 'globalsSha256': hashlib.sha256(payloads['globals.sql']).hexdigest(),
            'catalogPath': root / 'catalog.json', 'catalogSha256': hashlib.sha256(payloads['catalog.json']).hexdigest()}


def writer_sql(runtime, owner):
    if not all(re.fullmatch(r'[a-z_][a-z0-9_]{0,62}', role) for role in (runtime, owner)):
        raise ValueError('invalid role')
    return ("SELECT json_build_object('writers',count(*) FILTER (WHERE backend_type='client backend' AND pid<>pg_backend_pid() AND (backend_xid IS NOT NULL OR usename IN ('" + runtime + "','" + owner + "')))) FROM pg_stat_activity WHERE datname=current_database()")


def admin_observation_sql(runtime, owner):
    return ("SELECT json_build_object('identity', (" + ADMIN_IDENTITY_SQL + "), 'writers', (" + writer_sql(runtime, owner) + ") -> 'writers', "
            "'ownerOid',(SELECT datdba::text FROM pg_database WHERE datname=current_database()), "
            "'namespaceOid',(SELECT oid::text FROM pg_namespace WHERE nspname='public'), "
            "'adminPeer', COALESCE(current_user=session_user AND current_user::regrole::oid=10 "
            "AND inet_client_addr() IS NULL AND inet_server_addr() IS NULL AND system_user='peer:'||current_user "
            "AND EXISTS(SELECT 1 FROM pg_roles WHERE oid=current_user::regrole::oid AND rolsuper),false))")


def inspect_frozen_cos():
    """Read fixed business-bucket controls; this alone is not a freeze proof."""
    raw = run(['/usr/bin/python3', str(ROOT / 'scripts/ops/controlled-cos-preflight.py'), 'backup-reader', 'frozen-controls'])
    result = json.loads(raw)
    if (not isinstance(result, dict) or result.get('status') != 'completed-readonly-frozen-cos-controls'
            or result.get('profile') != 'backup-reader' or result.get('productionMutation') is not False
            or result.get('objectsDownloaded') is not False or not isinstance(result.get('observations'), dict)):
        raise ValueError('COS controls unavailable')
    observations = result['observations']

    def xml_control(name, expected, allow_absent=False):
        value = observations.get(name)
        absent_codes = {'lifecycle': 'NoSuchLifecycleConfiguration', 'replication': 'ReplicationConfigurationNotFoundError'}
        if (allow_absent and isinstance(value, dict) and value.get('configurationAbsent') is True
                and value.get('httpStatus') == 404 and value.get('errorCode') == absent_codes.get(name)):
            return None
        if not isinstance(value, str) or len(value) > 262144 or '<!' in value:
            raise ValueError('COS controls unavailable')
        root = ET.fromstring(value)
        if root.tag.split('}')[-1] != expected:
            raise ValueError('COS controls unavailable')
        return root

    def children(node, name):
        return [item for item in node if item.tag.split('}')[-1] == name]

    normalized = {}
    for name, root_name in (('lifecycle', 'LifecycleConfiguration'), ('replication', 'ReplicationConfiguration')):
        root = xml_control(name, root_name, True)
        if root is None:
            normalized[name] = 'absent'
        else:
            normalized[name] = observations[name]
            allowed = {'Rule'} if name == 'lifecycle' else {'Rule', 'Role'}
            if any(item.tag.split('}')[-1] not in allowed for item in root):
                raise ValueError('COS controls unavailable')
            for rule in children(root, 'Rule'):
                status = children(rule, 'Status')
                if len(status) != 1 or status[0].text != 'Disabled':
                    raise ValueError('COS internal writer active')
    versioning = xml_control('versioning', 'VersioningConfiguration')
    statuses = children(versioning, 'Status')
    if len(statuses) != 1 or statuses[0].text != 'Enabled':
        raise ValueError('COS versioning unavailable')
    uploads = xml_control('uploads', 'ListMultipartUploadsResult')
    truncated = children(uploads, 'IsTruncated')
    if children(uploads, 'Upload') or len(truncated) != 1 or truncated[0].text != 'false':
        raise ValueError('COS uploads not drained')
    source_sha = observations.get('configSha256')
    if not isinstance(source_sha, str) or not re.fullmatch(r'[a-f0-9]{64}', source_sha):
        raise ValueError('COS configuration unavailable')
    # Only the control digests leave this private read.
    normalized.update({key: observations[key] for key in ('versioning', 'uploads')})
    controls_sha = hashlib.sha256(json.dumps(normalized, sort_keys=True, separators=(',', ':')).encode()).hexdigest()
    return {'controlsSha256': controls_sha, 'configSha256': source_sha}


def capture_frozen_cos(guard, candidate, inventory, backup_root, restore_root, inventory_sha256):
    """Capture and restore the fixed bucket while repeatedly checking the freeze.

    This provides a verified artifact, not a production migration admission:
    independent proof of an uninterrupted freeze and the paired DB is required.
    """
    if not re.fullmatch(r'[a-f0-9]{40}', candidate):
        raise ValueError('invalid candidate')
    if not isinstance(inventory_sha256, str) or not re.fullmatch(r'[a-f0-9]{64}', inventory_sha256) or private_file_sha256(inventory) != inventory_sha256:
        raise ValueError('inventory changed')
    node = shutil.which('node', path=ENV['PATH'])
    if not node:
        raise ValueError('node unavailable')
    guard()
    before = inspect_frozen_cos()
    guard()
    result = json.loads(run([node, str(ROOT / 'scripts/ops/private-object-backup.mjs'),
        'capture-and-verify', '--inventory', str(inventory), '--storage-env-file', '/etc/jiangkong/db-backup.env',
        '--storage-profile', 'existing-backup-reader', '--storage-env-sha256', before['configSha256'],
        '--backup-root', str(backup_root), '--restore-root', str(restore_root), '--scope', 'complete-bucket',
        '--candidate-sha', candidate, '--confirm', 'CAPTURE_AND_VERIFY_PRIVATE_OBJECT_BACKUP_' + candidate]))
    guard()
    after = inspect_frozen_cos()
    guard()
    if before != after or private_file_sha256(inventory) != inventory_sha256:
        raise ValueError('COS controls changed')
    if (not isinstance(result, dict) or result.get('status') != 'passed'
            or result.get('mode') != 'capture-and-verify' or result.get('candidateSha') != candidate
            or result.get('captureScope') != 'complete-bucket' or result.get('restoreStatus') != 'passed'
            or result.get('productionWriteExecuted') is not False
            or type(result.get('versionCount')) is not int or result['versionCount'] < 0
            or type(result.get('deleteMarkerCount')) is not int or result['deleteMarkerCount'] < 0
            or type(result.get('uniqueObjectCount')) is not int or result['uniqueObjectCount'] < 0
            or result.get('restoredVersionCount') != result['versionCount']
            or not isinstance(result.get('manifestSha256'), str)
            or not re.fullmatch(r'[a-f0-9]{64}', result['manifestSha256'])):
        raise ValueError('COS restore unverified')
    return {'manifestSha256': result['manifestSha256'], 'controlsSha256': before['controlsSha256'],
            'versionCount': result['versionCount'], 'deleteMarkerCount': result['deleteMarkerCount'],
            'uniqueObjectCount': result['uniqueObjectCount']}


class _RestoreInterrupted(Exception):
    pass


def interruptible_restore(fn):
    @functools.wraps(fn)
    def wrapped(*args, **kwargs):
        if threading.current_thread() is not threading.main_thread():
            raise ValueError('restore requires main thread')
        previous = signal.getsignal(signal.SIGTERM)
        state = {'starting': True, 'pending': False}
        def interrupt(_signum, _frame):
            # Defer termination across temporary-directory and child creation,
            # so the parent owns the child handle before cleanup starts.
            if state['starting']:
                state['pending'] = True
                return
            signal.signal(signal.SIGTERM, signal.SIG_IGN)
            # subprocess selectors catch InterruptedError while polling pipes.
            raise _RestoreInterrupted()
        signal.signal(signal.SIGTERM, interrupt)
        try:
            kwargs['_interrupt_state'] = state
            return fn(*args, **kwargs)
        except _RestoreInterrupted:
            raise InterruptedError('isolated restore interrupted; outcome unknown') from None
        finally:
            signal.signal(signal.SIGTERM, previous)
    return wrapped


def enter_native_restore(root):
    """PID 1 of a private Linux mount, network, IPC and PID namespace."""
    if (sys.platform != 'linux' or os.geteuid() != 0 or os.getpid() != 1 or
            root.parent != Path('/tmp') or not root.name.startswith('jg-frozen-restore-') or
            root.resolve() != root or root.stat().st_uid != 0 or root.stat().st_mode & 0o077 or any(root.iterdir())):
        raise ValueError('private native restore namespace required')
    account = pwd.getpwnam('nobody')
    if account.pw_uid == 0 or account.pw_uid == pwd.getpwnam('postgres').pw_uid or account.pw_gid == 0:
        raise ValueError('separate restore identity required')
    node = shutil.which('node', path=ENV['PATH'])
    if not node:
        raise ValueError('node unavailable')

    def mount(*args):
        subprocess.run(['/usr/bin/mount', *args], check=True, env=ENV,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=15)

    # The database and its socket live in this namespace alone. The server
    # sees distribution binaries and its scratch volume, never host PGDATA,
    # service configuration, backup sources, sockets or the checkout.
    mount('-t', 'tmpfs', '-o', 'mode=0755,size=2g,nosuid,nodev', 'tmpfs', str(root))
    (root / 'usr').mkdir()
    (root / 'usr').chmod(0o755)
    for name in ('usr/bin', 'usr/lib', 'usr/lib64', 'usr/sbin', 'usr/share', 'lib', 'lib64', 'bin', 'sbin'):
        source, target = Path('/') / name, root / name
        if source.is_symlink():
            target.symlink_to(os.readlink(source))
        elif source.is_dir():
            target.mkdir()
            mount('-o', 'bind,ro,nosuid,nodev', str(source), str(target))
    for name in ('etc', 'dev', 'dev/shm', 'tmp', 'work'):
        (root / name).mkdir()
    for name in ('etc', 'dev'):
        (root / name).chmod(0o755)
    for name in ('null', 'zero', 'random', 'urandom'):
        target = root / 'dev' / name
        target.touch()
        mount('--bind', '/dev/' + name, str(target))
    (root / 'dev/shm').chmod(0o1777)
    (root / 'tmp').chmod(0o1777)
    (root / 'work').chmod(0o700)
    os.chown(root / 'work', account.pw_uid, account.pw_gid)
    (root / 'etc/passwd').write_text(f'root:x:0:0::/:/bin/false\njg_restore:x:{account.pw_uid}:{account.pw_gid}::/work:/bin/false\n')
    (root / 'etc/group').write_text(f'root:x:0:\njg_restore:x:{account.pw_gid}:\n')
    for name in ('etc/passwd', 'etc/group'):
        (root / name).chmod(0o644)
    os.execve(node, [node, str(ROOT / 'services/api/prisma/task16-backup-acl-baseline.cjs'),
                     '--observe-frozen-restore'], ENV)


@interruptible_restore
def observe_isolated_database_restore(guard, candidate, dump, globals_file, catalog_file, *, references=None, timeout_seconds=1800, _interrupt_state):
    """Run the fixed isolated restore child; this is not freeze admission."""
    if not re.fullmatch(r'[a-f0-9]{40}', candidate):
        raise ValueError('invalid candidate')
    if not isinstance(timeout_seconds, (int, float)) or isinstance(timeout_seconds, bool) or not 0 < timeout_seconds <= 1800:
        raise ValueError('invalid restore timeout')
    files = {'dump': Path(dump), 'globals': Path(globals_file), 'catalog': Path(catalog_file)}
    if any(not file.is_absolute() for file in files.values()):
        raise ValueError('invalid restore material')
    guard()
    hashes = {name: private_file_sha256(file) for name, file in files.items()}
    request = {'sourceSha': candidate}
    for name, file in files.items():
        request[name + 'Path'] = str(file)
        request[name + 'Sha256'] = hashes[name]
    if references is not None:
        if (not isinstance(references, dict) or set(references) != {'manifestPath', 'manifestSha256', 'restoreRoot'}
                or not isinstance(references['manifestSha256'], str) or not re.fullmatch(r'[a-f0-9]{64}', references['manifestSha256'])
                or not all(Path(references[key]).is_absolute() for key in ('manifestPath', 'restoreRoot'))
                or private_file_sha256(references['manifestPath']) != references['manifestSha256']):
            raise ValueError('reference materials unavailable')
        request.update({key: str(value) for key, value in references.items()})
    token = secrets.token_hex(32)
    temp = Path(tempfile.mkdtemp(prefix='jg-frozen-restore-', dir='/tmp'))
    request.update(runToken=token, tempPath=str(temp))
    child = None
    try:
        if _interrupt_state['pending']:
            _interrupt_state['starting'] = False
            signal.signal(signal.SIGTERM, signal.SIG_IGN)
            raise InterruptedError('isolated restore interrupted; outcome unknown')
        command = ['/usr/bin/unshare', '--mount', '--net', '--ipc', '--pid', '--fork', '--kill-child=KILL',
                   '--mount-proc', '--propagation', 'private', '--', sys.executable, str(Path(__file__).resolve()),
                   '--native-restore-worker', str(temp)]
        child = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                 env=ENV, start_new_session=True)
        _interrupt_state['starting'] = False
        if _interrupt_state['pending']:
            signal.signal(signal.SIGTERM, signal.SIG_IGN)
            raise InterruptedError('isolated restore interrupted; outcome unknown')
        try:
            output, error_output = child.communicate(json.dumps(request, separators=(',', ':')).encode(), timeout=timeout_seconds)
        except subprocess.TimeoutExpired:
            os.killpg(child.pid, signal.SIGTERM)
            try:
                child.wait(timeout=10)
            except subprocess.TimeoutExpired:
                os.killpg(child.pid, signal.SIGKILL)
                child.wait(timeout=10)
            raise ValueError('isolated restore outcome unknown')
        if child.returncode != 0:
            match = re.fullmatch(rb'STATE=ISOLATED_RESTORE_UNAVAILABLE;CLASS=(INPUT|FILE|DIGEST|ROLES|IMAGE|ISOLATED|TARGET|TARGET_SQL_UNKNOWN|OUTPUT|ACL_MISMATCH|ROLES_MISMATCH|RESTORE_LEDGER|REFERENCE_FAILED|REFERENCES_INCOMPLETE|CLEANUP_UNKNOWN|UNKNOWN)\n', error_output)
            raise ValueError('isolated restore failed: ' + (match.group(1).decode() if match else 'UNKNOWN'))
        result = json.loads(output)
    finally:
        # unshare kills its namespace init on parent death. Linux terminates
        # the rest of that PID namespace, including the postgres server.
        if child is not None and child.poll() is None:
            os.killpg(child.pid, signal.SIGTERM)
            try:
                child.wait(timeout=10)
            except subprocess.TimeoutExpired:
                os.killpg(child.pid, signal.SIGKILL)
                child.wait(timeout=10)
        if child is not None:
            for stream in (getattr(child, 'stdin', None), getattr(child, 'stdout', None), getattr(child, 'stderr', None)):
                if stream is not None and not stream.closed:
                    stream.close()
        if temp.exists():
            meta = temp.lstat()
            if not stat.S_ISDIR(meta.st_mode) or meta.st_uid != os.geteuid() or meta.st_mode & 0o077:
                raise ValueError('isolated cleanup unknown')
            if any(temp.iterdir()):
                raise ValueError('isolated cleanup unknown')
            temp.rmdir()
    guard()
    if any(private_file_sha256(file) != hashes[name] for name, file in files.items()):
        raise ValueError('restore material changed')
    if references is not None and private_file_sha256(references['manifestPath']) != references['manifestSha256']:
        raise ValueError('reference materials changed')
    if (not isinstance(result, dict) or result.get('status') != 'ISOLATED_RESTORE_OBSERVED_NOT_ADMISSION'
            or result.get('sourceSha') != candidate or any(result.get(name + 'Sha256') != digest for name, digest in hashes.items())
            or type(result.get('completedMigrations')) is not int or result['completedMigrations'] < 1
            or any(not isinstance(result.get(key), str) or not re.fullmatch(r'[a-f0-9]{64}', result[key])
                   for key in ('ledgerSha256', 'aclSha256'))):
        raise ValueError('isolated restore unverified')
    if references is not None and (result.get('referencesStatus') != 'RECOVERED_KNOWN_REFERENCES_CHECKED_NOT_ADMISSION'
            or result.get('omittedSourceCount') != 0 or any(type(result.get(key)) is not int or result[key] < 0
                for key in ('referenceCount', 'verifiedBlobCount', 'deleteMarkerCount', 'historicallyAbsentSourceCount'))
            or not isinstance(result.get('historicallyAbsentSourcesSha256'), str)
            or not re.fullmatch(r'[a-f0-9]{64}', result['historicallyAbsentSourcesSha256'])):
        raise ValueError('file references incomplete')
    return result


def capture_and_observe_frozen_database(guard, target, identity, runtime, owner, backup_root, candidate):
    """Keep dump, role/ACL capture and isolated restore in this session."""
    if not re.fullmatch(r'[a-f0-9]{40}', candidate):
        raise ValueError('invalid candidate')
    backup = capture_frozen_database(guard, target, identity, backup_root)
    roles = capture_frozen_role_materials(guard, target, identity, runtime, owner, backup_root)
    result = observe_isolated_database_restore(guard, candidate, backup['dumpPath'], roles['globalsPath'], roles['catalogPath'])
    if (result['dumpSha256'] != backup['dumpSha256'] or result['globalsSha256'] != roles['globalsSha256']
            or result['catalogSha256'] != roles['catalogSha256']):
        raise ValueError('freeze materials changed')
    guard()
    return result


def export_frozen_inventory(guard, target, identity, candidate, output, *, include_backup_role=False):
    """Export FileObject rows using the same frozen backup identity."""
    if not re.fullmatch(r'[a-f0-9]{40}', candidate):
        raise ValueError('invalid candidate')
    node = shutil.which('node', path=ENV['PATH'])
    if not node:
        raise ValueError('node unavailable')
    config_sha = private_file_sha256(BACKUP_DATABASE_ENV)
    raw = values(BACKUP_DATABASE_ENV, ('DATABASE_URL',))['DATABASE_URL']
    backup_target, backup_role, backup_env = parse_url(raw)
    if not same_backup_endpoint(target, backup_target):
        raise ValueError('inventory target mismatch')
    guard()
    if query(backup_env, IDENTITY_SQL) != identity:
        raise ValueError('inventory instance mismatch')
    command = [node, str(ROOT / 'scripts/ops/export-private-object-inventory.mjs'), candidate, config_sha, str(output)]
    result = json.loads(run(command, dict(ENV, CONTROLLED_INVENTORY_CONFIRM=candidate + ':' + config_sha)))
    guard()
    if private_file_sha256(BACKUP_DATABASE_ENV) != config_sha or query(backup_env, IDENTITY_SQL) != identity:
        raise ValueError('inventory source changed')
    if (not isinstance(result, dict) or result.get('freezeVerified') is not False
            or type(result.get('recordCount')) is not int or result['recordCount'] < 1
            or not isinstance(result.get('inventorySha256'), str)
            or not re.fullmatch(r'[a-f0-9]{64}', result['inventorySha256'])
            or private_file_sha256(output) != result['inventorySha256']):
        raise ValueError('inventory unverified')
    return (result['inventorySha256'], backup_role, config_sha) if include_backup_role else result['inventorySha256']


def read_frozen_catalog(path, expected_sha256):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        before = os.fstat(fd)
        if (not stat.S_ISREG(before.st_mode) or before.st_uid != os.geteuid() or before.st_mode & 0o077 or
                before.st_nlink != 1 or before.st_size > 16 * 1024 * 1024):
            raise ValueError('unsafe frozen catalog')
        with os.fdopen(os.dup(fd), 'rb') as stream:
            raw = stream.read(16 * 1024 * 1024 + 1)
        after = os.fstat(fd)
        stamp = lambda st: (st.st_dev, st.st_ino, st.st_size, st.st_mtime_ns, st.st_ctime_ns)
        if len(raw) != before.st_size or stamp(before) != stamp(after) or hashlib.sha256(raw).hexdigest() != expected_sha256:
            raise ValueError('frozen catalog changed')
        value = json.loads(raw)
        if not isinstance(value, dict) or not isinstance(value.get('aclSource'), dict):
            raise ValueError('invalid frozen catalog')
        return value
    finally:
        os.close(fd)


def assert_frozen_candidate(candidate):
    if not re.fullmatch(r'[a-f0-9]{40}', candidate):
        raise ValueError('invalid candidate')
    if run(['git', '-C', str(ROOT), 'rev-parse', 'HEAD']).decode().strip() != candidate:
        raise ValueError('candidate mismatch')
    if run(['git', '-C', str(ROOT), 'status', '--porcelain=v1', '--untracked-files=all']).strip():
        raise ValueError('candidate checkout changed')


def prepared_runtime_installer(candidate, run_id):
    if not re.fullmatch('[a-f0-9]{40}', candidate) or not re.fullmatch('[a-z0-9-]{1,60}', run_id):
        raise ValueError('invalid runtime install target')
    directory = Path('/var/lib/jiangkong-controlled-launch') / ('artifact-input-' + candidate)
    info = directory.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o077:
        raise ValueError('unsafe runtime installer directory')
    installer = directory / 'release.sh'
    info = installer.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o077 or info.st_nlink != 1:
        raise ValueError('unsafe runtime installer')
    ready = directory.parent / ('artifacts-' + candidate) / 'READY'
    info = ready.lstat()
    if (not stat.S_ISREG(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o077 or
            ready.read_text().strip() != candidate):
        raise ValueError('candidate runtime is not ready')
    return installer


def prepare_frozen_capture(guard, target, identity, runtime, owner, candidate, db_root, inventory, cos_backup_root, cos_restore_root):
    """Return scoped material evidence, never permission to migrate."""
    # A new attempt invalidates prior observations, including when it fails.
    _frozen_captures.clear()
    assert_frozen_candidate(candidate)
    identity_sha = guard()
    if not isinstance(identity_sha, str) or not re.fullmatch(r'[a-f0-9]{64}', identity_sha):
        raise ValueError('freeze identity unavailable')
    started_at = datetime.now(timezone.utc).isoformat()
    before = inspect_frozen_cos()
    guard()
    database = capture_frozen_database(guard, target, identity, db_root)
    roles = capture_frozen_role_materials(guard, target, identity, runtime, owner, db_root)
    inventory_sha, backup_role, backup_config_sha = export_frozen_inventory(guard, target, identity, candidate, inventory, include_backup_role=True)
    cos = capture_frozen_cos(guard, candidate, inventory, cos_backup_root, cos_restore_root, inventory_sha)
    restored = observe_isolated_database_restore(guard, candidate, database['dumpPath'], roles['globalsPath'], roles['catalogPath'],
        references={'manifestPath': str(Path(cos_backup_root).resolve() / 'private-object-backup-manifest.json'),
                    'manifestSha256': cos['manifestSha256'], 'restoreRoot': str(Path(cos_restore_root).resolve())})
    if (restored['dumpSha256'] != database['dumpSha256'] or restored['globalsSha256'] != roles['globalsSha256']
            or restored['catalogSha256'] != roles['catalogSha256']):
        raise ValueError('freeze materials changed')
    guard()
    after = inspect_frozen_cos()
    guard()
    if (before != after or cos['controlsSha256'] != before['controlsSha256']
            or cos['deleteMarkerCount'] != restored['deleteMarkerCount']
            or restored['verifiedBlobCount'] > cos['versionCount']):
        raise ValueError('COS controls changed')
    assert_frozen_candidate(candidate)
    if guard() != identity_sha:
        raise ValueError('freeze identity changed')
    catalog = read_frozen_catalog(roles['catalogPath'], roles['catalogSha256'])
    if (catalog.get('runtime') != runtime or catalog.get('owner') != owner or
            private_file_sha256(BACKUP_DATABASE_ENV) != backup_config_sha):
        raise ValueError('frozen catalog identity mismatch')
    receipt = {'status': 'FROZEN_MATERIALS_RECOVERED_NOT_ADMISSION', 'executionAllowed': False,
            'candidateSha': candidate, 'backupIdentitySha256': identity_sha,
            'startedAt': started_at, 'completedAt': datetime.now(timezone.utc).isoformat(),
            'database': {'dumpSha256': database['dumpSha256'], 'globalsSha256': roles['globalsSha256'],
                         'catalogSha256': roles['catalogSha256'], 'ledgerSha256': restored['ledgerSha256'],
                         'aclSha256': restored['aclSha256'], 'completedMigrations': restored['completedMigrations']},
            'attachments': {'inventorySha256': inventory_sha, 'manifestSha256': cos['manifestSha256'],
                            'controlsSha256': cos['controlsSha256'], 'objectCount': cos['uniqueObjectCount'],
                            'versionCount': cos['versionCount'], 'deleteMarkerCount': cos['deleteMarkerCount'],
                            'verifiedBlobCount': restored['verifiedBlobCount'], 'knownReferenceCount': restored['referenceCount'],
                            'historicallyAbsentSourceCount': restored['historicallyAbsentSourceCount'],
                            'historicallyAbsentSourcesSha256': restored['historicallyAbsentSourcesSha256']},
            'scope': {'knownReferencesOnly': True, 'unregisteredJsonAssessed': False,
                      'databaseAclCoverage': 'public_relations_columns_routines_types_schema_languages_database_defaults_and_roles',
                      'otherDatabaseObjectsAssessed': False,
                      'migrationPrefixValidated': False, 'businessLedgersReconciled': False,
                      'deleteMarkersReplayedToCos': False, 'isolatedRestoreCleaned': True},
            'controls': {'externalWriters': 'user_confirmed_none', 'inFlightDrain': 'maintenance_checklist_required_not_verified',
                         'serviceAndDatabase': 'checked_at_boundaries', 'cosControls': 'checked_at_boundaries',
                         'continuousMonitoring': False}}
    _frozen_captures[id(receipt)] = (receipt, candidate, identity_sha, tuple(identity), guard,
                                     backup_role, catalog['aclSource'], database['dumpSha256'], backup_config_sha)
    return receipt


def observe_frozen_production_target(guard, receipt, identity, owner_env, admin_env, source, *, use_peer=False):
    """Read-only target observation bound to this process's completed freeze.

    Neither the frozen receipt nor this observation permits migration.
    """
    record = _frozen_captures.get(id(receipt))
    if not record or record[0] is not receipt or not isinstance(source, dict) or source.get('candidateSha') != record[1]:
        raise ValueError('same-session frozen capture required')
    if (not isinstance(identity, dict) or len(record[3]) != 4 or
            not isinstance(record[3][2], str) or not re.fullmatch(r'[1-9][0-9]{0,4}', record[3][2]) or
            type(identity.get('serverPort')) is not int or not 1 <= identity['serverPort'] <= 65535 or
            identity.get('database') != record[3][0] or identity.get('databaseOid') != str(record[3][1]) or
            str(identity['serverPort']) != record[3][2] or identity.get('started') != record[3][3] or
            backup_identity_sha256(list(record[3]), identity.get('systemIdentifier')) != record[2]):
        raise ValueError('freeze instance mismatch')
    if type(use_peer) is not bool or not isinstance(owner_env, dict):
        raise ValueError('invalid target observation')
    if not use_peer and (not isinstance(admin_env, dict) or not admin_env.get('PGPASSWORD')):
        raise ValueError('administrator TLS credentials unavailable')
    assert_frozen_candidate(record[1])
    if guard() != record[2]:
        raise ValueError('freeze identity changed')
    node = shutil.which('node', path=ENV['PATH'])
    if not node:
        raise ValueError('node unavailable')
    # Only input to the fixed observer travels over stdin. No caller-provided
    # code, credentials in argv, or serialized receipt is accepted.
    method = (".observeProductionTargetPeer(p.identity,p.ownerEnv,p.source);" if use_peer else
              ".observeProductionTarget(p.identity,p.ownerEnv,p.adminEnv,p.source);")
    program = ("const fs=require('node:fs');try{const p=JSON.parse(fs.readFileSync(0,'utf8'));"
               "const r=require('./services/api/prisma/task16-production-archive-supervisor.cjs')" + method +
               "process.stdout.write(JSON.stringify(r));}catch{process.exitCode=1;}")
    payload_data = {'identity': identity, 'ownerEnv': owner_env, 'source': source}
    if not use_peer:
        payload_data['adminEnv'] = admin_env
    payload = json.dumps(payload_data, separators=(',', ':')).encode()
    if len(payload) > 1024 * 1024:
        raise ValueError('observer input too large')
    child = subprocess.run([node, '-e', program], input=payload, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                           env=ENV, cwd=ROOT, timeout=150)
    if child.returncode != 0:
        raise ValueError('target observation failed')
    try:
        result = json.loads(child.stdout)
    except (ValueError, UnicodeDecodeError):
        raise ValueError('target observation failed') from None
    if result != {'status': 'PRODUCTION_TARGET_OBSERVED_NOT_ADMISSION', 'executionAllowed': False}:
        raise ValueError('target observation failed')
    if guard() != record[2]:
        raise ValueError('freeze identity changed')
    assert_frozen_candidate(record[1])
    return result


class StagedMigrationUnavailable(Exception):
    pass


class StagedMigrationOutcomeUnknown(Exception):
    pass


def run_staged_migrations(guard=None, receipt=None, identity=None, candidate=None, *, session=None):
    record = _frozen_captures.get(id(receipt))
    if (not record or record[0] is not receipt or record[4] is not guard or
            record[1] != candidate or record[3] != tuple(identity or ())):
        raise ValueError('same-session frozen capture required')
    # Consume before any future production adapter is entered. A failed or
    # interrupted attempt cannot reuse this observation for another run.
    del _frozen_captures[id(receipt)]
    assert_frozen_candidate(candidate)
    if guard() != record[2]:
        raise ValueError('freeze identity changed')
    if session is None:
        raise StagedMigrationUnavailable()
    if len(record) != 9 or private_file_sha256(BACKUP_DATABASE_ENV) != record[8]:
        raise ValueError('frozen backup configuration changed')
    run_frozen_peer_session(guard, record, session)


@interruptible_restore
def run_frozen_peer_session(guard, record, session, *, _interrupt_state):
    """Drive the fixed peer adapter through a private, phase-acknowledged pipe."""
    node = shutil.which('node', path=ENV['PATH'])
    if not node or not isinstance(session, dict) or set(session) != {'identity', 'ownerEnv', 'databaseUrl', 'runtimeName', 'certificatePath', 'apiUrl', 'tlsHost', 'runId'}:
        raise ValueError('frozen adapter unavailable')
    cert = Path(session['certificatePath'])
    if not cert.is_absolute() or not cert.is_file():
        raise ValueError('archive certificate unavailable')
    validate_archive_hostname(session['tlsHost'], str(cert))
    passwords = generate_archive_runtime_secrets()
    configuration = prepare_archive_runtime_configuration(session['apiUrl'], passwords, str(cert), session['tlsHost'])
    # The fixed child verifies its source and database identities. The parent
    # remains responsible for checking the maintenance window at every phase.
    payload = {'candidate': record[1], 'session': {key: session[key] for key in ('identity', 'ownerEnv', 'databaseUrl', 'runtimeName', 'certificatePath')},
               'capture': {'backupRole': record[5], 'aclSource': record[6], 'dumpSha256': record[7]}}
    child = subprocess.Popen([node, str(ROOT / 'services/api/prisma/task16-production-archive-supervisor.cjs'), '--frozen-peer'], cwd=ROOT, env=ENV, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, bufsize=0, start_new_session=True)
    write_started = False
    completed = False
    phases = ('roles', 'prefix203', 'prefix213', 'prefix262', 'post213', 'window215', 'window218', 'window221', 'prefix262-final', 'archive', 'target', 'voucher-tls', 'prefix354', 'archive-secrets', 'grants')
    def send(value):
        child.stdin.write(json.dumps(value, separators=(',', ':')).encode() + b'\n')
        child.stdin.flush()
    def receive():
        deadline = time.monotonic() + 1800
        line = bytearray()
        while time.monotonic() < deadline:
            ready, _, _ = select.select([child.stdout], [], [], min(30, max(0, deadline - time.monotonic())))
            if not ready:
                continue
            byte = os.read(child.stdout.fileno(), 1)
            if not byte or len(line) >= 1024:
                raise StagedMigrationUnavailable()
            if byte == b'\n':
                message = json.loads(line)
                if isinstance(message, dict) and set(message) == {'reconciliationFailure'}:
                    scope = message['reconciliationFailure']
                    if scope in ('SOURCE', 'PAYMENT', 'BALANCE', 'DEBT', 'APPROVAL', 'SIGNATURE', 'FILE'):
                        print('READONLY_RECONCILIATION_SCOPE=' + scope, file=sys.stderr)
                    raise StagedMigrationUnavailable()
                return message
            line.extend(byte)
        raise StagedMigrationUnavailable()
    try:
        _interrupt_state['starting'] = False
        if _interrupt_state['pending']:
            raise InterruptedError('frozen adapter interrupted')
        send(payload)
        for phase in phases:
            if receive() != {'phase': phase} or guard() != record[2] or private_file_sha256(BACKUP_DATABASE_ENV) != record[8]:
                raise StagedMigrationUnavailable()
            validate_archive_hostname(session['tlsHost'], str(cert))
            if phase == 'archive-secrets':
                send(passwords)
            elif phase == 'grants':
                _, user, runtime_env = parse_url(session['apiUrl'])
                if user != session['runtimeName'] or not runtime_env['PGPASSWORD']:
                    raise StagedMigrationUnavailable()
                send(runtime_env['PGPASSWORD'])
            else:
                if phase == 'roles':
                    write_started = True
                send(True)
        if receive() != {'status': 'complete'}:
            raise StagedMigrationUnavailable()
        child.stdin.close()
        if child.wait(timeout=30) != 0:
            raise StagedMigrationUnavailable()
        completed = True
    except Exception as error:
        if write_started:
            raise StagedMigrationOutcomeUnknown() from None
        raise StagedMigrationUnavailable() from error
    finally:
        if not child.stdin.closed:
            child.stdin.close()
        if not completed:
            try:
                os.killpg(child.pid, signal.SIGTERM)
            except ProcessLookupError:
                pass
            try:
                child.wait(timeout=30)
            except subprocess.TimeoutExpired:
                try:
                    os.killpg(child.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                child.wait()
        child.stdout.close()
    if guard() != record[2]:
        raise StagedMigrationOutcomeUnknown()
    validate_archive_hostname(session['tlsHost'], str(cert))
    # Preserve the original post-migration application grants and verifier.
    # Each command runs only inside the same checked maintenance window; a
    # failed or interrupted command has an unknown write outcome.
    helper = str(ROOT / 'scripts/ops/frozen-owner-psql.py')
    grant_env = dict(ENV, DATABASE_OWNER_URL=session['databaseUrl'], OPERATING_LEDGER_RUNTIME_ROLE=session['runtimeName'],
                     OPERATING_LEDGER_OWNER_PSQL_SCRIPT=helper)
    try:
        for filename in ('employee-onboarding-runtime-grants.sql', 'general-procurement-runtime-grants.sql', 'contract-bank-verification-runtime-grants.sql'):
            if guard() != record[2]:
                raise ValueError('freeze identity changed')
            run([helper, '--set=ON_ERROR_STOP=1', '--file=' + str(ROOT / 'services/api/prisma' / filename)], grant_env)
        if guard() != record[2]:
            raise ValueError('freeze identity changed')
        run([str(ROOT / 'scripts/ops/grant-project-participating-company-fence-runtime-role.sh')],
            dict(grant_env, ALLOW_PROJECT_PARTICIPANT_FENCE_ROLE_GRANT='true'))
        if guard() != record[2]:
            raise ValueError('freeze identity changed')
        run([helper, '--set=ON_ERROR_STOP=1', '--file=' + str(ROOT / 'services/api/prisma/operating-ledger-v2-runtime-grants.sql')], grant_env)
        if guard() != record[2]:
            raise ValueError('freeze identity changed')
        run([str(ROOT / 'scripts/ops/verify-operating-ledger-runtime-role.sh')], grant_env)
        if guard() != record[2]:
            raise ValueError('freeze identity changed')
        assert_frozen_candidate(record[1])
        installer = prepared_runtime_installer(record[1], session['runId'])
        run(['/bin/bash', str(installer), 'install', record[1], session['runId']])
        if guard() != record[2]:
            raise ValueError('freeze identity changed')
    except Exception:
        raise StagedMigrationOutcomeUnknown() from None
    verify_archive_runtime_start(configuration)


def run_isolated_session(candidate, image, *, archive_secrets=False):
    # This path only drives the existing synthetic, network-isolated target.
    # It does not read production configuration or claim a frozen backup.
    if (type(archive_secrets) is not bool or not re.fullmatch(r'[a-f0-9]{40}', candidate) or
            not re.fullmatch(r'sha256:[a-f0-9]{64}', image)):
        raise ValueError('invalid isolated source')
    node = shutil.which('node', path=ENV['PATH'])
    if not node:
        raise ValueError('node unavailable')
    group = 'archive_secrets_isolated' if archive_secrets else 'issue413_construction_paid'
    command = [node, str(ROOT / 'services/api/prisma/run-task16-synthetic197-ci.cjs'), candidate, image, group]
    child = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                             env=dict(ENV, JG_FROZEN_SYNTHETIC_SESSION='1'), bufsize=0)
    def receive():
        deadline = time.monotonic() + 1800
        data = bytearray()
        while time.monotonic() < deadline:
            ready, _, _ = select.select([child.stdout], [], [], min(30, max(0, deadline - time.monotonic())))
            if not ready:
                continue
            byte = os.read(child.stdout.fileno(), 1)
            if not byte or len(data) >= 65536:
                raise ValueError('isolated session stopped')
            if byte == b'\n':
                return json.loads(data)
            data.extend(byte)
        raise ValueError('isolated session timed out')
    try:
        phases = ('prefix203', 'prefix213', 'prefix262', 'archive', 'target', 'archive-secrets') if archive_secrets else ('prefix203', 'prefix213', 'prefix262', 'archive', 'target', 'grants', 'verify')
        passwords = None
        for phase in phases:
            if receive() != {'phase': phase}:
                raise ValueError('isolated stage mismatch')
            if phase == 'archive-secrets':
                passwords = generate_archive_runtime_secrets()
                child.stdin.write(json.dumps(passwords, separators=(',', ':')).encode() + b'\n')
            else:
                child.stdin.write(b'continue\n')
            child.stdin.flush()
        result = receive()
        rows = result.get('results') if isinstance(result, dict) else None
        expected_status = 'SYNTHETIC_ARCHIVE_SECRETS_CHECKED_NOT_ADMISSION' if archive_secrets else 'ISOLATED_CANDIDATE_CHECKED_NOT_ADMISSION'
        if (result.get('group') != group or not isinstance(rows, list) or len(rows) != 1 or
                rows[0].get('sourceSha') != candidate or rows[0].get('status') != expected_status or
                rows[0].get('productionReady') is not False or rows[0].get('executionAllowed') is not False or
                (not archive_secrets and rows[0].get('issue413', {}).get('status') != 'PASSED_SYNTHETIC_354_ONLY')):
            raise ValueError('isolated result mismatch')
        child.stdin.close()
        if child.wait(timeout=30) != 0:
            raise ValueError('isolated session failed')
    finally:
        if not child.stdin.closed:
            child.stdin.close()
        if child.poll() is None:
            try:
                child.wait(timeout=30)
            except subprocess.TimeoutExpired:
                # Do not kill an in-flight coordinator: it owns the container
                # and must reach its own finally block after stdin closes.
                raise ValueError('isolated cleanup unconfirmed')
    print('STATE=ISOLATED_SYNTHETIC_ONLY')
    return passwords


def main():
    if len(sys.argv) == 3 and sys.argv[1] == '--native-restore-worker':
        return enter_native_restore(Path(sys.argv[2]))
    if len(sys.argv) == 4 and sys.argv[1] == '--isolated-synthetic':
        return run_isolated_session(sys.argv[2], sys.argv[3])
    if len(sys.argv) == 4 and sys.argv[1] == '--isolated-archive-secrets':
        return run_isolated_session(sys.argv[2], sys.argv[3], archive_secrets=True)
    preparing = ((len(sys.argv) == 8 and sys.argv[1] == '--prepare-frozen') or
                 (len(sys.argv) == 11 and sys.argv[1] == '--frozen-migrate'))
    regular = len(sys.argv) == 3 and sys.argv[1] == '--expected-backup-identity-sha256'
    if os.geteuid() != 0 or not (preparing or regular) or not re.fullmatch('[a-f0-9]{64}', sys.argv[2]):
        raise ValueError('root and backup identity required')
    if preparing and not re.fullmatch('[a-f0-9]{40}', sys.argv[3]):
        raise ValueError('invalid candidate')
    expected_backup_identity = sys.argv[2]
    stopped()
    api = values(API_ENV, ('DATABASE_URL', 'OPERATING_LEDGER_RUNTIME_ROLE'))
    migration = values(MIGRATION_ENV, ('DATABASE_MIGRATION_URL',))
    target, runtime, renv = parse_url(api['DATABASE_URL'])
    other, owner, oenv = parse_url(migration['DATABASE_MIGRATION_URL'])
    if target != other or runtime != api['OPERATING_LEDGER_RUNTIME_ROLE'] or owner == runtime:
        raise ValueError('database target mismatch')
    # Observe the actual instance and database through both configured identities.
    identity = query(oenv, IDENTITY_SQL)
    peer_observation = {}
    def guard():
        stopped()
        if query(oenv, IDENTITY_SQL) != identity:
            raise ValueError('database instance changed')
        if query(renv, IDENTITY_SQL) != identity:
            raise ValueError('database instance mismatch')
        if query(oenv, "SELECT json_build_array(current_user=session_user, (SELECT datdba=current_user::regrole::oid FROM pg_database WHERE datname=current_database()))") != [True, True]:
            raise ValueError('migration actor is not owner')
        if query(renv, "SELECT json_build_array(current_user,session_user)") != [runtime, runtime]:
            raise ValueError('runtime identity mismatch')
        # Local postgres sees other sessions' transaction IDs even for a non-superuser actor.
        local = dict(ENV, PGHOST='/var/run/postgresql', PGPORT=str(target[1]), PGDATABASE=target[2], PGUSER='postgres')
        # Bind the writer observation to the instance identity on the same
        # administrator connection and in the same statement.
        observation_sql = admin_observation_sql(runtime, owner)
        observation = json.loads(run(['/usr/sbin/runuser', '-u', 'postgres', '--', 'psql', '-X', '-w', '-qAt', '-v', 'ON_ERROR_STOP=1'], local, ('BEGIN READ ONLY; ' + observation_sql + '; ROLLBACK;').encode()))
        if not isinstance(observation, dict) or set(observation) != {'identity', 'writers', 'adminPeer', 'ownerOid', 'namespaceOid'}:
            raise ValueError('invalid database observation')
        if not all(isinstance(observation[key], str) and re.fullmatch(r'[1-9][0-9]*', observation[key]) for key in ('ownerOid', 'namespaceOid')):
            raise ValueError('invalid database observation')
        if observation['adminPeer'] is not True:
            raise ValueError('administrator peer identity unavailable')
        admin_identity = observation['identity']
        if not isinstance(admin_identity, list) or len(admin_identity) != 5 or admin_identity[:4] != identity:
            raise ValueError('local database instance mismatch')
        if backup_identity_sha256(identity, admin_identity[4]) != expected_backup_identity:
            raise ValueError('backup identity mismatch')
        if type(observation['writers']) is not int or observation['writers'] != 0:
            raise ValueError('writer connections or active write transactions')
        peer_observation.clear()
        peer_observation.update(observation)
        return backup_identity_sha256(identity, admin_identity[4])
    guard()
    if preparing:
        if sys.argv[1] == '--frozen-migrate':
            validate_archive_hostname(sys.argv[9], sys.argv[8])
            prepared_runtime_installer(sys.argv[3], sys.argv[10])
        receipt = prepare_frozen_capture(guard, target, identity, runtime, owner, sys.argv[3], *sys.argv[4:8])
        if sys.argv[1] == '--frozen-migrate':
            print(json.dumps(receipt, sort_keys=True, separators=(',', ':')), flush=True)
            if sys.stdin.readline(64) != 'frozen-backup-verified\n':
                _frozen_captures.pop(id(receipt), None)
                raise ValueError('frozen backup not verified')
            session = {'identity': {'database': identity[0], 'databaseOid': str(identity[1]), 'serverPort': int(identity[2]),
                       'started': identity[3], 'systemIdentifier': peer_observation['identity'][4], 'ownerOid': peer_observation['ownerOid'],
                       'namespaceOid': peer_observation['namespaceOid'], 'ownerName': owner, 'adminOid': '10', 'adminName': 'postgres'},
                       'ownerEnv': oenv, 'databaseUrl': migration['DATABASE_MIGRATION_URL'], 'runtimeName': runtime,
                       'certificatePath': sys.argv[8], 'apiUrl': api['DATABASE_URL'], 'tlsHost': sys.argv[9], 'runId': sys.argv[10]}
            run_staged_migrations(guard, receipt, identity, sys.argv[3], session=session)
            print('STATE=STAGED_MIGRATION_AND_ARCHIVE_SELFTEST_COMPLETE_API_STOPPED')
            return
        print(json.dumps(receipt, sort_keys=True, separators=(',', ':')))
        return receipt
    # No service start/restart, ingress changes or rollback action exists here.
    run_staged_migrations()
    grant_env = dict(ENV, DATABASE_OWNER_URL=migration['DATABASE_MIGRATION_URL'], OPERATING_LEDGER_RUNTIME_ROLE=runtime, OPERATING_LEDGER_OWNER_PSQL_SCRIPT=str(ROOT / 'scripts/ops/frozen-owner-psql.py'))
    helper = str(ROOT / 'scripts/ops/frozen-owner-psql.py')
    for filename in ('employee-onboarding-runtime-grants.sql', 'general-procurement-runtime-grants.sql', 'contract-bank-verification-runtime-grants.sql'):
        guard()
        run([helper, '--set=ON_ERROR_STOP=1', '--file=' + str(ROOT / 'services/api/prisma' / filename)], grant_env)
    guard()
    run([str(ROOT / 'scripts/ops/grant-project-participating-company-fence-runtime-role.sh')], dict(grant_env, ALLOW_PROJECT_PARTICIPANT_FENCE_ROLE_GRANT='true'))
    guard()
    run([helper, '--set=ON_ERROR_STOP=1', '--file=' + str(ROOT / 'services/api/prisma/operating-ledger-v2-runtime-grants.sql')], grant_env)
    guard()
    run([str(ROOT / 'scripts/ops/verify-operating-ledger-runtime-role.sh')], grant_env)
    guard()
    print('STATE=MIGRATED_AND_ROLE_VERIFIED')


if __name__ == '__main__':
    try:
        main()
    except StagedMigrationUnavailable:
        print('STATE=STAGED_MIGRATION_UNAVAILABLE', file=sys.stderr)
        sys.exit(1)
    except StagedMigrationOutcomeUnknown:
        print('STATE=STAGED_MIGRATION_WRITE_OUTCOME_UNKNOWN', file=sys.stderr)
        sys.exit(1)
    except ConfigurationWriteOutcomeUnknown as error:
        print('STATE=CONFIGURATION_' + error.state, file=sys.stderr)
        sys.exit(1)
    except Exception:
        print('STATE=STOPPED_UNKNOWN', file=sys.stderr)
        sys.exit(1)
