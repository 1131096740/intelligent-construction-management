# 建工智管文档导航

仓库文档分为「当前控制面、核心规格与 ADR、运维与操作手册、上线与审计回执」四类。日常开发与运维只需沿默认阅读顺序进入，无需翻阅历史过程日志。

## 默认阅读顺序

1. [`PROGRESS.md`](../PROGRESS.md)：当前线上版本、迁移基线、回滚点与下一步。
2. [`AGENTS.md`](../AGENTS.md)：单人极简维护模式、核心业务红线、岗位矩阵与验证分档。
3. [`CONTEXT-MAP.md`](../CONTEXT-MAP.md)：定位 API、Web Admin、shared-domain、清单与运维入口。
4. [`docs/runbooks/solo-maintenance.md`](runbooks/solo-maintenance.md)：日常巡检、发版强确认与应急回滚手册。
5. [`docs/agents/development-loop.md`](agents/development-loop.md)：T1/T2/T3 变更分档、排障熔断与验证规程。

## 核心规格与设计基线

- **项目经营总账、施工企业经营、历史接管、多公司主体分账与统一业务录入**：[`2026-08-12 经营总账与统一录入正式规格`](specs/2026-08-12-project-operating-ledger-construction-enterprise-takeover-unified-entry.md)（同时为 `inspect-pol21` 验收脚本读取的基线文档）。
- **193 条业务简化基线（`#382`，已闭环上线）**：[`2026-11-05 业务简化与统一上线规格`](specs/2026-11-05-enterprise-simplification-spec.md)；如与后续业主拍板冲突（例如 `#515-A1`/`#515-A2`、`#617` 会计/出纳拆分），以 `AGENTS.md` 与更新日期规格为准。
- **近期专项业务规格**：
  - [`2026-12-10 待办短信工作日两次合并汇总、15 条新增纯文字模板与人工催办升级`](specs/2026-12-10-sms-twice-daily-digest-and-expanded-templates.md)（演进并局部覆盖 `2026-12-07` 短信规格；配套运维说明：[`approval-progress-sms.md`](runbooks/approval-progress-sms.md)）
  - [`2026-12-07 短信多场景纯文字模板、退回通知与超期催办`](specs/2026-12-07-sms-domain-templates-rejection-coverage-overdue-reminder.md)（配套运维说明：[`approval-progress-sms.md`](runbooks/approval-progress-sms.md)）
  - [`2026-12-08 现金账户纳入付款主体、项目成本归属与项目现金回流登记`](specs/2026-12-08-public-cash-operational-payment-and-cash-return.md)
  - 其余已落地专项规格（合同清单与结算 V2、草稿生命周期、合同分类核算、员工入职、综合采购、多项目范围、公司互转、精简人事 V2 等）按日期沉淀在 [`docs/specs/`](specs/)。
- **架构决策记录（ADR）**：[`docs/adr/`](adr/)（`0001`–`0005`），记录合同变更权威、文书修订语义、资金执行四轴、余额核对冻结覆盖集合与离线 `docx4j` 运行时等关键决策。
- **UI/UX 与版式标准**：
  - [`web-admin-v2-enterprise-ui.md`](design/web-admin-v2-enterprise-ui.md)：全站设计、UI 与 UX 定稿规范。
  - [`建工智管_合同Word版式标准.md`](design/建工智管_合同Word版式标准.md)：合同 DOCX 字体与版式基线（后端 `contract-document-font-policy.ts` 引用）。
- **备份身份与恢复演练**：[`production-db-backup-identity.md`](runbooks/production-db-backup-identity.md)、[`real-copy-migration-restore-cutover-rehearsal.md`](runbooks/real-copy-migration-restore-cutover-rehearsal.md)（取代历史 2026-07-15 异机备份手册）。

## 目录职责

| 路径 | 分类 | 是否持续维护 | 用途 |
| --- | --- | --- | --- |
| `docs/agents/` | 当前控制面 | 是 | 开发规程、领域文档规则、GitHub Issue 与分诊标签规则 |
| `docs/runbooks/` | 当前控制面 | 是 | 运维巡检、备份恢复、本地门禁、Docker 清理与受控工具手册 |
| `docs/adr/` | 架构决策 | 追加为主 | 关键且难逆转的架构/资金/文书决策记录 |
| `docs/specs/` | 业务与技术规格 | 按专项追加 | 经业务所有者确认的核心规格（新决策覆盖旧条款时以 `AGENTS.md` 与新日期规格为准） |
| `docs/design/` | 现役设计规范 | 决策变化时 | 整站 UI/UX 定稿规范、Word 版式标准及专项对账契约 |
| `docs/guides/` | 业务操作说明 | 随功能更新 | 员工账号、基础资料、项目花名册、综合采购等简明操作单 |
| `docs/product/` | 生成证据与台账 | 是 | 路由、Web API wrapper、页面动作与能力矩阵治理 |
| `docs/progress/` | 上线与 T1 审计回执 | 追加为主 | 生产上线回执（`*-prod-*`）、T1 验收入库回执（`*-receipt.md`）与备份恢复证据 |
| `docs/data-migrations/`、`docs/test-evidence/` | 历史迁移与视觉夹具 | 冻结参考 | 结算 V2 迁移方案、零星采购表单 PDF 视觉检查夹具 |

## 新文档规则

- 普通单测通过不单独新建进度文档，直接更新对应 Issue/PR 与 `PROGRESS.md` 摘要。
- 只有生产发布、T1 变更验收入库、恢复演练、安全审计或跨会话重大交接，才新增 `docs/progress/YYYY-MM-DD-*.md`。
- `PROGRESS.md` 始终只保留最新 1 条生产状态，整份不超过 30 行；历史回执沉淀到 `docs/progress/`。
- 修改 `AGENTS.md` 或 `docs/agents/` 时单独提交；不新增第二份重复的根级指令副本（`CLAUDE.md` 仅作指向 `AGENTS.md` 的跳转入口）。

## 历史过程文档归档（Git Tag 留痕）

为防止过期过程日志与早期方案误导日常开发与 AI 检索，已闭环的历史过程文档已通过受保护 Git 标签完整留档后移出主干，随时可无损只读还原：

- `archive/pre-phase2-cleanup-20261208`（`#554`）：2026-07 根目录 `UI_*.md` 报告、2026-07-10 至 07-30 进度日志及早期 `docs/superpowers/`（408 份文件）。
- `archive/pre-docs-governance-20261209`（文档治理方案 2）：2026-07 至 11 月上线前过程日志与旧 `PROGRESS.md` 转储、已闭环 `#382` 45 项拆单计划（`docs/plans/`）、幸存 `docs/superpowers/`、过期根目录 7 月大报告与 `prd.md`、早期中文 `docs/design/` 草案、历史一次性上线手册与停更的 `obsidian-current/` 镜像（其中原 `systemd` 注释引用的旧备份/保留策略文档均在此标签留档，现役备份契约以 `docs/runbooks/production-db-backup-identity.md` 为准）。
- 只读查看历史文档示例：`git show archive/pre-docs-governance-20261209:<原相对路径>`。
