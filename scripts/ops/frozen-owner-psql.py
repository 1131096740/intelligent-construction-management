#!/usr/bin/env python3
"""Owner psql adapter for the stopped-API migration; password remains in memory."""
import importlib.util
import os
from pathlib import Path
import sys
try:
    sys.dont_write_bytecode = True
    spec = importlib.util.spec_from_file_location('frozen_migration', Path(__file__).with_name('frozen-migration.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    _, _, env = module.parse_url(os.environ['DATABASE_OWNER_URL'])
    env['OPERATING_LEDGER_RUNTIME_ROLE'] = os.environ['OPERATING_LEDGER_RUNTIME_ROLE']
    os.execvpe('psql', ['psql', '-X', '-w', *sys.argv[1:]], env)
except Exception:
    print('OWNER_PSQL_FAILED', file=sys.stderr)
    sys.exit(1)
