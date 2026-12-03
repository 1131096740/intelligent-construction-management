import hashlib
import importlib.util
from io import StringIO
import json
from pathlib import Path
import unittest
import tempfile
import subprocess
import sys
import os
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('frozen', Path(__file__).with_name('frozen-migration.py'))
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)

class FrozenMigrationTest(unittest.TestCase):
    def test_archive_hostname_requires_matching_certificate_and_only_loopback_resolution(self):
        from types import SimpleNamespace
        loopback = [(None, None, None, None, ('127.0.0.1', 0)), (None, None, None, None, ('::1', 0))]
        with patch.object(m.socket, 'getaddrinfo', return_value=loopback), patch.object(m.subprocess, 'run', return_value=SimpleNamespace(returncode=0, stdout=b'Hostname does match certificate\n')):
            m.validate_archive_hostname('localhost.example', '/fixture/cert')
        with patch.object(m.socket, 'getaddrinfo', return_value=loopback + [(None, None, None, None, ('192.0.2.1', 0))]), patch.object(m.subprocess, 'run') as openssl:
            with self.assertRaisesRegex(ValueError, 'hostname unavailable'):
                m.validate_archive_hostname('localhost.example', '/fixture/cert')
            openssl.assert_not_called()
        with patch.object(m.socket, 'getaddrinfo', return_value=loopback), patch.object(m.subprocess, 'run', return_value=SimpleNamespace(returncode=0, stdout=b'Hostname does NOT match certificate\n')):
            with self.assertRaisesRegex(ValueError, 'hostname unavailable'):
                m.validate_archive_hostname('localhost.example', '/fixture/cert')

    def test_frozen_peer_session_passes_capture_and_stops_before_selftest_on_phase_failure(self):
        phases = ('roles', 'prefix203', 'prefix213', 'prefix262', 'post213', 'window215', 'window218', 'window221', 'prefix262-final', 'archive', 'target', 'voucher-tls', 'prefix354', 'archive-secrets', 'grants')
        fixture = '''import json,sys\nx=json.loads(sys.stdin.readline())\nassert x['capture']=={'backupRole':'fixture','aclSource':{'v':1},'dumpSha256':'d'*64}\nfor phase in %r:\n print(json.dumps({'phase':phase}),flush=True)\n answer=json.loads(sys.stdin.readline())\n if phase=='archive-secrets': assert len(set(answer))==4\n elif phase=='grants': assert answer=='fixture-password'\n else: assert answer is True\nprint(json.dumps({'status':'complete'}),flush=True)\n''' % (phases,)
        fixture += '''import select
assert select.select([sys.stdin], [], [], 3)[0], 'peer did not receive EOF'
assert sys.stdin.read() == ''
'''
        real_popen = subprocess.Popen
        def launch(*args, **kwargs):
            return real_popen([sys.executable, '-c', fixture], **kwargs)
        record = (None, 'a'*40, 'b'*64, (), None, 'fixture', {'v':1}, 'd'*64, 'e'*64)
        with tempfile.TemporaryDirectory() as directory:
            cert = Path(directory) / 'ca'; cert.write_text('fixture')
            session = {'identity':{}, 'ownerEnv':{}, 'databaseUrl':'private', 'runtimeName':'fixture', 'certificatePath':str(cert), 'apiUrl':'postgresql://fixture:fixture-password@127.0.0.1/rehearsal', 'tlsHost':'localhost.example', 'runId':'fixture-window'}
            with patch.object(m.shutil, 'which', return_value='node'), patch.object(m, 'validate_archive_hostname'), patch.object(m.subprocess, 'Popen', side_effect=launch), patch.object(m, 'private_file_sha256', return_value='e'*64), patch.object(m, 'prepare_archive_runtime_configuration', return_value={'verified':'fixture'}), patch.object(m, 'run') as grants, patch.object(m, 'verify_archive_runtime_start') as startup:
                install = ['/bin/bash', '/fixture/release.sh', 'install', record[1], 'fixture-window']
                startup.side_effect = lambda _: self.assertEqual(grants.call_args.args[0], install)
                with patch.object(m, 'assert_frozen_candidate'), patch.object(m, 'prepared_runtime_installer', return_value=Path('/fixture/release.sh')):
                    m.run_frozen_peer_session(lambda:'b'*64, record, session)
                self.assertEqual(grants.call_count, 7)
                startup.assert_called_once_with({'verified':'fixture'})
            with patch.object(m.shutil, 'which', return_value='node'), patch.object(m, 'validate_archive_hostname'), patch.object(m.subprocess, 'Popen', side_effect=launch), patch.object(m, 'private_file_sha256', return_value='e'*64), patch.object(m, 'prepare_archive_runtime_configuration', return_value={'verified':'fixture'}), patch.object(m, 'verify_archive_runtime_start') as startup:
                checks = iter(['b'*64, 'changed'])
                with self.assertRaises(m.StagedMigrationOutcomeUnknown):
                    m.run_frozen_peer_session(lambda:next(checks), record, session)
                startup.assert_not_called()

    def test_owner_adapter_runs_from_a_clean_release_without_writing_bytecode(self):
        source = Path(__file__).resolve().parent
        program = '''import os, runpy, sys
sys.dont_write_bytecode = False
def exec_psql(file, argv, env):
    assert file == 'psql'
    raise SystemExit(0)
os.execvpe = exec_psql
runpy.run_path(sys.argv[1], run_name='__main__')
raise SystemExit(2)
'''
        with tempfile.TemporaryDirectory() as directory:
            release = Path(directory)
            for name in ('frozen-owner-psql.py', 'frozen-migration.py'):
                (release / name).write_bytes((source / name).read_bytes())
            result = subprocess.run(
                [sys.executable, '-I', '-c', program, str(release / 'frozen-owner-psql.py')],
                env={'DATABASE_OWNER_URL': 'postgresql://fixture:fixture-password@127.0.0.1/rehearsal',
                     'OPERATING_LEDGER_RUNTIME_ROLE': 'fixture_runtime'},
                capture_output=True, text=True, timeout=10,
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertFalse((release / '__pycache__').exists())

    def test_reconciliation_failure_reports_only_a_known_scope_and_preserves_stop(self):
        from contextlib import redirect_stderr
        from io import StringIO
        real_popen = subprocess.Popen
        record = (None, 'a'*40, 'b'*64, (), None, 'fixture', {}, 'd'*64, 'e'*64)
        with tempfile.TemporaryDirectory() as directory:
            cert = Path(directory) / 'ca'
            cert.write_text('fixture')
            session = {'identity':{}, 'ownerEnv':{}, 'databaseUrl':'private', 'runtimeName':'fixture',
                       'certificatePath':str(cert), 'apiUrl':'private', 'tlsHost':'localhost.example', 'runId':'fixture-window'}
            for scope, output in [('DEBT', 'READONLY_RECONCILIATION_SCOPE=DEBT'), ('unexpected-private-input', '')]:
                program = ("import json,sys; sys.stdin.readline(); print('{\"phase\":\"roles\"}',flush=True); "
                           "sys.stdin.readline(); print(json.dumps({'reconciliationFailure':sys.argv[1]}),flush=True)")
                def child(*args, **kwargs):
                    return real_popen([sys.executable, '-c', program, scope], **kwargs)
                stderr = StringIO()
                with patch.object(m.shutil, 'which', return_value='node'), patch.object(m, 'validate_archive_hostname'), patch.object(m.subprocess, 'Popen', side_effect=child), patch.object(m, 'private_file_sha256', return_value='e'*64), patch.object(m, 'prepare_archive_runtime_configuration'), patch.object(m, 'verify_archive_runtime_start') as startup, redirect_stderr(stderr):
                    with self.assertRaises(m.StagedMigrationOutcomeUnknown):
                        m.run_frozen_peer_session(lambda:'b'*64, record, session)
                    self.assertEqual(stderr.getvalue().strip(), output)
                    startup.assert_not_called()

    def test_archive_secrets_are_independent_and_duplicate_generation_fails(self):
        passwords = m.generate_archive_runtime_secrets()
        self.assertEqual(len(set(passwords)), 4)
        self.assertTrue(all(len(value) == 96 for value in passwords))
        with patch.object(m.secrets, 'token_hex', return_value='a' * 96):
            with self.assertRaisesRegex(ValueError, 'unavailable'):
                m.generate_archive_runtime_secrets()

    def test_frozen_catalog_requires_the_private_captured_digest(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'catalog.json'
            data = json.dumps({'runtime': 'fixture', 'owner': 'owner', 'aclSource': {'entries': []}}).encode()
            path.write_bytes(data)
            path.chmod(0o600)
            digest = hashlib.sha256(data).hexdigest()
            self.assertEqual(m.read_frozen_catalog(path, digest)['aclSource'], {'entries': []})
            with self.assertRaisesRegex(ValueError, 'changed'):
                m.read_frozen_catalog(path, '0' * 64)
            path.chmod(0o644)
            with self.assertRaisesRegex(ValueError, 'unsafe'):
                m.read_frozen_catalog(path, digest)

    def test_archive_configuration_is_private_atomic_and_preserves_other_values(self):
        from urllib.parse import parse_qs, urlsplit
        passwords = [format(i, '096x') for i in range(1, 5)]
        result = m.prepare_archive_runtime_configuration('postgresql://ordinary:ignored@localhost:5432/fixture?schema=public', passwords, '/secure/root cert.pem')
        self.assertEqual(list(result), [name for name, _ in m._archive_url_roles])
        for index, (name, role) in enumerate(m._archive_url_roles):
            parsed = urlsplit(result[name])
            self.assertEqual((parsed.hostname, parsed.port, parsed.path, parsed.username, parsed.password), ('localhost', 5432, '/fixture', role, passwords[index]))
            self.assertEqual(parse_qs(parsed.query), {'schema': ['public'], 'connection_limit': ['1'], 'sslmode': ['require'], 'sslaccept': ['strict'], 'sslcert': ['/secure/root cert.pem']})
        alias = m.prepare_archive_runtime_configuration('postgresql://ordinary:ignored@127.0.0.1:5432/fixture', passwords, '/secure/root cert.pem', 'localhost.example')
        self.assertTrue(all(urlsplit(value).hostname == 'localhost.example' and urlsplit(value).port == 5432 for value in alias.values()))
        with self.assertRaisesRegex(ValueError, 'invalid archive runtime configuration'):
            m.prepare_archive_runtime_configuration('postgresql://ordinary:ignored@example.test:5432/fixture', passwords, '/secure/root cert.pem', 'localhost.example')
        with tempfile.TemporaryDirectory() as directory:
            env = Path(directory) / 'api.env'
            env.write_text("UNCHANGED='value'\n" + m._archive_url_roles[0][0] + "='old'\n")
            env.chmod(0o600)
            m.replace_archive_runtime_configuration(env, result)
            raw = env.read_text()
            self.assertIn("UNCHANGED='value'\n", raw)
            self.assertNotIn("='old'", raw)
            self.assertEqual(env.stat().st_mode & 0o777, 0o600)
            for key in result:
                self.assertEqual(sum(line.startswith(key + '=') for line in raw.splitlines()), 1)
            self.assertEqual([p.name for p in Path(directory).iterdir()], ['api.env'])

    def test_archive_configuration_rejects_duplicates_unsafe_files_and_duplicate_secrets(self):
        passwords = [format(i, '096x') for i in range(1, 5)]
        with self.assertRaises(ValueError):
            m.prepare_archive_runtime_configuration('postgresql://ordinary:ignored@localhost/fixture', [passwords[0]] * 4, '/root.pem')
        config = m.prepare_archive_runtime_configuration('postgresql://ordinary:ignored@localhost/fixture', passwords, '/root.pem')
        with tempfile.TemporaryDirectory() as directory:
            env = Path(directory) / 'api.env'
            original = (m._archive_url_roles[0][0] + "='old'\n") * 2
            env.write_text(original)
            env.chmod(0o600)
            with self.assertRaisesRegex(ValueError, 'duplicate'):
                m.replace_archive_runtime_configuration(env, config)
            self.assertEqual(env.read_text(), original)
            env.chmod(0o644)
            with self.assertRaisesRegex(ValueError, 'unsafe'):
                m.replace_archive_runtime_configuration(env, config)
            self.assertEqual(env.read_text(), original)

    def test_archive_configuration_rejects_alternate_key_syntax(self):
        passwords = [format(i, '096x') for i in range(1, 5)]
        config = m.prepare_archive_runtime_configuration('postgresql://ordinary:ignored@localhost/fixture', passwords, '/root.pem')
        with tempfile.TemporaryDirectory() as directory:
            env = Path(directory) / 'api.env'
            env.write_text('UNCHANGED=value\n')
            env.chmod(0o600)
            for prefix in ('export ', ' ', ''):
                original = prefix + m._archive_url_roles[0][0] + (' =old\n' if not prefix else '=old\n')
                env.write_text(original)
                with self.assertRaisesRegex(ValueError, 'unsupported'):
                    m.replace_archive_runtime_configuration(env, config)
                self.assertEqual(env.read_text(), original)

    def test_archive_configuration_reports_unknown_after_replacement_fsync_failure(self):
        passwords = [format(i, '096x') for i in range(1, 5)]
        config = m.prepare_archive_runtime_configuration('postgresql://ordinary:ignored@localhost/fixture', passwords, '/root.pem')
        with tempfile.TemporaryDirectory() as directory:
            env = Path(directory) / 'api.env'
            env.write_text('UNCHANGED=value\n')
            env.chmod(0o600)
            original_fsync = m.os.fsync
            calls = []
            def fsync(fd):
                calls.append(fd)
                if len(calls) == 2:
                    raise OSError('fixture failure')
                return original_fsync(fd)
            with patch.object(m.os, 'fsync', side_effect=fsync):
                with self.assertRaises(m.ConfigurationWriteOutcomeUnknown) as caught:
                    m.replace_archive_runtime_configuration(env, config)
            self.assertEqual(caught.exception.state, 'REPLACEMENT_PRESENT_DURABILITY_UNKNOWN')
            self.assertIn(m._archive_url_roles[0][0] + '=', env.read_text())

    def test_archive_startup_flag_is_temporary_and_restores_its_previous_value(self):
        passwords = [format(i, '096x') for i in range(1, 5)]
        config = m.prepare_archive_runtime_configuration('postgresql://ordinary:ignored@localhost/fixture', passwords, '/root.pem')
        with tempfile.TemporaryDirectory() as directory:
            env = Path(directory) / 'api.env'
            for prior in (None, 'JG_VERIFY_ARCHIVE_AUTH_ON_START=0\n'):
                env.write_text('UNCHANGED=value\n' + (prior or ''))
                env.chmod(0o600)
                old = m.replace_archive_runtime_configuration(env, config, startup='enable')
                self.assertEqual(old, {'JG_VERIFY_ARCHIVE_AUTH_ON_START': prior, 'HOST': None, 'PORT': None})
                self.assertIn("JG_VERIFY_ARCHIVE_AUTH_ON_START='1'\n", env.read_text())
                m.replace_archive_runtime_configuration(env, config, startup='restore', previous_startup=old)
                self.assertEqual([line for line in env.read_text().splitlines() if line.startswith('JG_VERIFY_ARCHIVE_AUTH_ON_START=')], [prior.strip()] if prior else [])
            old = m.replace_archive_runtime_configuration(env, config, startup='enable')
            env.write_text(env.read_text().replace("JG_VERIFY_ARCHIVE_AUTH_ON_START='1'", 'JG_VERIFY_ARCHIVE_AUTH_ON_START=0'))
            with self.assertRaisesRegex(ValueError, 'startup configuration changed'):
                m.replace_archive_runtime_configuration(env, config, startup='restore', previous_startup=old)

    def test_archive_api_verification_uses_temporary_loopback_and_restores_startup_flags(self):
        import io
        passwords = [format(i, '096x') for i in range(1, 5)]
        config = m.prepare_archive_runtime_configuration('postgresql://ordinary:ignored@localhost/fixture', passwords, '/root.pem')
        with tempfile.TemporaryDirectory() as directory:
            env = Path(directory) / 'api.env'
            env.write_text('HOST=old\nPORT=4000\nJG_VERIFY_ARCHIVE_AUTH_ON_START=0\n')
            env.chmod(0o600)
            calls = []
            process_env = dict(config, HOST='127.0.0.1', PORT='38127', JG_VERIFY_ARCHIVE_AUTH_ON_START='1')
            data = b'\0'.join((key + '=' + value).encode() for key, value in process_env.items()) + b'\0'
            def run(command, *args, **kwargs):
                calls.append(command)
                if command[:3] == ['systemctl', 'show', 'jiangkong-api.service']:
                    return b'ActiveState=active\nMainPID=123\n'
                return b''
            real_open = open
            def open_file(file, *args, **kwargs):
                return io.BytesIO(data) if str(file) == '/proc/123/environ' else real_open(file, *args, **kwargs)
            with patch.object(m, 'API_ENV', env), patch.object(m, 'run', side_effect=run), patch.object(m, 'stopped'), \
                 patch.object(m, 'assert_empty_service_cgroup'), patch.object(m, 'assert_api_loopback_listener') as listener, patch('builtins.open', side_effect=open_file):
                result = m.verify_archive_runtime_start(config)
            self.assertEqual(listener.call_count, 2)
            self.assertFalse(result['executionAllowed'])
            self.assertFalse(any('nginx' in str(command) for command in calls))
            self.assertGreater(calls.index(['systemctl', 'stop', 'jiangkong-api.service']), calls.index(['/usr/bin/curl', '--fail', '--silent', '--show-error', '--max-time', '2', 'http://127.0.0.1:38127/health/readiness']))
            text = env.read_text()
            for line in ('HOST=old', 'PORT=4000', 'JG_VERIFY_ARCHIVE_AUTH_ON_START=0'):
                self.assertIn(line, text.splitlines())
            self.assertNotIn("JG_VERIFY_ARCHIVE_AUTH_ON_START='1'", text)
            self.assertTrue(any(command[0] == '/usr/bin/curl' for command in calls))

    def test_api_listener_must_be_owned_by_the_same_pid(self):
        import io
        table = 'header\n0: 0100007F:94EF 00000000:0000 0A 0:0 0:0 0 0 0 77\n'
        with patch('builtins.open', side_effect=lambda *_args, **_kw: io.StringIO(table)), \
             patch.object(m.os, 'listdir', return_value=['4']), patch.object(m.os, 'readlink', return_value='socket:[77]'):
            m.assert_api_loopback_listener('123')
        with patch('builtins.open', side_effect=lambda *_args, **_kw: io.StringIO(table)), \
             patch.object(m.os, 'listdir', return_value=['4']), patch.object(m.os, 'readlink', return_value='socket:[78]'):
            with self.assertRaisesRegex(ValueError, 'listener unconfirmed'):
                m.assert_api_loopback_listener('123')
        with patch('builtins.open', side_effect=lambda *_args, **_kw: io.StringIO(table.replace('0100007F', '00000000'))):
            with self.assertRaisesRegex(ValueError, 'listener unconfirmed'):
                m.assert_api_loopback_listener('123')

    def test_archive_api_failed_start_stays_stopped_and_restores_flags(self):
        passwords = [format(i, '096x') for i in range(1, 5)]
        config = m.prepare_archive_runtime_configuration('postgresql://ordinary:ignored@localhost/fixture', passwords, '/root.pem')
        with tempfile.TemporaryDirectory() as directory:
            env = Path(directory) / 'api.env'
            env.write_text('UNCHANGED=value\n')
            env.chmod(0o600)
            calls = []
            def run(command, *args, **kwargs):
                calls.append(command)
                if command == ['systemctl', 'start', 'jiangkong-api.service']:
                    raise ValueError('fixture failure')
                return b''
            with patch.object(m, 'API_ENV', env), patch.object(m, 'run', side_effect=run), patch.object(m, 'stopped'), patch.object(m, 'assert_empty_service_cgroup'):
                with self.assertRaises(ValueError):
                    m.verify_archive_runtime_start(config)
            self.assertIn(['systemctl', 'stop', 'jiangkong-api.service'], calls)
            self.assertNotIn('JG_VERIFY_ARCHIVE_AUTH_ON_START=', env.read_text())
            self.assertNotIn('HOST=', env.read_text())
            self.assertNotIn('PORT=', env.read_text())
    def test_archive_configuration_reports_unapplied_replace_and_rejects_cooperative_race(self):
        passwords = [format(i, '096x') for i in range(1, 5)]
        config = m.prepare_archive_runtime_configuration('postgresql://ordinary:ignored@localhost/fixture', passwords, '/root.pem')
        with tempfile.TemporaryDirectory() as directory:
            env = Path(directory) / 'api.env'
            env.write_text('UNCHANGED=value\n')
            env.chmod(0o600)
            with patch.object(m.os, 'replace', side_effect=OSError('fixture failure')):
                with self.assertRaisesRegex(ValueError, 'replacement not applied'):
                    m.replace_archive_runtime_configuration(env, config)
            self.assertEqual(env.read_text(), 'UNCHANGED=value\n')
            with env.open('rb') as other:
                m.fcntl.flock(other.fileno(), m.fcntl.LOCK_EX | m.fcntl.LOCK_NB)
                with self.assertRaises(BlockingIOError):
                    m.replace_archive_runtime_configuration(env, config)
            self.assertEqual(env.read_text(), 'UNCHANGED=value\n')

    def test_archive_configuration_detects_changed_preimage_before_replace(self):
        passwords = [format(i, '096x') for i in range(1, 5)]
        config = m.prepare_archive_runtime_configuration('postgresql://ordinary:ignored@localhost/fixture', passwords, '/root.pem')
        with tempfile.TemporaryDirectory() as directory:
            env = Path(directory) / 'api.env'
            env.write_text('UNCHANGED=value\n')
            env.chmod(0o600)
            real_stat = m.os.stat
            def changed(path, *args, **kwargs):
                if str(path) == str(env):
                    env.write_text('CONCURRENT=change\n')
                return real_stat(path, *args, **kwargs)
            with patch.object(m.os, 'stat', side_effect=changed):
                with self.assertRaisesRegex(ValueError, 'configuration changed'):
                    m.replace_archive_runtime_configuration(env, config)
            self.assertEqual(env.read_text(), 'CONCURRENT=change\n')

    def test_archive_configuration_reports_unknown_if_replace_outcome_is_neither_version(self):
        passwords = [format(i, '096x') for i in range(1, 5)]
        config = m.prepare_archive_runtime_configuration('postgresql://ordinary:ignored@localhost/fixture', passwords, '/root.pem')
        with tempfile.TemporaryDirectory() as directory:
            env = Path(directory) / 'api.env'
            env.write_text('UNCHANGED=value\n')
            env.chmod(0o600)
            def ambiguous(_source, _target):
                env.write_text('UNKNOWN=change\n')
                raise OSError('fixture failure')
            with patch.object(m.os, 'replace', side_effect=ambiguous):
                with self.assertRaises(m.ConfigurationWriteOutcomeUnknown) as caught:
                    m.replace_archive_runtime_configuration(env, config)
            self.assertEqual(caught.exception.state, 'UNKNOWN')
            self.assertEqual(env.read_text(), 'UNKNOWN=change\n')

    def test_staged_entry_explicitly_rejects_missing_capture(self):
        with patch.object(m, 'assert_frozen_candidate') as candidate:
            with self.assertRaisesRegex(ValueError, 'same-session frozen capture required'):
                m.run_staged_migrations()
            candidate.assert_not_called()

    def test_frozen_migration_consumes_only_same_capture_guard_and_instance(self):
        candidate, pin = 'a' * 40, 'b' * 64
        identity = ['fixture', 123, '5432', 'start']
        guard = lambda: pin
        receipt = {'status': 'FROZEN_MATERIALS_RECOVERED_NOT_ADMISSION', 'executionAllowed': False}
        m._frozen_captures.clear()
        m._frozen_captures[id(receipt)] = (receipt, candidate, pin, tuple(identity), guard)
        with patch.object(m, 'assert_frozen_candidate'):
            for bad_guard, bad_receipt, bad_identity, bad_candidate in [
                (guard, dict(receipt), identity, candidate),
                (lambda: pin, receipt, identity, candidate),
                (guard, receipt, ['fixture', 999, '5432', 'start'], candidate),
                (guard, receipt, identity, 'c' * 40),
                (guard, {'status': 'PRODUCTION_TARGET_OBSERVED_NOT_ADMISSION', 'executionAllowed': False}, identity, candidate),
            ]:
                with self.assertRaisesRegex(ValueError, 'same-session'):
                    m.run_staged_migrations(bad_guard, bad_receipt, bad_identity, bad_candidate)
            with self.assertRaises(m.StagedMigrationUnavailable):
                m.run_staged_migrations(guard, receipt, identity, candidate)
            with self.assertRaisesRegex(ValueError, 'same-session'):
                m.run_staged_migrations(guard, receipt, identity, candidate)

    def test_new_frozen_attempt_invalidates_old_receipt_even_on_failure(self):
        old = {}
        m._frozen_captures.clear()
        m._frozen_captures[id(old)] = (old, 'a' * 40, 'b' * 64, ('fixture',), lambda: 'b' * 64)
        with patch.object(m, 'assert_frozen_candidate', side_effect=ValueError('invalid')):
            with self.assertRaises(ValueError):
                m.prepare_frozen_capture(lambda: 'b' * 64, None, [], '', '', 'a' * 40, '', '', '', '')
        self.assertEqual(m._frozen_captures, {})

    def test_changed_frozen_identity_consumes_receipt_without_starting_adapter(self):
        receipt, identity = {}, ['fixture', 123, '5432', 'start']
        guard = lambda: 'c' * 64
        m._frozen_captures.clear()
        m._frozen_captures[id(receipt)] = (receipt, 'a' * 40, 'b' * 64, tuple(identity), guard)
        with patch.object(m, 'assert_frozen_candidate'):
            with self.assertRaisesRegex(ValueError, 'freeze identity changed'):
                m.run_staged_migrations(guard, receipt, identity, 'a' * 40)
            with self.assertRaisesRegex(ValueError, 'same-session'):
                m.run_staged_migrations(guard, receipt, identity, 'a' * 40)

    def simulate(self, *, stopped_error=False, mismatch=False, writers=0, fail_at=None, backup_mismatch=False, admin_mismatch=False, runtime_mismatch=False, preparing=False, frozen_migrate=False, admin_peer=True, confirmed=True):
        calls = []
        config = [dict(DATABASE_URL='postgresql://runtime:fixture@127.0.0.1:5432/testdb', OPERATING_LEDGER_RUNTIME_ROLE='runtime'), dict(DATABASE_MIGRATION_URL='postgresql://owner:fixture@127.0.0.1:5432/testdb')]
        identity = ['testdb', 123, '5432', 'fixture-start']
        def run(cmd, env=m.ENV, sql=None):
            calls.append(cmd[0])
            if cmd[0] == fail_at:
                raise ValueError('fake failure')
            if cmd[0] == '/usr/sbin/runuser':
                return json.dumps({'identity': (['otherdb', *identity[1:]] if admin_mismatch else identity) + ['123456789'], 'writers': writers, 'adminPeer': admin_peer, 'ownerOid': '1234', 'namespaceOid': '2200'}).encode()
            return b''
        def query(env, sql):
            if 'current_user=session_user' in sql:
                return [True, True]
            if 'current_user,session_user' in sql:
                return ['other', 'other'] if runtime_mismatch else ['runtime', 'runtime']
            if mismatch and env['PGUSER'] == 'runtime':
                return ['different']
            return identity
        def stopped():
            if stopped_error:
                raise ValueError('running')
        pin = hashlib.sha256(json.dumps([identity[0], identity[1], '123456789', identity[3]], separators=(',', ':')).encode()).hexdigest()
        if backup_mismatch:
            pin = '0' * 64
        argv = ['entry', '--frozen-migrate' if frozen_migrate else '--prepare-frozen', pin, 'a' * 40, '/db', '/inventory', '/cos-backup', '/cos-restore'] if preparing or frozen_migrate else ['entry', '--expected-backup-identity-sha256', pin]
        if frozen_migrate:
            argv.extend(['/certificate', 'localhost.example', 'fixture-window'])
        def prepare(*args):
            calls.append('prepare')
            receipt = {'status': 'FROZEN_MATERIALS_RECOVERED_NOT_ADMISSION', 'executionAllowed': False}
            if frozen_migrate:
                m._frozen_captures[id(receipt)] = (receipt, args[5], args[0](), tuple(args[2]), args[0])
            return receipt
        acknowledgement = StringIO('frozen-backup-verified\n' if confirmed else '')
        with patch.object(m.os, 'geteuid', return_value=0), patch.object(m.sys, 'argv', argv), patch.object(m.sys, 'stdin', acknowledgement), patch.object(m, 'values', side_effect=config), patch.object(m, 'stopped', side_effect=stopped), patch.object(m, 'query', side_effect=query), patch.object(m, 'run', side_effect=run), patch.object(m, 'prepare_frozen_capture', side_effect=prepare), patch.object(m, 'validate_archive_hostname'), patch.object(m, 'assert_frozen_candidate'), patch.object(m, 'prepared_runtime_installer'), patch('builtins.print'):
            try:
                m.main()
                return calls, True
            except (ValueError, m.StagedMigrationUnavailable):
                return calls, False
    def test_staged_migration_unavailable_runs_no_migration_or_grants(self):
        calls, ok = self.simulate()
        self.assertFalse(ok)
        self.assertEqual([Path(x).name for x in calls if x != '/usr/sbin/runuser'], [])
        self.assertFalse(any('systemctl' in x for x in calls))
    def test_prepare_frozen_mode_stops_after_capture_and_never_runs_grants(self):
        calls, ok = self.simulate(preparing=True)
        self.assertTrue(ok)
        self.assertIn('prepare', calls)
        self.assertEqual([Path(x).name for x in calls if x not in ('/usr/sbin/runuser', 'prepare')], [])
    def test_single_call_capture_reaches_closed_adapter_without_grants(self):
        calls, ok = self.simulate(frozen_migrate=True)
        self.assertFalse(ok)
        self.assertIn('prepare', calls)
        self.assertEqual([Path(x).name for x in calls if x not in ('/usr/sbin/runuser', 'prepare')], [])
        self.assertEqual(m._frozen_captures, {})
    def test_frozen_capture_refuses_write_without_acknowledgement(self):
        calls, ok = self.simulate(frozen_migrate=True, confirmed=False)
        self.assertFalse(ok)
        self.assertEqual([call for call in calls if call != '/usr/sbin/runuser'], ['prepare'])
        self.assertEqual(m._frozen_captures, {})
    def test_isolated_session_requires_order_and_never_reads_production_config(self):
        candidate = 'a' * 40
        phases = ['prefix203', 'prefix213', 'prefix262', 'archive', 'target', 'grants', 'verify']
        result = {'group': 'issue413_construction_paid', 'results': [{'sourceSha': candidate,
            'status': 'ISOLATED_CANDIDATE_CHECKED_NOT_ADMISSION', 'productionReady': False,
            'executionAllowed': False, 'issue413': {'status': 'PASSED_SYNTHETIC_354_ONLY'}}]}
        class Input:
            def __init__(self): self.closed = False; self.writes = []
            def write(self, data): self.writes.append(data)
            def flush(self): pass
            def close(self): self.closed = True
        class Output:
            def fileno(self): return 9
        class Child:
            def __init__(self): self.stdin = Input(); self.stdout = Output(); self.done = False
            def wait(self, timeout): self.done = True; return 0
            def poll(self): return 0 if self.done else None
        def execute(order):
            child = Child()
            data = iter((''.join(json.dumps({'phase': p}) + '\n' for p in order) + json.dumps(result) + '\n').encode())
            with patch.object(m.shutil, 'which', return_value='/node'), patch.object(m.subprocess, 'Popen', return_value=child), \
                 patch.object(m.select, 'select', return_value=([child.stdout], [], [])), \
                 patch.object(m.os, 'read', side_effect=lambda *_: bytes([next(data)])), \
                 patch.object(m, 'values', side_effect=AssertionError('production config read')), patch('builtins.print'):
                if order == phases:
                    m.run_isolated_session(candidate, 'sha256:' + 'b' * 64)
                    self.assertEqual(child.stdin.writes, [b'continue\n'] * len(phases))
                else:
                    with self.assertRaises(ValueError): m.run_isolated_session(candidate, 'sha256:' + 'b' * 64)
                    self.assertTrue(child.stdin.closed)
        execute(phases)
        execute(['prefix213'] + phases[1:])

    def test_isolated_interruption_does_not_kill_container_owner(self):
        class Input:
            closed = False
            def close(self): self.closed = True
        class Output:
            def fileno(self): return 9
        class Child:
            def __init__(self): self.stdin = Input(); self.stdout = Output()
            def poll(self): return None
            def wait(self, timeout): raise m.subprocess.TimeoutExpired('fixture', timeout)
            def terminate(self): raise AssertionError('must not kill owner before cleanup')
        child = Child()
        data = iter(b'{"phase":"wrong"}\n')
        with patch.object(m.shutil, 'which', return_value='/node'), patch.object(m.subprocess, 'Popen', return_value=child), \
             patch.object(m.select, 'select', return_value=([child.stdout], [], [])), \
             patch.object(m.os, 'read', side_effect=lambda *_: bytes([next(data)])):
            with self.assertRaisesRegex(ValueError, 'cleanup unconfirmed'):
                m.run_isolated_session('a' * 40, 'sha256:' + 'b' * 64)
        self.assertTrue(child.stdin.closed)

    def test_isolated_archive_secrets_use_private_stdin_after_install(self):
        candidate = 'a' * 40
        phases = ['prefix203', 'prefix213', 'prefix262', 'archive', 'target', 'archive-secrets']
        passwords = tuple(format(i, '096x') for i in range(1, 5))
        result = {'group': 'archive_secrets_isolated', 'results': [{'sourceSha': candidate,
            'status': 'SYNTHETIC_ARCHIVE_SECRETS_CHECKED_NOT_ADMISSION', 'productionReady': False, 'executionAllowed': False}]}
        class Input:
            def __init__(self): self.closed = False; self.writes = []
            def write(self, data): self.writes.append(data)
            def flush(self): pass
            def close(self): self.closed = True
        class Output:
            def fileno(self): return 9
        class Child:
            def __init__(self): self.stdin = Input(); self.stdout = Output(); self.done = False
            def wait(self, timeout): self.done = True; return 0
            def poll(self): return 0 if self.done else None
        child = Child()
        data = iter((''.join(json.dumps({'phase': p}) + '\n' for p in phases) + json.dumps(result) + '\n').encode())
        with patch.object(m.shutil, 'which', return_value='/node'), patch.object(m.subprocess, 'Popen', return_value=child) as popen, \
             patch.object(m.select, 'select', return_value=([child.stdout], [], [])), \
             patch.object(m.os, 'read', side_effect=lambda *_: bytes([next(data)])), \
             patch.object(m, 'generate_archive_runtime_secrets', return_value=passwords), \
             patch.object(m, 'values', side_effect=AssertionError('production config read')), patch('builtins.print') as printed:
            self.assertEqual(m.run_isolated_session(candidate, 'sha256:' + 'b' * 64, archive_secrets=True), passwords)
        self.assertEqual(child.stdin.writes[:-1], [b'continue\n'] * 5)
        self.assertEqual(json.loads(child.stdin.writes[-1]), list(passwords))
        self.assertNotIn(passwords[0], str(popen.call_args))
        printed.assert_called_once_with('STATE=ISOLATED_SYNTHETIC_ONLY')

    def test_environment_does_not_set_home(self):
        self.assertNotIn('HOME', m.ENV)
    def test_stopped_requires_all_maintenance_services_and_timers(self):
        seen = []
        def observe(changes=None):
            changes = changes or {}
            def show(command, *_args, **_kwargs):
                unit = command[2]; seen.append(unit)
                props = {'LoadState': 'loaded', 'ActiveState': 'inactive'}
                if unit.endswith('.service'):
                    props.update(MainPID='0', ControlPID='0', ControlGroup='', KillMode='control-group')
                props.update(changes.get(unit, {}))
                return ''.join(k + '=' + v + '\n' for k, v in props.items()).encode()
            with patch.object(m, 'run', side_effect=show), patch.object(Path, 'exists', return_value=False):
                m.stopped()
        observe()
        self.assertEqual(len(seen), 5)
        observe({'jiangkong-pristine-draft-deletion-receipt-purge.timer': {'LoadState': 'not-found'}})
        observe({'jiangkong-draft-retention.service': {'LoadState': 'not-found'}})
        for unit, change in (
            ('jiangkong-draft-retention.timer', {'ActiveState': 'active'}),
            ('jiangkong-pristine-draft-deletion-receipt-purge.timer', {'LoadState': 'error'}),
            ('jiangkong-api.service', {'LoadState': 'not-found'}),
            ('jiangkong-draft-retention.service', {'MainPID': '1'}),
            ('jiangkong-pristine-draft-deletion-receipt-purge.service', {'ActiveState': 'activating'}),
        ):
            with self.subTest(unit=unit), self.assertRaises(ValueError): observe({unit: change})
        def show(command, *_args, **_kwargs):
            return ('LoadState=loaded\nActiveState=inactive\nMainPID=0\nControlPID=0\nKillMode=control-group\nControlGroup=\n').encode()
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            service = root / 'jiangkong-draft-retention.service'
            child = service / 'worker'; child.mkdir(parents=True)
            (service / 'cgroup.procs').write_text('')
            (child / 'cgroup.procs').write_text('123\n')
            with patch.object(m, 'CGROUP_ROOT', root), patch.object(m, 'run', side_effect=show):
                with self.assertRaises(ValueError): m.stopped()
            def missing_service(command, *_args, **_kwargs):
                if command[2] == 'jiangkong-draft-retention.service': return b'LoadState=not-found\nActiveState=inactive\n'
                return show(command)
            with patch.object(m, 'CGROUP_ROOT', root), patch.object(m, 'run', side_effect=missing_service):
                with self.assertRaises(ValueError): m.stopped()
    def test_fixed_cos_control_check_rejects_active_or_incomplete_state(self):
        observations = {'configSha256': 'b' * 64, 'lifecycle': '<LifecycleConfiguration/>', 'replication': '<ReplicationConfiguration/>',
            'versioning': '<VersioningConfiguration><Status>Enabled</Status></VersioningConfiguration>',
            'uploads': '<ListMultipartUploadsResult><IsTruncated>false</IsTruncated></ListMultipartUploadsResult>'}
        def inspect(changes):
            body = {'status': 'completed-readonly-frozen-cos-controls', 'profile': 'backup-reader',
                    'productionMutation': False, 'objectsDownloaded': False, 'observations': {**observations, **changes}}
            with patch.object(m, 'run', return_value=json.dumps(body).encode()) as run:
                result = m.inspect_frozen_cos()
                self.assertEqual(run.call_args.args[0][-2:], ['backup-reader', 'frozen-controls'])
                return result
        self.assertRegex(inspect({})['controlsSha256'], r'^[a-f0-9]{64}$')
        absent_replication = {'configurationAbsent': True, 'httpStatus': 404, 'errorCode': 'ReplicationConfigurationNotFoundError'}
        self.assertRegex(inspect({'replication': absent_replication})['controlsSha256'], r'^[a-f0-9]{64}$')
        for changes in (
            {'lifecycle': '<LifecycleConfiguration><Rule><Status>Enabled</Status></Rule></LifecycleConfiguration>'},
            {'replication': '<ReplicationConfiguration><Rule><Status>Enabled</Status></Rule></ReplicationConfiguration>'},
            {'versioning': '<VersioningConfiguration><Status>Suspended</Status></VersioningConfiguration>'},
            {'uploads': '<ListMultipartUploadsResult><IsTruncated>true</IsTruncated></ListMultipartUploadsResult>'},
            {'uploads': '<ListMultipartUploadsResult><Upload/><IsTruncated>false</IsTruncated></ListMultipartUploadsResult>'},
            {'lifecycle': {'configurationAbsent': True, 'httpStatus': 404, 'errorCode': 'unrelated'}},
        ):
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                inspect(changes)

    def test_cos_capture_requires_controls_and_verified_complete_restore(self):
        candidate = 'a' * 40
        controls = {'controlsSha256': 'c' * 64, 'configSha256': 'b' * 64}
        receipt = {'status': 'passed', 'mode': 'capture-and-verify', 'candidateSha': candidate,
                   'captureScope': 'complete-bucket', 'restoreStatus': 'passed', 'productionWriteExecuted': False,
                   'versionCount': 2, 'restoredVersionCount': 2, 'deleteMarkerCount': 1,
                   'uniqueObjectCount': 1, 'manifestSha256': 'd' * 64}
        def exercise(before, after, result):
            calls = []
            with patch.object(m.shutil, 'which', return_value='/node'), \
                 patch.object(m, 'private_file_sha256', return_value='e' * 64), \
                 patch.object(m, 'inspect_frozen_cos', side_effect=[before, after]), \
                 patch.object(m, 'run', return_value=json.dumps(result).encode()) as run:
                value = m.capture_frozen_cos(lambda: calls.append('guard'), candidate, '/inventory', '/backup', '/restore', 'e' * 64)
                self.assertEqual(len(calls), 4)
                self.assertIn('complete-bucket', run.call_args.args[0])
                return value
        self.assertEqual(exercise(controls, controls, receipt)['manifestSha256'], 'd' * 64)
        for after, changed in (({**controls, 'controlsSha256': 'e' * 64}, receipt),
                               (controls, {**receipt, 'restoredVersionCount': 1}),
                               (controls, {**receipt, 'captureScope': 'registered-objects'})):
            with self.assertRaises(ValueError):
                exercise(controls, after, changed)

    def test_cos_capture_rejects_inventory_changed_during_capture(self):
        controls = {'controlsSha256': 'c' * 64, 'configSha256': 'b' * 64}
        receipt = {'status': 'passed', 'mode': 'capture-and-verify', 'candidateSha': 'a' * 40,
                   'captureScope': 'complete-bucket', 'restoreStatus': 'passed', 'productionWriteExecuted': False,
                   'versionCount': 1, 'restoredVersionCount': 1, 'deleteMarkerCount': 0,
                   'uniqueObjectCount': 1, 'manifestSha256': 'd' * 64}
        with patch.object(m.shutil, 'which', return_value='/node'), \
             patch.object(m, 'private_file_sha256', side_effect=['e' * 64, 'f' * 64]), \
             patch.object(m, 'inspect_frozen_cos', return_value=controls), \
             patch.object(m, 'run', return_value=json.dumps(receipt).encode()):
            with self.assertRaises(ValueError):
                m.capture_frozen_cos(lambda: None, 'a' * 40, '/inventory', '/backup', '/restore', 'e' * 64)
    def test_maintenance_copy_ignores_sysfs_control_files_but_refuses_live_external_interfaces(self):
        spec = importlib.util.spec_from_file_location('peer_backup', Path(__file__).with_name('maintenance-peer-backup.py'))
        peer = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(peer)
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            net = root / 'net'
            net.mkdir()
            (net / 'bonding_masters').write_text('')
            (root / 'lo').mkdir()
            (root / 'lo' / 'flags').write_text('0x9')
            (net / 'lo').symlink_to(root / 'lo', target_is_directory=True)
            socket = root / 'socket'
            socket.mkdir()
            (root / 'dockerenv').touch()
            (root / 'mountinfo').write_text(
                '1 0 0:1 / / ro - overlay overlay ro\n'
                + '2 1 0:2 / ' + str(socket.resolve()) + ' rw - tmpfs tmpfs rw\n')
            paths = {peer.SOCKET: socket, '/.dockerenv': root / 'dockerenv',
                     '/proc/self/mountinfo': root / 'mountinfo', '/sys/class/net': net}
            with patch.object(peer, 'Path', side_effect=paths.__getitem__):
                peer.verify_copy_container()
                (root / 'eth0').mkdir()
                (root / 'eth0' / 'flags').write_text('0x1')
                (net / 'eth0').symlink_to(root / 'eth0', target_is_directory=True)
                with self.assertRaisesRegex(ValueError, 'copy containment'):
                    peer.verify_copy_container()

    def test_maintenance_dump_requires_registered_machine_database_and_same_frozen_instance(self):
        def load(filename):
            spec = importlib.util.spec_from_file_location(filename, Path(__file__).with_name(filename + '.py'))
            module = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(module)
            return module
        peer, launch = load('maintenance-peer-backup'), load('controlled-launch-preflight')
        self.assertEqual((peer.MACHINE, peer.DATABASE), (launch.MACHINE, launch.DATABASE))
        row = ['fixture', '123', '987', '1000.123']
        instance = m.backup_identity_sha256([row[0], row[1], '5432', row[3]], row[2])
        with patch.object(peer.os, 'geteuid', return_value=0), patch.object(peer.sys, 'platform', 'linux'), \
             patch.object(peer.Path, 'read_bytes', return_value=b'fixture-machine'), \
             patch.object(peer, 'MACHINE', peer.digest(b'fixture-machine')), \
             patch.object(peer, 'observe', return_value=row) as observe, patch.object(peer.subprocess, 'run') as child:
            with self.assertRaisesRegex(ValueError, 'dump target'):
                peer.main(['--frozen-dump', 'a' * 64])
            child.assert_not_called()
            peer.main(['--frozen-dump', instance])
            self.assertEqual(child.call_args.args[0], ['/usr/sbin/runuser','-u','postgres','--',
                '/usr/lib/postgresql/16/bin/pg_dump','-w','-h','/var/run/postgresql','-p','5432','-U','postgres',
                '-d','fixture','--format=custom','--no-owner'])
            self.assertTrue(all(call.args[1] == launch.DATABASE for call in observe.call_args_list))
            self.assertIn('default_transaction_read_only=on', child.call_args.kwargs['env']['PGOPTIONS'])
            with self.assertRaisesRegex(ValueError, 'invalid mode'):
                peer.main(['--dump', 'other_database'])

    def test_database_capture_binds_target_identity_and_artifact(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            identity = ['fixture', 1, '5432', 'start']
            calls = []
            def backup(cmd, env):
                calls.append((cmd, env))
                dump = root / 'jiangkong-fixture.dump'
                dump.write_bytes(b'fixture dump')
                dump.chmod(0o600)
                checksum = Path(str(dump) + '.sha256')
                checksum.write_text(hashlib.sha256(b'fixture dump').hexdigest() + '  ' + dump.name + '\n')
                checksum.chmod(0o600)
            original = m.private_file_sha256
            with patch.object(m, 'private_file_sha256', wraps=original) as digest, \
                 patch.object(m, 'values', return_value={'DATABASE_URL': 'postgresql://backup:fixture@localhost/fixture'}), \
                 patch.object(m, 'query', return_value=identity), patch.object(m, 'run', side_effect=backup):
                digest.side_effect = lambda path: 'e' * 64 if path == m.BACKUP_DATABASE_ENV else original(path)
                result = m.capture_frozen_database(lambda: calls.append('guard') or 'b' * 64, ('localhost', 5432, 'fixture'), identity, root)
                self.assertEqual(result['dumpSha256'], hashlib.sha256(b'fixture dump').hexdigest())
                self.assertEqual(calls[1][1]['DB_BACKUP_OFFSITE_REQUIRED'], 'false')
                self.assertEqual(calls[1][0][-2:], ['--maintenance-peer', 'b' * 64])
                self.assertNotIn('DATABASE_ENV_FILE', calls[1][1])

    def test_database_capture_rejects_wrong_instance_before_dump(self):
        with tempfile.TemporaryDirectory() as tmp:
            with patch.object(m, 'private_file_sha256', return_value='e' * 64), \
                 patch.object(m, 'values', return_value={'DATABASE_URL': 'postgresql://backup:fixture@localhost/fixture'}), \
                 patch.object(m, 'query', return_value=['wrong']), patch.object(m, 'run') as run:
                with self.assertRaises(ValueError):
                    m.capture_frozen_database(lambda: None, ('localhost', 5432, 'fixture'), ['expected'], Path(tmp).resolve())
                run.assert_not_called()

    def test_inventory_export_is_bound_to_backup_identity_and_file(self):
        candidate, digest = 'a' * 40, 'b' * 64
        identity = ['fixture', 1, '5432', 'start']
        receipt = {'recordCount': 1, 'inventorySha256': digest, 'freezeVerified': False}
        calls = []
        def file_digest(path): return digest if str(path) == '/inventory' else 'c' * 64
        with patch.object(m.shutil, 'which', return_value='/node'), \
             patch.object(m, 'private_file_sha256', side_effect=file_digest), \
             patch.object(m, 'values', return_value={'DATABASE_URL': 'postgresql://backup:fixture@localhost/fixture'}), \
             patch.object(m, 'query', return_value=identity), \
             patch.object(m, 'run', return_value=json.dumps(receipt).encode()) as run:
            self.assertEqual(m.export_frozen_inventory(lambda: calls.append(True), ('localhost', 5432, 'fixture'), identity, candidate, '/inventory'), digest)
            self.assertEqual(len(calls), 2)
            self.assertEqual(run.call_args.args[0][1], str(m.ROOT / 'scripts/ops/export-private-object-inventory.mjs'))
            receipt['inventorySha256'] = 'd' * 64
            run.return_value = json.dumps(receipt).encode()
            with self.assertRaises(ValueError):
                m.export_frozen_inventory(lambda: None, ('localhost', 5432, 'fixture'), identity, candidate, '/inventory')

    def test_frozen_capture_returns_scoped_non_admission_receipt(self):
        calls = []
        frozen_identity = ['fixture', 123, '5432', '11']
        frozen_pin = m.backup_identity_sha256(frozen_identity, '456')
        controls = {'controlsSha256': 'c' * 64, 'configSha256': 'd' * 64}
        def step(name, value=None):
            def execute(*_args, **_kwargs): calls.append(name); return value
            return execute
        def restore(*_args, references):
            calls.append('restore')
            self.assertEqual(references['manifestSha256'], 'e' * 64)
            self.assertTrue(references['manifestPath'].endswith('/cos-backup/private-object-backup-manifest.json'))
            return {'dumpSha256': '1' * 64, 'globalsSha256': '2' * 64, 'catalogSha256': '3' * 64,
                    'ledgerSha256': '4' * 64, 'aclSha256': '5' * 64, 'completedMigrations': 197,
                    'deleteMarkerCount': 1, 'verifiedBlobCount': 2, 'referenceCount': 3,
                    'historicallyAbsentSourceCount': 4, 'historicallyAbsentSourcesSha256': '6' * 64}
        with patch.object(m, 'assert_frozen_candidate', side_effect=step('candidate')), \
             patch.object(m, 'inspect_frozen_cos', side_effect=step('inspect', controls)), \
             patch.object(m, 'capture_frozen_database', side_effect=step('database', {'dumpPath': '/db/dump', 'dumpSha256': '1' * 64})), \
             patch.object(m, 'capture_frozen_role_materials', side_effect=step('roles', {'globalsPath': '/db/globals', 'catalogPath': '/db/catalog', 'globalsSha256': '2' * 64, 'catalogSha256': '3' * 64})), \
             patch.object(m, 'export_frozen_inventory', side_effect=step('inventory', ('7' * 64, 'backup', '9' * 64))), \
             patch.object(m, 'capture_frozen_cos', side_effect=step('cos', {'controlsSha256': controls['controlsSha256'], 'manifestSha256': 'e' * 64, 'deleteMarkerCount': 1, 'versionCount': 2, 'uniqueObjectCount': 1})), \
             patch.object(m, 'observe_isolated_database_restore', side_effect=restore), \
             patch.object(m, 'read_frozen_catalog', return_value={'runtime':'runtime','owner':'owner','aclSource':{}}), \
             patch.object(m, 'private_file_sha256', return_value='9' * 64), \
             patch.object(m, 'run_staged_migrations') as migrate:
            receipt = m.prepare_frozen_capture(step('guard', frozen_pin), ('localhost', 5432, 'fixture'), frozen_identity, 'runtime', 'owner', 'a' * 40,
                                               '/db', '/inventory', '/cos-backup', '/cos-restore')
            self.assertEqual(calls, ['candidate', 'guard', 'inspect', 'guard', 'database', 'roles', 'inventory', 'cos', 'restore', 'guard', 'inspect', 'guard', 'candidate', 'guard'])
            self.assertEqual(receipt['status'], 'FROZEN_MATERIALS_RECOVERED_NOT_ADMISSION')
            self.assertFalse(receipt['executionAllowed'])
            self.assertFalse(receipt['controls']['continuousMonitoring'])
            self.assertEqual(receipt['controls']['inFlightDrain'], 'maintenance_checklist_required_not_verified')
            self.assertFalse(receipt['scope']['unregisteredJsonAssessed'])
            self.assertFalse(receipt['scope']['deleteMarkersReplayedToCos'])
            self.assertFalse(receipt['scope']['migrationPrefixValidated'])
            self.assertFalse(receipt['scope']['businessLedgersReconciled'])
            self.assertEqual(receipt['attachments']['historicallyAbsentSourceCount'], 4)
            self.assertNotIn('fixture', json.dumps(receipt))
            self.assertNotIn('runtime', json.dumps(receipt))
            migrate.assert_not_called()
            observer_result = {'status': 'PRODUCTION_TARGET_OBSERVED_NOT_ADMISSION', 'executionAllowed': False}
            owner_env = {'PGPASSWORD': 'synthetic-owner-secret'}
            admin_env = {'PGPASSWORD': 'synthetic-admin-secret'}
            source = {'candidateSha': 'a' * 40}
            adapter_identity = {'database': 'fixture', 'databaseOid': '123', 'serverPort': 5432, 'started': '11', 'systemIdentifier': '456'}
            with patch.object(m.shutil, 'which', return_value='/usr/bin/node'), \
                 patch.object(m.subprocess, 'run', return_value=subprocess.CompletedProcess([], 0, json.dumps(observer_result).encode())) as child:
                with self.assertRaises(ValueError):
                    m.observe_frozen_production_target(lambda: frozen_pin, dict(receipt), adapter_identity, owner_env, admin_env, source)
                with self.assertRaises(ValueError):
                    m.observe_frozen_production_target(lambda: frozen_pin, receipt, adapter_identity, owner_env, {}, source)
                with self.assertRaises(ValueError):
                    m.observe_frozen_production_target(lambda: frozen_pin, receipt, {**adapter_identity, 'systemIdentifier': '999'}, owner_env, admin_env, source)
                with self.assertRaises(ValueError):
                    m.observe_frozen_production_target(lambda: frozen_pin, receipt, {**adapter_identity, 'serverPort': '5432'}, owner_env, admin_env, source)
                self.assertEqual(child.call_count, 0)
                observed = m.observe_frozen_production_target(lambda: frozen_pin, receipt, adapter_identity, owner_env, admin_env, source)
                self.assertEqual(observed, observer_result)
                self.assertNotIn('synthetic-owner-secret', str(child.call_args.args))
                self.assertNotIn('synthetic-admin-secret', str(child.call_args.args))
                self.assertIn(b'synthetic-admin-secret', child.call_args.kwargs['input'])
                self.assertEqual(m.observe_frozen_production_target(lambda: frozen_pin, receipt, adapter_identity, owner_env, None, source, use_peer=True), observer_result)
                self.assertIn('observeProductionTargetPeer', child.call_args.args[0][2])
                self.assertNotIn(b'adminEnv', child.call_args.kwargs['input'])
                with self.assertRaises(ValueError):
                    m.observe_frozen_production_target(lambda: '9' * 64, receipt, adapter_identity, owner_env, admin_env, source)

    def test_frozen_capture_failure_never_returns_receipt_or_runs_later_stages(self):
        controls = {'controlsSha256': 'c' * 64, 'configSha256': 'd' * 64}
        with patch.object(m, 'assert_frozen_candidate'), patch.object(m, 'inspect_frozen_cos', return_value=controls), \
             patch.object(m, 'capture_frozen_database', return_value={'dumpPath': '/db/dump', 'dumpSha256': '1' * 64}), \
             patch.object(m, 'capture_frozen_role_materials', side_effect=ValueError('fixture failure')), \
             patch.object(m, 'capture_frozen_cos') as cos, patch.object(m, 'run_staged_migrations') as migrate:
            with self.assertRaises(ValueError):
                m.prepare_frozen_capture(lambda: '8' * 64, ('localhost', 5432, 'fixture'), ['fixture'], 'runtime', 'owner', 'a' * 40,
                                         '/db', '/inventory', '/cos-backup', '/cos-restore')
            cos.assert_not_called(); migrate.assert_not_called()

    def test_frozen_capture_rejects_changed_final_identity(self):
        controls = {'controlsSha256': 'c' * 64, 'configSha256': 'd' * 64}
        restored = {'dumpSha256': '1' * 64, 'globalsSha256': '2' * 64, 'catalogSha256': '3' * 64,
                    'deleteMarkerCount': 0, 'verifiedBlobCount': 0}
        guards = iter(['8' * 64, '8' * 64, '8' * 64, '8' * 64, '9' * 64])
        with patch.object(m, 'assert_frozen_candidate'), patch.object(m, 'inspect_frozen_cos', return_value=controls), \
             patch.object(m, 'capture_frozen_database', return_value={'dumpPath': '/db/dump', 'dumpSha256': '1' * 64}), \
             patch.object(m, 'capture_frozen_role_materials', return_value={'globalsPath': '/db/globals', 'catalogPath': '/db/catalog', 'globalsSha256': '2' * 64, 'catalogSha256': '3' * 64}), \
             patch.object(m, 'export_frozen_inventory', return_value=('7' * 64, 'backup', '9' * 64)), \
             patch.object(m, 'capture_frozen_cos', return_value={'controlsSha256': controls['controlsSha256'], 'manifestSha256': 'e' * 64, 'deleteMarkerCount': 0, 'versionCount': 0}), \
             patch.object(m, 'observe_isolated_database_restore', return_value=restored), \
             patch.object(m, 'run_staged_migrations') as migrate:
            with self.assertRaisesRegex(ValueError, 'freeze identity changed'):
                m.prepare_frozen_capture(lambda: next(guards), ('localhost', 5432, 'fixture'), ['fixture'], 'runtime', 'owner', 'a' * 40,
                                         '/db', '/inventory', '/cos-backup', '/cos-restore')
            migrate.assert_not_called()

    def test_frozen_candidate_must_match_and_be_clean(self):
        candidate = 'a' * 40
        with patch.object(m, 'run', side_effect=[(candidate + '\n').encode(), b'']):
            m.assert_frozen_candidate(candidate)
        with patch.object(m, 'run', side_effect=[('b' * 40 + '\n').encode()]):
            with self.assertRaises(ValueError): m.assert_frozen_candidate(candidate)
        with patch.object(m, 'run', side_effect=[(candidate + '\n').encode(), b' M fixture\n']):
            with self.assertRaises(ValueError): m.assert_frozen_candidate(candidate)

    def test_role_capture_uses_same_instance_and_writes_no_password(self):
        identity = ['fixture', 1, '5432', 'start']
        def role(name, superuser=False):
            return {'name': name, 'super': superuser, 'inherit': True, 'createRole': superuser,
                    'createDb': superuser, 'login': True, 'replication': False, 'bypass': superuser,
                    'limit': -1, 'until': None}
        role_data = {'roles': [role('postgres', True), role('fixture_owner'), role('fixture_runtime')], 'memberships': []}
        acl = {'entries': [], 'effectiveTablePrivileges': [], 'effectiveColumnPrivileges': []}
        extensions = [{'name': 'pgcrypto', 'schema': 'public', 'version': '1.3', 'owner': 'fixture_owner',
                       'routines': [['public', 'crypt', 'text, text', 'fixture_owner']]}]
        def execute(cmd, env=m.ENV, sql=None):
            if cmd[0] == '/node': return json.dumps({'aclSql': 'fixed-acl', 'roleSql': 'fixed-role', 'otherAclSql': 'fixed-other', 'aclObjectsSql': 'fixed-objects', 'extensionSql': 'fixed-extensions', 'referenceCatalogSql': 'fixed-reference-catalog'}).encode()
            self.assertIn(b'fixed-extensions; ROLLBACK;', sql)
            return ('\n'.join([json.dumps(identity + ['123']), json.dumps(role_data), 'fixture_runtime', json.dumps(acl), '[]', '[]', '[]', json.dumps(extensions)]) + '\n').encode()
        with tempfile.TemporaryDirectory() as tmp:
            calls = []
            with patch.object(m.shutil, 'which', return_value='/node'), patch.object(m, 'run', side_effect=execute):
                result = m.capture_frozen_role_materials(lambda: calls.append(True), ('localhost', 5432, 'fixture'), identity, 'fixture_runtime', 'fixture_owner', Path(tmp).resolve())
            self.assertEqual(len(calls), 2)
            self.assertNotIn('PASSWORD', result['globalsPath'].read_text().upper())
            catalog = json.loads(result['catalogPath'].read_text())
            self.assertEqual(catalog['aclSource'], acl)
            self.assertEqual(catalog['roleSource'], role_data)
            self.assertEqual(catalog['otherAclSource'], [])
            self.assertEqual(catalog['referenceCatalog'], [])
            self.assertEqual(catalog['extensionSource'], extensions)

    def test_frozen_backup_accepts_only_same_database_loopback_alias(self):
        localhost = ('localhost', 5432, 'fixture')
        numeric = ('127.0.0.1', 5432, 'fixture')
        ipv4 = (None, None, None, None, ('127.0.0.1', 0))
        public = (None, None, None, None, ('192.0.2.1', 0))
        with patch.object(m.socket, 'getaddrinfo', return_value=[ipv4]):
            self.assertTrue(m.same_backup_endpoint(localhost, numeric))
            self.assertFalse(m.same_backup_endpoint(localhost, ('127.0.0.1', 5432, 'other')))
            self.assertFalse(m.same_backup_endpoint(localhost, ('127.0.0.1', 5433, 'fixture')))
        with patch.object(m.socket, 'getaddrinfo', return_value=[ipv4, public]):
            self.assertFalse(m.same_backup_endpoint(localhost, numeric))

    def test_restore_observation_binds_direct_child_and_material_hashes(self):
        files = {'dump': Path('/private/dump'), 'globals': Path('/private/globals'), 'catalog': Path('/private/catalog')}
        hashes = {name: str(index) * 64 for index, name in enumerate(files, 1)}
        receipt = {'status': 'ISOLATED_RESTORE_OBSERVED_NOT_ADMISSION', 'sourceSha': 'a' * 40,
                   **{name + 'Sha256': digest for name, digest in hashes.items()},
                   'completedMigrations': 197, 'ledgerSha256': 'b' * 64, 'aclSha256': 'c' * 64}
        def execute(result, references=None):
            guards = []
            class Child:
                returncode = 0
                def communicate(self, data, timeout):
                    self.request = json.loads(data)
                    return json.dumps(result).encode(), b''
                def poll(self): return 0
            child = Child()
            with patch.object(m.shutil, 'which', return_value='/node'), \
                 patch.object(m, 'private_file_sha256', side_effect=lambda f: 'd' * 64 if str(f) == '/manifest' else hashes[next(k for k, v in files.items() if v == f)]), \
                 patch.object(m.subprocess, 'Popen', return_value=child) as popen, \
                 patch.object(m.subprocess, 'run', return_value=m.subprocess.CompletedProcess([], 0, b'')):
                output = m.observe_isolated_database_restore(lambda: guards.append(True), 'a' * 40, *files.values(), references=references)
                self.assertEqual(len(guards), 2)
                command = popen.call_args.args[0]
                self.assertEqual(command[0:7], ['/usr/bin/unshare', '--mount', '--net', '--ipc', '--pid', '--fork', '--kill-child=KILL'])
                self.assertEqual(command[-2:], ['--native-restore-worker', child.request['tempPath']])
                self.assertEqual(child.request['dumpSha256'], hashes['dump'])
                return output
        self.assertEqual(execute(receipt)['completedMigrations'], 197)
        with self.assertRaises(ValueError):
            execute({**receipt, 'dumpSha256': 'f' * 64})
        references = {'manifestPath': '/manifest', 'manifestSha256': 'd' * 64, 'restoreRoot': '/restore'}
        partial = {**receipt, 'referencesStatus': 'RECOVERED_PARTIAL_REFERENCES_NOT_ADMISSION', 'omittedSourceCount': 1,
                   'referenceCount': 1, 'verifiedBlobCount': 1, 'deleteMarkerCount': 0}
        with self.assertRaises(ValueError): execute(partial, references)

    def test_restore_timeout_stops_owned_process_and_reports_unknown(self):
        class Child:
            pid = 12345
            done = False
            def communicate(self, data, timeout):
                self.request = json.loads(data)
                raise m.subprocess.TimeoutExpired('fixture', timeout)
            def wait(self, timeout): self.done = True; return 0
            def poll(self): return 0 if self.done else None
        child = Child()
        with patch.object(m.shutil, 'which', return_value='/node'), \
             patch.object(m, 'private_file_sha256', return_value='a' * 64), \
             patch.object(m.subprocess, 'Popen', return_value=child), \
             patch.object(m.os, 'killpg') as kill:
            with self.assertRaisesRegex(ValueError, 'outcome unknown'):
                m.observe_isolated_database_restore(lambda: None, 'a' * 40, '/dump', '/globals', '/catalog')
            kill.assert_called_once_with(child.pid, m.signal.SIGTERM)
            self.assertFalse(Path(child.request['tempPath']).exists())

    def test_native_restore_setup_rejects_a_host_process_before_mounting(self):
        with patch.object(m.os, 'getpid', return_value=77), patch.object(m.subprocess, 'run') as mount:
            with self.assertRaisesRegex(ValueError, 'private native restore namespace required'):
                m.enter_native_restore(Path('/tmp/jg-frozen-restore-fixture'))
            mount.assert_not_called()

    def test_restore_real_sigterm_terminates_child_and_reports_unknown(self):
        program = r'''
import importlib.util, subprocess, sys
from pathlib import Path
from unittest.mock import patch
spec=importlib.util.spec_from_file_location('frozen',sys.argv[1]); m=importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
real_popen=subprocess.Popen
poll_factory=subprocess._PopenSelector._selector_cls
class ReadyPoll:
 def __init__(self):
  self.inner=poll_factory()
  self.ready=False
 def __getattr__(self,name): return getattr(self.inner,name)
 def poll(self,timeout):
  if not self.ready:
   self.ready=True
   print('POLL_READY',flush=True)
  return self.inner.poll(timeout)
def launch(*args,**kwargs):
 p=real_popen(['/bin/sleep','60'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,start_new_session=True)
 print(p.pid,flush=True); return p
with patch.object(m.shutil,'which',return_value='/node'), patch.object(m,'private_file_sha256',return_value='a'*64), patch.object(m.subprocess,'Popen',side_effect=launch), patch.object(m.subprocess,'run',return_value=subprocess.CompletedProcess([],0,b'')), patch.object(subprocess._PopenSelector,'_selector_cls',ReadyPoll):
 try: m.observe_isolated_database_restore(lambda:None,'a'*40,'/dump','/globals','/catalog')
 except InterruptedError: print('INTERRUPTED_UNKNOWN',flush=True)
'''
        parent = subprocess.Popen([sys.executable, '-c', program, str(Path(__file__).with_name('frozen-migration.py'))], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        child_pid = None
        try:
            child_pid = int(parent.stdout.readline().strip())
            self.assertEqual(parent.stdout.readline().strip(), 'POLL_READY')
            os.kill(parent.pid, m.signal.SIGTERM)
            output, _ = parent.communicate(timeout=15)
            self.assertEqual(parent.returncode, 0)
            self.assertIn('INTERRUPTED_UNKNOWN', output)
            with self.assertRaises(ProcessLookupError): os.kill(child_pid, 0)
        finally:
            if parent.poll() is None:
                parent.kill()
                parent.wait()
                if child_pid is not None:
                    try: os.killpg(child_pid, m.signal.SIGKILL)
                    except ProcessLookupError: pass

    def test_restore_real_timeout_terminates_child_and_reports_unknown(self):
        real_popen = subprocess.Popen
        children = []
        def launch(*_args, **_kwargs):
            child = real_popen(['/bin/sleep', '60'], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                               stderr=subprocess.DEVNULL, start_new_session=True)
            children.append(child)
            return child
        with patch.object(m.shutil, 'which', return_value='/node'), \
             patch.object(m, 'private_file_sha256', return_value='a' * 64), \
             patch.object(m.subprocess, 'Popen', side_effect=launch), \
             patch.object(m.subprocess, 'run', return_value=subprocess.CompletedProcess([], 0, b'')):
            with self.assertRaisesRegex(ValueError, 'outcome unknown'):
                m.observe_isolated_database_restore(lambda: None, 'a' * 40, '/dump', '/globals', '/catalog', timeout_seconds=0.05)
        self.assertIsNotNone(children[0].poll())

    def test_restore_defers_sigterm_during_directory_and_child_creation(self):
        real_mkdtemp = tempfile.mkdtemp
        class Child:
            pid = 12345
            done = False
            def poll(self): return 0 if self.done else None
            def wait(self, timeout): self.done = True; return 0
        for stage in ('directory', 'child'):
            child = Child()
            def directory(*args, **kwargs):
                result = real_mkdtemp(*args, **kwargs)
                if stage == 'directory': os.kill(os.getpid(), m.signal.SIGTERM)
                return result
            def launch(*_args, **_kwargs):
                if stage == 'child': os.kill(os.getpid(), m.signal.SIGTERM)
                return child
            with self.subTest(stage=stage), patch.object(m.shutil, 'which', return_value='/node'), \
                 patch.object(m, 'private_file_sha256', return_value='a' * 64), \
                 patch.object(m.tempfile, 'mkdtemp', side_effect=directory), \
                 patch.object(m.subprocess, 'Popen', side_effect=launch) as popen, \
                 patch.object(m.subprocess, 'run', return_value=m.subprocess.CompletedProcess([], 0, b'')), \
                 patch.object(m.os, 'killpg') as kill:
                with self.assertRaises(InterruptedError):
                    m.observe_isolated_database_restore(lambda: None, 'a' * 40, '/dump', '/globals', '/catalog')
                if stage == 'directory': popen.assert_not_called()
                else: kill.assert_called_once_with(child.pid, m.signal.SIGTERM)
    def test_failed_preconditions_never_migrate(self):
        for opts in ({'stopped_error': True}, {'mismatch': True}, {'writers': 1}, {'backup_mismatch': True}, {'admin_mismatch': True}, {'runtime_mismatch': True}, {'admin_peer': False}):
            calls, ok = self.simulate(**opts)
            self.assertFalse(ok)
            self.assertNotIn('pnpm', calls)
    def test_url_password_not_placed_in_arguments(self):
        _, _, env = m.parse_url('postgresql://owner:secret%3Avalue@localhost/db')
        self.assertEqual(env['PGPASSWORD'], 'secret:value')
        with self.assertRaises(ValueError):
            m.parse_url('postgresql://owner@localhost/db?options=-c')
        with self.assertRaises(ValueError):
            m.parse_url('postgresql://owner@localhost:0/db')

if __name__ == '__main__':
    unittest.main()
