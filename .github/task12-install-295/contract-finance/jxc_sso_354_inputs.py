import hashlib
import json
from pathlib import Path
import re
import subprocess

ALLOWED_PREFIXES = (
    ("apps", "web-admin", "src"),
    ("packages", "shared-domain", "src"),
    ("services", "api", "src"),
    ("services", "api", "prisma"),
)
ALLOWED_SUFFIXES = (".ts", ".vue", ".cjs")
ALLOWED_SCOPES = frozenset(("bank", "onboarding", "procurement"))


def jxc_sso_inputs(repo, workspace, source_sha, scope=None):
    profile = json.loads(Path(__file__).with_name("jxc-sso-354-inputs.json").read_bytes())
    reviewed = profile["reviewedCommit"]
    historical = profile["historicalCommit"]
    if not all(re.fullmatch(r"[0-9a-f]{40}", sha) for sha in (source_sha, reviewed, historical)):
        raise ValueError("JXC_SSO_354_SOURCE_SHA")
    if scope is not None and scope not in ALLOWED_SCOPES:
        raise ValueError(f"JXC_SSO_354_SCOPE {scope}")

    merged_files = dict(profile["files"])
    deputy_path = Path(__file__).with_name("deputy-gm-354-inputs.json")
    if deputy_path.is_file():
        deputy = json.loads(deputy_path.read_bytes())
        if deputy["historicalCommit"] != historical or not re.fullmatch(r"[0-9a-f]{40}", deputy["reviewedCommit"]):
            raise ValueError("DEPUTY_GM_354_SOURCE_SHA")
        for relative, entry in deputy["files"].items():
            if relative in merged_files:
                prior = merged_files[relative]
                if entry.get("predecessorSha256") != prior["candidateSha256"]:
                    raise ValueError(f"DEPUTY_GM_354_CHAIN {relative}")
                if entry["historicalSha256"] != prior["historicalSha256"]:
                    raise ValueError(f"DEPUTY_GM_354_HISTORICAL_CHAIN {relative}")
            merged_files[relative] = entry

    def git(*args):
        return subprocess.check_output(["git", "-C", str(repo), *args])

    selected = {}
    for relative, entry in merged_files.items():
        parts = Path(relative).parts
        if (
            parts[:3] not in ALLOWED_PREFIXES
            or ".." in parts
            or not relative.endswith(ALLOWED_SUFFIXES)
            or relative.endswith((".test.ts", ".spec.ts", ".test.cjs"))
        ):
            raise ValueError(f"JXC_SSO_354_INPUT_PATH {relative}")
        scopes = entry.get("scopes")
        if not isinstance(scopes, list) or not scopes or not set(scopes) <= ALLOWED_SCOPES:
            raise ValueError(f"JXC_SSO_354_INPUT_SCOPE {relative}")
        if scope is not None and scope not in scopes:
            continue

        before = entry["historicalSha256"]
        if before is not None:
            historical_blob = git("show", f"{historical}:{relative}")
            if hashlib.sha256(historical_blob).hexdigest() != before:
                raise ValueError(f"JXC_SSO_354_HISTORICAL_INPUT {relative}")
        elif git("ls-tree", historical, "--", relative):
            raise ValueError(f"JXC_SSO_354_HISTORICAL_INPUT {relative}")

        if not git("ls-tree", source_sha, "--", relative):
            raise ValueError(f"JXC_SSO_354_CANDIDATE_INPUT {relative}")
        candidate_blob = git("show", f"{source_sha}:{relative}")
        file = workspace / relative
        if (
            hashlib.sha256(candidate_blob).hexdigest() != entry["candidateSha256"]
            or not file.is_file()
            or file.is_symlink()
            or file.resolve() != workspace.resolve() / relative
            or file.read_bytes() != candidate_blob
        ):
            raise ValueError(f"JXC_SSO_354_CANDIDATE_INPUT {relative}")
        selected[relative] = entry
    return selected
