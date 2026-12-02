#!/bin/bash
set -euo pipefail
input=$(cd "$(dirname "$0")" && pwd -P)
root=$1
ref=$2
workspace=$3
mode=$4
case "$mode" in settlement|template|draft|v7|invoice|pol279|pol280|pol108-core|pol108-facts|pol108-impacts|settlement290) ;; *) exit 2 ;; esac
git -C "$root" archive "$ref" \
 package.json pnpm-lock.yaml pnpm-workspace.yaml scripts/pnpm-workspace.mjs packages/shared-domain \
 services/api/package.json services/api/tsconfig.json services/api/jest.config.cjs services/api/tsconfig.build.json services/api/nest-cli.json \
 services/api/scripts/operational-write-freeze-policy.cjs services/api/scripts/operational-write-freeze-policy.d.cts \
 services/api/jest.task10-acceptance-paths.cjs services/api/jest.task09-task11-document-acceptance-paths.cjs \
 services/api/src services/api/prisma \
 services/api/assets/templates/{material-purchase-real-v1.docx,equipment-rental-real-v1.docx,labor-subcontract-real-v1.docx,generic-contract-v1.docx} | tar xf - -C "$workspace"
base=0a5b607cf912ffbb50237af2608ac8b2a5360c16
for file in database-dynamic-gate-manifest.json run-database-dynamic-gate-local.cjs; do
  path="services/api/prisma/$file"
  git -C "$root" show "$base:$path" > "$workspace/$path"
done
for file in task12-owned-280.test-support.ts contract-bill-batch-replace-concurrency.spec.ts contract-bill-transition-confirm-concurrency.spec.ts; do
  install -m 644 "$input/fixtures/$file" "$workspace/services/api/src/database/$file"
done
inventory="$input/workspace-inputs.json"
seal=fd8db51904b915a10d0e29e1ce4c778a5bdd4a09d5b038be03edee2036ae091f
if [[ $mode == settlement290 ]]; then
  inventory=-
  seal=ee78f187784d2afe4b21dcee782b40c9170d71dd9b0a965d39c6039711b4c009
elif [[ $mode == template ]]; then
  file=contract-template-scenario-concurrency.spec.ts
  install -m 644 "$input/fixtures/$file" "$workspace/services/api/src/database/$file"
  inventory="$input/template-workspace-inputs.json"
  seal=3d5f79419b889522fa00afec1eecb8d35c073e65d1bb31369cffb0ebb03f8075
elif [[ $mode == draft ]]; then
  install -m 644 "$input/fixtures/settlement-draft-lifecycle-concurrency.spec.ts" "$workspace/services/api/src/database/"
  install -m 644 "$input/fixtures/database-dynamic-gate-manifest.json" "$workspace/services/api/prisma/"
  inventory="$input/draft-workspace-inputs.json"
  seal=107b53fe273479a7a076cbaa4a4d3c9085fbdbef42a9296c5e564007209b6088
elif [[ $mode == pol108-* ]]; then
  install -m 644 "$input/fixtures/jest.runtime.config.cjs" "$workspace/services/api/"
  if [[ $mode == pol108-core ]]; then
    install -m 644 "$input/fixtures/operating-projection-postgresql.cases.ts" "$workspace/services/api/src/database/"
    inventory="$input/pol108-core-workspace-inputs.json"
    seal=0f047714affc78bf9b86811fbdaefbd6ff1b8f842594a0a48d5f7591451b7c6f
  else
    inventory="$input/pol108-scale-workspace-inputs.json"
    seal=c3a862ce52792f0ad42c7e0b24843801f4eb37ddce25c53a36d1c4bd7a1f802c
  fi
elif [[ $mode == invoice ]]; then
  install -m 644 "$input/fixtures/invoice-ledger.postgres.spec.ts" "$workspace/services/api/src/invoice-ledger/"
  inventory="$input/invoice-workspace-inputs.json"
  seal=15c44e716514fa383e2e74e32fda40924041392e0b2f8f123b5044fcc57b7dcc
fi
python3 - "$inventory" "$workspace" "$seal" <<'PY'
import hashlib,json,pathlib,sys
inventory, workspace = map(pathlib.Path,sys.argv[1:3])
if str(inventory)!="-" and hashlib.sha256(inventory.read_bytes()).hexdigest()!=sys.argv[3]:
    raise SystemExit('SETTLEMENT_289_WORKSPACE_MANIFEST')
paths=sorted(workspace.rglob('*'))
if any(path.is_symlink() for path in paths):
    raise SystemExit('SETTLEMENT_289_WORKSPACE_LINK')
actual=[dict(path=p.relative_to(workspace).as_posix(),sha256=hashlib.sha256(p.read_bytes()).hexdigest()) for p in paths if p.is_file()]
if str(inventory)=="-":
    if hashlib.sha256((json.dumps(actual,indent=2)+"\n").encode()).hexdigest()!=sys.argv[3]:
        raise SystemExit("SETTLEMENT_290_WORKSPACE_BYTES")
elif actual != json.loads(inventory.read_bytes()):
    raise SystemExit('SETTLEMENT_289_WORKSPACE_BYTES')
PY
