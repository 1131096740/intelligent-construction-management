# AGENTS.md

## 开发执行规则（2026-12-03）

- 默认使用 `pstack:poteto-mode`。按[开发规程](docs/agents/development-loop.md#日常开发与排障)执行单代理、短里程碑和环境排障熔断。单代理和熔断与适用的 pstack 规则冲突时，以 pstack 为准。用户对当前任务明确设定的范围和停止条件仍优先。
- 在已授权的开发范围内，功能分支默认允许小步本地提交。推送、合并、发布及生产操作沿用原授权。提交只纳入本次任务的改动，保留用户和其他任务的已有改动。
- 业务和迁移复用仓库原有 CI 镜像、分组及入口。测试基建变更须先说明阻塞原因和改动成本，等用户确认。验证覆盖实际业务与生产风险，最终验收仍绑定定稿 SHA。
- `PROGRESS.md` 只保留一个当前条目，整份不超过 30 行。历史和验收回执归档到 `docs/progress/`。修改 `AGENTS.md` 或 `docs/agents/` 时，将规则单独提交，并按[同步规程](docs/agents/development-loop.md#状态与证据)同步到未合并的活跃分支。

## 当前开发授权

- 开发与隔离验证遵循 [开发规程](docs/agents/development-loop.md)。#382 已获 2026-11-13 持续隔离开发授权，普通失败可诊断、修复和重新验证；生产、真实数据及真实云服务写入仍另行确认。旧单次目录、令牌和失败回执保留，不复用。

## Project Truth

- This is an enterprise construction project management system, not merely a WeChat mini program.
- Current source of truth: Obsidian `Ai-Obsidian/建工智管/建工智管_第一阶段MVP_产品与架构设计.md`.
- For project operating ledger, construction-enterprise business, historical operating takeover, multi-company subledgers, unified business entry, and the approved direct-go-live mode, read `docs/specs/2026-08-12-project-operating-ledger-construction-enterprise-takeover-unified-entry.md`; within that domain it supersedes conflicting older trial-run or takeover rules.
- Upstream reference: Obsidian `建工智管_完整方案_20260608.md`.
- Older notes/code describing 6 approval types, 8 roles, WeChat cloud database, or 41 cloud functions are historical references only.

## Phase 1 Scope

Build the enterprise core loop for approval, contract, settlement, payment, seal, archive, PDF, and audit.

Required business chain:

```text
contract draft
  -> payment terms entry
  -> contract approval
  -> seal approval
  -> signed contract archive confirmation
  -> contract version effective
  -> settlement approval
  -> signed settlement archive confirmation
  -> settlement effective
  -> payment request approval
  -> approved pending payment
  -> cashier payment execution
  -> payment voucher upload
  -> finance record, PDF archive, audit log
```

Do not dilute Phase 1 with full material issuing, attendance, HR onboarding/offboarding, safety workflow, full cost dashboard, or saving-bonus features. Leave extension points only.

## Current Phase

- The project is in production operation and post-go-live governance under a documented `Conditional Go` decision.
- The accepted rollback scope is same-host isolated deploy -> rollback -> redeploy. Whole-host failure and cross-host takeover remain known residual risks, not completed evidence.
- Do not expand new major modules unless `PROGRESS.md` says the real trial run is blocked by them.
- The project-operating-ledger and unified-entry scope in `docs/specs/2026-08-12-project-operating-ledger-construction-enterprise-takeover-unified-entry.md` is an explicitly approved product re-scope for planning; it is not by itself authorization to implement, migrate data, clear data, commit, deploy, or write production state.
- Current priority: production observation, real business sign-off, historical contract takeover, contract master sign-off, draft lifecycle cleanup, and removal of obsolete development/worktree state.
- Mini-program runtime retirement is approved but not yet implemented. Mobile and desktop target the same responsive Web system; OCR, full OA, invoicing, attendance, HR, safety, and large dashboards stay out of current P0 unless explicitly re-scoped.

## Architecture Decisions

- Web admin is the primary system: `Vue 3 + TypeScript + TDesign Web + Vite`.
- Current repository still contains the legacy native WeChat mini-program skeleton and `/auth/wx-login`, but the approved target architecture is one responsive Web system for desktop and mobile. Retirement must follow the staged plan and production data gate.
- Backend is the business center: `Node.js + NestJS + PostgreSQL`.
- Deploy target: Tencent Cloud Lighthouse, HTTPS, PostgreSQL not public, Tencent COS private bucket.
- Do not use fixed IP allowlists; use strong identity, permissions, private files, audit logs, and backups.
- All retained clients must call the same backend API. Frontends must not access database or object storage directly.

## Core Business Rules

- Contract and settlement must be archived and confirmed before they become effective.
- No settlement may be created from a non-effective contract version.
- No payment request may be created from a non-effective settlement.
- Payment approval is not actual payment. Approved payments enter `approved_pending_payment`.
- Actual payment is recorded separately by finance/cashier, with voucher upload.
- One settlement may have multiple payment requests and multiple actual payment executions.
- Payment amount checks must be enforced in backend transactions.
- Contract payment terms are versioned. Historical settlements/payments must keep their original `contract_version_id` and `payment_terms_version_id`.
- Contract terms cannot be edited after contract effectiveness. Changes require contract change or supplemental agreement approval, seal, archive, and a new contract version.

## Approval Rules

- Contract signing and contract changes require chairman/general manager final approval.
- Chairman and general manager are an OR-sign node: either one may approve.
- Major contract changes are initiated by the contract handler (contract staff or contract director), then use contract director -> project manager -> finance director -> chairman/general manager OR-sign; budget director is not a mandatory node.
- Settlement approval does not go through chairman/general manager.
- Settlement cost-control review is approved by contract director alone; budget roles remain available for optional review but are not mandatory nodes.
- All payment approvals require chairman/general manager OR-sign approval.
- Contract archive files are ordinarily uploaded by contract staff and confirmed by contract director. Only for a mutually signed final contract, the same frozen handler who is currently an active contract director may upload and confirm their own file; this does not authorize another director, a non-handler, or `super_admin`.
- Settlement archive files are uploaded by contract staff and confirmed by contract director.
- Finance reads business archive files but does not upload contract/settlement archive files.
- Approval engine must support instance freezing, conditional nodes, countersign, OR-sign, transfer, delegation, withdrawal, reject to previous node, return to applicant, reminders, and full audit history.

## Key Roles

Use real business positions, not old generic roles:

- `chairman`
- `general_manager`
- `project_manager`
- `contract_director`
- `contract_staff`
- `budget_director`
- `budget_staff`
- `finance_director`
- `finance_staff`
- `material_director`
- `material_staff`
- `engineering_director`
- `engineering_foreman`
- `engineering_tech`
- `comprehensive_director`
- `employee`
- `super_admin` only for technical administration, not business approval.

## Security Baseline

- All sensitive files must live in private object storage.
- File download must go through backend permission checks and short-lived URLs.
- Audit log required for login, approval, archive upload/confirmation, payment execution, voucher upload, permission changes, document voiding, and sensitive file download.
- Sensitive actions require second confirmation.
- Secrets must not be committed or exposed to any client.

## Frontend UI Governance

- Web Admin uses Vue 3 + TypeScript + TDesign Vue Next.
- TDesign is the only base UI component library.
- Base UI controls must use TDesign first: buttons, inputs, selects, tables, dialogs, drawers, tags, tabs, cards, alerts, messages, upload controls, and forms.
- If similar UI structure appears more than twice, extract a reusable component before adding a third copy.
- Business components must compose TDesign and `--jg-*` design tokens; they must not create a second visual system.
- Colors, font sizes, spacing, radii, shadows, and layout dimensions must come from project design tokens or TDesign variables.
- Pages live in `apps/web-admin/src/pages/<domain>/`.
- Domain-only components live in `apps/web-admin/src/pages/<domain>/components/`.
- Cross-domain reusable components live in `apps/web-admin/src/components/`.
- API calls live in `apps/web-admin/src/api/<domain>.api.ts`; pages must not call `fetch` directly.
- Pure helpers live in `apps/web-admin/src/lib/` or the nearest existing helper module.
- Do not introduce a second UI library, low-code runtime, generic workflow engine, or unrelated full-site rewrite. The approved one-time migration of all structured business-entry surfaces to the unified entry engine is limited to the entry layer and follows `docs/specs/2026-08-12-project-operating-ledger-construction-enterprise-takeover-unified-entry.md`; it does not authorize rewriting established business rules, approvals, or ledgers.

## Engineering Discipline

- Keep changes surgical and aligned with the current MVP.
- Do not resurrect old 6-flow mini-program assumptions.
- Prefer domain models and backend invariants over front-end-only validation.
- Add tests around money, status transitions, permission checks, and version traceability.
- When uncertain about business rules, stop and ask; do not silently choose a shortcut.

## Verification

- 变更分档（T1 资金与不可逆 / T2 业务行为 / T3 展示与文档）与各档必做检查见[开发规程的「变更分档与必做检查」](docs/agents/development-loop.md#变更分档与必做检查)。PR 正文须写 `验证分档: Tn`：CI 按改动路径自动计算，降档即失败；本地先跑 `pnpm verify:verification-tier:local`。
- Web UI changes: run the narrowest relevant Vitest, then `typecheck`, `lint`, and `check:ui`.
- API business changes: run targeted Jest plus `typecheck` and `lint`.
- Money, permission, status transition, archive, PDF, and audit changes require backend tests.
- Production/trial-run work must follow the relevant runbook or verify script and update `PROGRESS.md`.
- 本地一次性测试资源的创建、修改、任务收尾或硬退出遗留处理，先读 `docs/runbooks/local-development-docker-cleanup.md`。

## 进度跟踪

- 项目实时进度以 `PROGRESS.md` 为唯一登记入口；状态结论仍必须与代码、Schema、迁移、测试、Git/部署和生产只读证据交叉核验。
- 交付状态变化时，按开发规程更新 `PROGRESS.md`。
- 接手开发（CodeX 或 Claude）第一件事：先读 `PROGRESS.md`。

## Agent skills

### Issue tracker

任务、PRD 和分诊事项使用 GitHub Issues 管理。详见 `docs/agents/issue-tracker.md`。

### Triage labels

使用默认五态标签：`needs-triage`、`needs-info`、`ready-for-agent`、`ready-for-human`、`wontfix`。详见 `docs/agents/triage-labels.md`。

### Domain docs

采用 multi-context 布局，由根目录 `CONTEXT-MAP.md` 导航 API、Web Admin 与 shared-domain 的领域文档。详见 `docs/agents/domain.md`。
