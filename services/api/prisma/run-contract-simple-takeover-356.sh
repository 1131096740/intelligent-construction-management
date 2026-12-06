#!/bin/bash
set -euo pipefail
umask 077

if [[ $# -ne 1 ]]; then
  echo "Usage: $0 <40-hex-candidate-sha>" >&2
  exit 64
fi

sha=$1
root=$(git rev-parse --show-toplevel)
if [[ ! $sha =~ ^[a-f0-9]{40}$ ]] || [[ $(git -C "$root" rev-parse HEAD) != "$sha" ]]; then
  echo "SIMPLE_TAKEOVER_356_SHA_MISMATCH" >&2
  exit 65
fi

exec node "$root/services/api/prisma/run-contract-simple-takeover-local.cjs"
