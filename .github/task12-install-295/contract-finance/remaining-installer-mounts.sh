#!/bin/bash

# Append the selected installer to the caller's existing read-only mount list.
append_remaining_installer() {
  local source_mode=$1
  local retained=${2:-}
  local installer="$common/installer.cjs"
  if [[ $source_mode == voucher-354 ]]; then
    [[ $retained == owner || $retained == retained ]] || return 64
    local material="$work/voucher-354-material" profile repo_root=${root:-${repo:-}}
    [[ -n $repo_root ]] || return 65
    python3 "$plan/stage-payment-execution.py" "$repo_root/.github/task12-install-290/payment" "$common" "$material" --voucher-354
    cp "$material/installer.cjs" "$work/installer.cjs"
    installer="$work/installer.cjs"
    if [[ $retained == retained ]]; then
      node - "$installer" "$plan/remaining-retained-353-installer.patch" <<'JS'
const fs=require('node:fs'),assert=require('node:assert/strict'),{createHash}=require('node:crypto');
const [file,patch]=process.argv.slice(2),bytes=fs.readFileSync(patch);
assert.equal(createHash('sha256').update(bytes).digest('hex'),'24126ad40c01faca7242f47b8c1d3cc8175bff34aef2d5022fa27aad21a2541c');
let block=bytes.toString('utf8').split('\n').filter(line=>line.startsWith('+')&&!line.startsWith('+++')).map(line=>line.slice(1)).join('\n');
assert.equal(block.split("profile.assertSource(material,require('./multi-witness.cjs').final);").length,2);
block=block.replaceAll('353Retained','354Retained').replaceAll('353MultiWitnessForProfile','354MultiWitnessForProfile')
  .replace("require('./payment-refund-353-profile.cjs')","require('./voucher-354-profile.cjs')")
  .replace("profile.assertSource(material,require('./multi-witness.cjs').final);","profile.assertSource(material,material.sourceSha);");
fs.appendFileSync(file,'\n'+block+'\n');
JS
      if [[ ${3-} == cleanup ]]; then
        (cd "$work" && git apply "$plan/remaining-retained-354-cleanup.patch")
      fi
    fi
    chmod 0644 "$installer"
    for profile in terminal.cjs terminal.json payout-terminal.cjs multi-witness.cjs upward-archive-332-profile.cjs historical-takeover-333-profile.cjs historical-settlement-334-profile.cjs expense-witness-345-profile.cjs expense-witness-346-profile.cjs expense-witness-349-profile.cjs expense-witness-prefixes.json signed-settlement-350-profile.cjs company-history-352-profile.cjs payment-refund-353-profile.cjs payment-execution-354.cjs voucher-354-profile.cjs candidate-ledger-replacements.json; do
      args+=(--mount "type=bind,src=$material/$profile,dst=/qualification/$profile,readonly")
    done
    args+=(--mount "type=bind,src=$plan/finance-adjacent-payment-353.cjs,dst=/qualification/finance-adjacent-payment-353.cjs,readonly"
      --mount "type=bind,src=$plan/issue-ordered/post-business-checks.cjs,dst=/qualification/issue-ordered/post-business-checks.cjs,readonly"
      --mount "type=bind,src=$installer,dst=/qualification/installer.cjs,readonly")
    return
  fi
  if [[ $source_mode == signed-settlement-350 || $source_mode == company-history-352 || $source_mode == payment-refund-353 ]]; then
    [[ $source_mode != signed-settlement-350 || ${GITHUB_ACTIONS:-} != true ]] || return 64
    case "$source_mode:$retained" in
      signed-settlement-350:retained|signed-settlement-350:owner|company-history-352:owner|company-history-352:retained|payment-refund-353:owner|payment-refund-353:retained) ;;
      *) return 64 ;;
    esac
  fi
  if [[ $source_mode == expense-witness-346 || $source_mode == expense-witness-349 || $source_mode == signed-settlement-350 || $source_mode == company-history-352 || $source_mode == payment-refund-353 ]]; then
    local count=${source_mode##*-}
    node "$plan/stage-historical-takeover-333.cjs" "$work" historical-settlement-334
    installer="$work/installer.cjs"
    (cd "$work" && git apply --unidiff-zero "$plan/expense-witness/installer.patch")
    if [[ $count != 346 ]]; then
      (cd "$work" && git apply --unidiff-zero "$plan/expense-witness/installer-349.patch")
    fi
    if [[ $count == 350 || $count == 352 || $count == 353 ]]; then
      (cd "$work" && git apply --unidiff-zero "$plan/expense-witness/installer-350.patch")
    fi
    if [[ $count == 352 || $count == 353 ]]; then
      (cd "$work" && git apply --unidiff-zero "$plan/expense-witness/installer-352.patch")
    fi
    if [[ $count == 353 ]]; then
      (cd "$work" && git apply --unidiff-zero "$plan/expense-witness/installer-353.patch")
    fi
    local expected
    expected=$(node -p 'require(process.argv[1]).installerSha256' "$plan/$source_mode-profile.cjs")
    [[ $(shasum -a 256 "$installer" | cut -d ' ' -f1) == "$expected" ]] || return 65
    if [[ $retained == retained ]]; then
      (cd "$work" && git apply --unidiff-zero "$plan/remaining-retained-$count-installer.patch")
      case $count in
        346) expected=56f967b52054cf6d756997316a700324f2a8ac83bda6063f6fde20cd5ca0bb22 ;;
        349) expected=8b502a6438c3a8a2f3ea100775c339ddde0602d8ffbe60c197ea0ab3a437b207 ;;
        352) expected=4f265fd9fb44813b1bdc5a2afc7e91ccee5d4f21c7dc1b6e7c33f21219ca2c6f ;;
        353) expected=821fd3f423b6da17d20ad203457ff075fd5d93093dcc20289cff9ce85cf1d08a ;;
        350) expected=$(node -p 'require(process.argv[1]).retainedInstallerSha256' "$plan/$source_mode-profile.cjs") ;;
      esac
      [[ $(shasum -a 256 "$installer" | cut -d ' ' -f1) == "$expected" ]] || return 65
    fi
    chmod 0644 "$installer"
    local profile
    for profile in upward-archive-332-profile.cjs historical-takeover-333-profile.cjs historical-settlement-334-profile.cjs expense-witness-345-profile.cjs expense-witness-346-profile.cjs expense-witness-prefixes.json; do
      args+=(--mount "type=bind,src=$plan/$profile,dst=/qualification/$profile,readonly")
    done
    if [[ $count != 346 ]]; then
      args+=(--mount "type=bind,src=$plan/expense-witness-349-profile.cjs,dst=/qualification/expense-witness-349-profile.cjs,readonly")
    fi
    if [[ $count == 350 || $count == 352 || $count == 353 ]]; then
      args+=(--mount "type=bind,src=$plan/signed-settlement-350-profile.cjs,dst=/qualification/signed-settlement-350-profile.cjs,readonly")
    fi
    if [[ $count == 352 || $count == 353 ]]; then
      args+=(--mount "type=bind,src=$plan/company-history-352-profile.cjs,dst=/qualification/company-history-352-profile.cjs,readonly")
    fi
    if [[ $count == 353 ]]; then
      args+=(--mount "type=bind,src=$plan/payment-refund-353-profile.cjs,dst=/qualification/payment-refund-353-profile.cjs,readonly"
        --mount "type=bind,src=$plan/finance-adjacent-payment-353.cjs,dst=/qualification/finance-adjacent-payment-353.cjs,readonly"
        --mount "type=bind,src=$plan/issue-ordered/post-business-checks.cjs,dst=/qualification/issue-ordered/post-business-checks.cjs,readonly")
    fi
  elif [[ $source_mode == historical-settlement-334 ]]; then
    local installer_mode=$source_mode
    if [[ $retained == retained ]]; then installer_mode+=-remaining; fi
    node "$plan/stage-historical-takeover-333.cjs" "$work" "$installer_mode"
    installer="$work/installer.cjs"
    local profile
    for profile in historical-takeover-333-profile.cjs historical-settlement-334-profile.cjs; do
      args+=(--mount "type=bind,src=$plan/$profile,dst=/qualification/$profile,readonly")
    done
  fi
  args+=(--mount "type=bind,src=$installer,dst=/qualification/installer.cjs,readonly")
}
