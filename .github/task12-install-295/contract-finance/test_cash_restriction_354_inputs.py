import json
from pathlib import Path
import runpy
import subprocess
import tempfile
import unittest


PLAN = Path(__file__).resolve().parent
REPO = PLAN.parents[2]
PROFILE = json.loads((PLAN / "cash-restriction-354-inputs.json").read_bytes())
PROVE_INPUTS = runpy.run_path(str(PLAN / "cash_restriction_354_inputs.py"))["cash_restriction_inputs"]


class CashRestrictionInputsTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.workspace = Path(temporary.name).resolve()
        self.candidate = subprocess.check_output(["git", "-C", str(REPO), "rev-parse", "HEAD"], text=True).strip()
        self.shared = self.workspace / next(
            name for name, entry in PROFILE["files"].items() if entry["historicalSha256"] is None
        )
        for name in PROFILE["files"]:
            target = self.workspace / name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(subprocess.check_output(["git", "-C", str(REPO), "show", f"{self.candidate}:{name}"]))

    def test_accepts_only_the_reviewed_runtime_files(self):
        actual = PROVE_INPUTS(REPO, self.workspace, self.candidate)
        self.assertEqual(actual, PROFILE["files"])
        self.assertEqual(sum(entry["historicalSha256"] is not None for entry in actual.values()), 4)
        self.assertEqual(sum(entry["historicalSha256"] is None for entry in actual.values()), 1)

    def test_rejects_altered_candidate_bytes(self):
        self.shared.write_bytes(self.shared.read_bytes() + b"\n")
        with self.assertRaisesRegex(ValueError, "CASH_RESTRICTION_354_CANDIDATE_INPUT"):
            PROVE_INPUTS(REPO, self.workspace, self.candidate)

    def test_rejects_a_symlink_even_with_matching_bytes(self):
        copy = self.shared.with_suffix(".copy")
        copy.write_bytes(self.shared.read_bytes())
        self.shared.unlink()
        self.shared.symlink_to(copy)
        with self.assertRaisesRegex(ValueError, "CASH_RESTRICTION_354_CANDIDATE_INPUT"):
            PROVE_INPUTS(REPO, self.workspace, self.candidate)

    def test_rejects_the_historical_commit_as_candidate(self):
        with self.assertRaisesRegex(ValueError, "CASH_RESTRICTION_354_CANDIDATE_INPUT"):
            PROVE_INPUTS(REPO, self.workspace, PROFILE["historicalCommit"])


if __name__ == "__main__":
    unittest.main()
