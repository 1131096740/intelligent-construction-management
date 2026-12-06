# Task 5 · API security and concurrency audit

The audit covers the eight API modules in Wave 1. The local candidate is the uncommitted diff on `codex/task5-security-audit`, based on `a61441349a99736b5ced08f77d97906b02a567c8`. All fixtures use synthetic business records.

## Fixed findings

| Severity | File and symbol | Cause and fix | Jest regression |
| --- | --- | --- | --- |
| Medium | [`FileService.readPrivateFile`](../../services/api/src/file/file.service.ts) | Ordinary tickets could reach storage after the account was disabled or put back into initial-password setup. The download now checks the current account in the authorization transaction before reading storage. | [File defensive audit](../../services/api/src/file/file.defensive-audit.spec.ts) covers missing and inactive accounts, initial-password setup, and zero storage reads or successful-download audit writes on denial. |
| Medium | [`FileService.isFileReferenced`](../../services/api/src/file/file.service.ts) | The reference query used for unlinked attachments omitted settlement line attachments and recovery evidence. Both references are now checked while the file row is locked. | [File defensive audit](../../services/api/src/file/file.defensive-audit.spec.ts) verifies that a file owned by the caller is rejected when either reference exists. |
| Medium | [`SettlementRecoveryService.record` and `reverse`](../../services/api/src/settlement/settlement-recovery.service.ts) | Recovery replay omitted the date, linked payment, reason, and recorder. Reversal replay omitted evidence, reason, and recorder. The service compares the persisted facts against the normalized request under the existing balance lock and returns a conflict for a mismatch. | [Recovery defensive audit](../../services/api/src/settlement/settlement-recovery.defensive-audit.spec.ts) covers changed facts, a different recorder, an equivalent replay, and denial before replay lookup for a finance user outside the locked balance's project. |
| Medium | [`parseDate`](../../services/api/src/settlement/settlement-recovery.service.ts) and [`dateOnly`](../../services/api/src/expense-claim/expense-claim.service.ts) | The JavaScript date parser normalized some nonexistent calendar days. Both financial entry points require the parsed date to round-trip to the requested day. | [Recovery defensive audit](../../services/api/src/settlement/settlement-recovery.defensive-audit.spec.ts) and [expense payment defensive audit](../../services/api/src/expense-claim/expense-claim-payment.defensive-audit.spec.ts) reject calendar overflow before opening a transaction. |
| Low | [`FileController.download` and `downloadPackage`](../../services/api/src/file/file.controller.ts), [`ApprovalFormController.download`](../../services/api/src/approval/approval-form.controller.ts), and [`SignedContractSettlementController.attachmentDownload`](../../services/api/src/settlement/signed-contract-settlement.controller.ts) | Some private streams omitted cache or MIME-sniffing controls. Their extended filename parameter also left punctuation unescaped. All four streams now send the applicable no-store and nosniff headers and use the same filename encoder. | [File](../../services/api/src/file/file.defensive-audit.spec.ts), [approval](../../services/api/src/approval/approval.defensive-audit.spec.ts), and [signed-settlement](../../services/api/src/settlement/signed-settlement-download.defensive-audit.spec.ts) defensive audits check the affected PDF and ZIP responses. |
| Low | [`ApprovalProgressService.remind`](../../services/api/src/approval/approval-progress.service.ts) | Most approval types silently returned a previous result when the same reminder ID was submitted with a different explicit recipient list. The existing recipient comparison now runs for all native approval reminders. | [Approval defensive audit](../../services/api/src/approval/approval.defensive-audit.spec.ts) checks that a changed list conflicts and a reordered equivalent list returns the existing result without a second write or SMS. |

## Reviewed guarantees

| Module | Source and Jest evidence |
| --- | --- |
| `auth` | The JWT guard reloads account state and checks session version, temporary credential expiry, and the initial-password gate before attaching the user. The permission guard resolves the project from the actual claim, procurement, payment, receipt, or settlement where the action targets a record. [JWT defensive audit](../../services/api/src/auth/jwt-auth.defensive-audit.spec.ts) checks that ineligible accounts never reach private business handlers. |
| `organization` | Role and personnel writes recheck the active actor and company-level authority in the service. Role assignment validates the requested company or project scope, and elevated roles and protected personnel use the applicable administrator or chairman checks. |
| `file` | Ticket checks bind file, actor, expiry, and download mode. Consumption rechecks the applicable business access before storage. Specialized attachments use their business binding, and raw approval archives are refused by the ordinary ticket path. Existing tests cover pathname normalization, symlink containment, content integrity, and historical files. |
| `approval` | Approval identity separates applicant, reviewer, and represented approver and preserves only the explicit self-review exceptions. Scoped delegation queries require an exact action and resource, an enabled mandate, an inclusive start, an exclusive expiry, and two active accounts. The PDF route authorizes the business record before rendering the downloader's watermarked form. SMS retries require an authorized current duty and a confirmed failed attempt. [Approval defensive audit](../../services/api/src/approval/approval.defensive-audit.spec.ts) checks the expiry predicate and scope. |
| `settlement` | The ledger detail lookup limits results by visible projects and checks the row's read policy. Draft submission compares the requested revision in the write predicate. Approval and withdrawal use locked rows and current round or update markers. Recovery locks the project-owned balance before authorizing finance staff, checking the amount, and writing the entry and balance in one transaction. Signed settlement operations pass the project and record identifiers to the scoped database routines. |
| `funds-workbench` | The read-only entry requires a finance or comprehensive position. Project-linked list and count queries use the authorized project IDs from the compatibility snapshot. The historical company-expense query deliberately includes records without a project. |
| `expense-claim` | Draft mutations check the current handler, and project duties resolve against the claim's project. Submission, review, withdrawal, and payment read locked state before changing it. Payment replay uses the voucher and compares the claim, actor, date, amount, method, and note. The new payment tests cover negative, nonnumeric, and out-of-range cent values before any transaction starts. |
| `spot-procurement` | Procurement, version, payment, and receipt access resolves ownership or approval duties for the specific record. Existing tests cover cross-project denial, stale state, concurrent writes, and refund and execution payload mismatch. Payment and refund writes lock the relevant procurement and financial rows before validating remaining balance and replay facts. |

Business-specific authorization is authoritative for routes that use a participant, a frozen duty, or a database routine. Adding a blanket project-position decorator to those routes would change their approved access rules.

## Verification

The six new Jest suites contain 25 cases. Existing file test fixtures now supply account state for the new lookup.

| Check | Result |
| --- | --- |
| `pnpm --filter @jiangkong/api test -- --runInBand src/auth src/organization src/file src/approval src/settlement src/funds-workbench src/expense-claim src/spot-procurement` | Passed. 151 suites and 3,068 tests passed. Jest skipped 11 suites and 107 tests under the existing configuration. The first sandboxed run hit `listen EPERM`; the final run used authorized local loopback access. |
| `pnpm --filter @jiangkong/api typecheck` | Passed. |
| `pnpm --filter @jiangkong/api lint` | Passed. |
| `pnpm --filter @jiangkong/api build` | Passed. |
| `pnpm --filter @jiangkong/api check:business-errors` | Passed. |
| `git status --short` and `git diff --check` | Only the allowed API paths and this report appear in the local diff. No whitespace errors. |

The additional T1 PostgreSQL check is incomplete. The existing settlement-withdrawal runner stopped in `assertMigrationSource` before creating a container because `createHash` is undefined. The existing spot-procurement runner stopped at `prisma migrate deploy`, which reported an aborted transaction. Its last displayed migration was `20260827270000_pol12a_wage_statement_source_and_versions`. The log does not establish the originating SQL error. The runner confirmed cleanup of its temporary container and directory. Both runners stopped before exercising the business transitions, so the row-lock and replay conclusions above remain based on source review and Jest.

## Follow-up scope

The parallel owners of payment, project, invoice ledger, and contract should carry forward review of their role policy, financial concurrency, and archive authorization. The database verification owner has the two runner failures above as prerequisites for real concurrency evidence.
