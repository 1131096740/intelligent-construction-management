# AGENTS.md

## 单人 + AI 极简安全维护模式（2026-12-07 生效）

- **协作方式**：本项目由单一业务所有者（非程序员）与 AI 助手（Antigravity 等）共同维护。对外沟通一律使用通俗中文，不要求用户记命令；所有技术检查、测试、建分支、提 PR 与排障由 AI 完成。
- **单目录优先**：日常开发默认只在主目录 `/Users/leoyang/Projects/建工智管` 拉轻量功能分支推进；并行任务如确需临时 worktree，PR 合并后必须立即删除临时目录与已合分支，不再长期囤积旧分支/旧副本。
- **生产写入强确认**：任何对腾讯云生产服务器（`jgzg-prod`）、生产数据库、腾讯云 COS 私有桶的**写入、重启、迁移、发布或回滚**操作，必须先向所有者用大白话说明改动范围、风险与回滚点，获明确确认后才执行；只读体检与日志排查可在获授权后直接执行。日常运维与应急入口见 [单人极简运维手册](docs/runbooks/solo-maintenance.md)。
- **小步提交与复用 CI**：功能分支允许小步本地提交；推送、合并 PR 与正式发布遵循所有者确认。业务和迁移复用仓库现有 CI 与测试入口；同一环境故障连续两次失败或单目标排障超 1 小时即停止，汇报首因和可选方案等用户拍板（细节见[开发规程](docs/agents/development-loop.md#日常开发与排障)）。
- **合并后盯绿 `main` CI**：将 PR 合并进 `main` 后，AI **不得立即结束对话**，必须继续跟踪该合并提交触发的 `main` 分支完整 CI 运行直至全部门禁通过，再向所有者汇报合并完成；若 `main` CI 失败，须立即排查首因并推进修复，不允许把红灯遗留在 `main`。
- **进度卡精简**：`PROGRESS.md` 只保留一个当前条目，整份不超过 30 行；现役回执保留于 `docs/progress/`，历史月度汇总与验收回执归档到 `docs/archive/progress/`。修改 `AGENTS.md` 或 `docs/agents/` 时单独提交。

## Project Truth

- This is an enterprise construction project management system, not merely a WeChat mini program.
- Authoritative runtime and engineering truth lives in this repository: `AGENTS.md`, `PROGRESS.md`, `CONTEXT-MAP.md`, `docs/adr/`, active `docs/specs/`, Prisma schema/migrations, backend/frontend code, and production read-only evidence.
- For project operating ledger, construction-enterprise business, historical operating takeover, multi-company subledgers, unified business entry, and the approved direct-go-live mode, read the living specs `docs/specs/operating-ledger-and-funds.md` and `docs/specs/platform-architecture-and-unified-entry.md` alongside the gate-pinned baseline `docs/specs/2026-08-12-project-operating-ledger-construction-enterprise-takeover-unified-entry.md`; within that domain they supersede conflicting older trial-run or takeover rules.
- For current domain rules consolidated from the 193-rule simplification baseline and subsequent targeted specs, read the 6 living specs in `docs/specs/` (`contracts-and-settlements.md`, `operating-ledger-and-funds.md`, `procurement-and-expenses.md`, `approvals-and-notifications.md`, `organization-roles-and-access.md`, `platform-architecture-and-unified-entry.md`) plus `docs/specs/contract-word-layout-standard.md` (historical dated originals are archived in `docs/archive/specs/`, and owner decisions recorded in `AGENTS.md` or newer living specs take precedence over older clauses).
- The owner's Obsidian vault (`Ai-Obsidian/建工智管/`) is maintained independently as a human-readable business knowledge base and upstream vision reference; stale repository mirrors (`obsidian-current/`) were archived under Git tag `archive/pre-docs-governance-20261209`.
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

- The project is in stable production operation on `jgzg-prod` (current live SHA and migration baseline are tracked in `PROGRESS.md`).
- The accepted rollback scope is same-host isolated deploy -> rollback -> redeploy. Whole-host failure and cross-host takeover remain known residual risks, not completed evidence.
- Current priority: real business observation, usability & UI/UX polish, targeted bug fixes, and low-friction safe operations under the solo-maintainer workflow.
- Mobile and desktop target the same responsive Web system; OCR, full OA, attendance, HR, safety, and large dashboards stay out of scope unless explicitly requested by the owner.

## Architecture Decisions

- Web admin is the primary system: `Vue 3 + TypeScript + TDesign Web + Vite`.
- The legacy native WeChat mini-program skeleton (`apps/miniprogram`), `POST /auth/wx-login`, and empty `User.wxOpenid` column were permanently retired across Stage 1 (`#523`, 2026-12-08) and Stage 2 (`#610`, migration `#371`, 2026-12-09); the system is one responsive Web system for desktop and mobile.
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
- Contract terms cannot be edited directly in place after contract effectiveness. Formal un-signed changes require contract change or supplemental agreement approval, seal, archive, and a new contract version; as an approved simplified post-signing exception (owner decision `#515-A1`, 2026-12-08), already-signed offline supplemental agreements may be recorded directly through `ContractSignedChangeService` under `contract_director` confirmation without adding extra approval nodes.

## Approval Rules

- Contract signing and contract changes require chairman/general manager final approval.
- Chairman and general manager are an OR-sign node: either one may approve.
- Major contract changes are initiated by the contract handler (contract staff or contract director), then run serially with project manager always first: project manager -> contract director -> finance director -> deputy general manager -> chairman/general manager OR-sign (owner decision #2, 2026-12-20: retain `deputy_general_manager` as a mandatory node in contract & major change approval; owner decision 2026-12-23: all 17 approval flows run serially by default with `project_manager` at node 0 whenever present); budget director is not a mandatory node.
- Settlement approval does not go through chairman/general manager.
- Settlement cost-control review is approved by contract director alone; budget roles remain available for optional review but are not mandatory nodes.
- All payment approvals require chairman/general manager OR-sign approval.
- Contract archive files (including V2 mutually signed final contract archives) are ordinarily uploaded by contract staff and confirmed by contract director. Only for a mutually signed final contract, the same frozen handler who is currently an active contract director may upload and confirm their own file; this does not authorize another director, a non-handler, or `super_admin`.
- Settlement archive files are uploaded by contract staff and confirmed by contract director.
- Finance reads business archive files but does not upload contract/settlement archive files.
- Approval engine runs serially by default and must support instance freezing, conditional nodes, countersign, OR-sign, transfer, delegation, withdrawal, return to applicant, return to previous node (`return_to_previous` on non-first serial nodes `K >= 1`, returning to `K - 1` with mandatory reason; first node `0` and legacy in-flight parallel/frozen rounds only allow return to applicant cleanly for resubmission), reminders (SMS or in-app fallback), and full audit history.

## Key Roles

Use real business positions, not old generic roles:

- `chairman`
- `general_manager`
- `deputy_general_manager`
- `project_manager`
- `contract_director`
- `contract_staff`
- `budget_director`
- `budget_staff`
- `finance_director`
- `finance_accountant`（会计）
- `finance_staff`（出纳）
- `material_director`
- `material_staff`
- `engineering_department_director`
- `engineering_department_member`
- `engineering_director`
- `engineering_foreman`
- `engineering_tech`
- `comprehensive_director`
- `comprehensive_staff`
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
- Do not introduce a second UI library, low-code runtime, generic workflow engine, or unrelated full-site rewrite. The approved one-time migration of all structured business-entry surfaces to the unified entry engine is limited to the entry layer and follows `docs/specs/platform-architecture-and-unified-entry.md` and `docs/specs/2026-08-12-project-operating-ledger-construction-enterprise-takeover-unified-entry.md`; it does not authorize rewriting established business rules, approvals, or ledgers.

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
- 接手开发或运维（Antigravity 或其他 AI 助手）第一件事：先读 `PROGRESS.md`，涉及生产巡检或发布再读 `docs/runbooks/solo-maintenance.md`。

## Agent skills

### Issue tracker

任务、PRD 和分诊事项使用 GitHub Issues 管理。详见 `docs/agents/issue-tracker.md`。

### Triage labels

使用默认五态标签：`needs-triage`、`needs-info`、`ready-for-agent`、`ready-for-human`、`wontfix`。详见 `docs/agents/triage-labels.md`。

### Domain docs

采用 multi-context 布局，由根目录 `CONTEXT-MAP.md` 导航 API、Web Admin 与 shared-domain 的领域文档。详见 `docs/agents/domain.md`。
