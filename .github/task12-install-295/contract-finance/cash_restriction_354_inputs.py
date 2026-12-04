import hashlib
import json
from pathlib import Path
import re
import subprocess


def cash_restriction_inputs(repo, workspace, source_sha):
    profile = json.loads(Path(__file__).with_name("cash-restriction-354-inputs.json").read_bytes())
    reviewed = profile["reviewedCommit"]
    historical = profile["historicalCommit"]
    if not all(re.fullmatch(r"[0-9a-f]{40}", sha) for sha in (source_sha, reviewed, historical)):
        raise ValueError("CASH_RESTRICTION_354_SOURCE_SHA")

    def git(*args):
        return subprocess.check_output(["git", "-C", str(repo), *args])

    for relative, entry in profile["files"].items():
        parts = Path(relative).parts
        if parts[:3] != ("services", "api", "src") or ".." in parts or not relative.endswith(".ts"):
            raise ValueError(f"CASH_RESTRICTION_354_INPUT_PATH {relative}")
        before = entry["historicalSha256"]
        if before is not None:
            historical_blob = git("show", f"{historical}:{relative}")
            if hashlib.sha256(historical_blob).hexdigest() != before:
                raise ValueError(f"CASH_RESTRICTION_354_HISTORICAL_INPUT {relative}")
        elif git("ls-tree", historical, "--", relative):
            raise ValueError(f"CASH_RESTRICTION_354_HISTORICAL_INPUT {relative}")

        if not git("ls-tree", source_sha, "--", relative):
            raise ValueError(f"CASH_RESTRICTION_354_CANDIDATE_INPUT {relative}")
        candidate_blob = git("show", f"{source_sha}:{relative}")
        file = workspace / relative
        if (
            hashlib.sha256(candidate_blob).hexdigest() != entry["candidateSha256"]
            or not file.is_file()
            or file.resolve() != workspace.resolve() / relative
            or file.read_bytes() != candidate_blob
        ):
            raise ValueError(f"CASH_RESTRICTION_354_CANDIDATE_INPUT {relative}")
    return profile["files"]
