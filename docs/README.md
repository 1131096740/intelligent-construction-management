# 建工智管文档导航

仓库文档收敛为「核心控制面、6 份现行活文档与版式规范、ADR 架构决策、运维与操作手册、产品治理证据、现役发版回执与分层归档」结构。日常开发与运维只需沿默认阅读顺序进入，无需翻阅历史碎片文档。

## 默认阅读顺序

1. [`PROGRESS.md`](../PROGRESS.md)：当前线上版本、迁移基线、回滚点与下一步。
2. [`AGENTS.md`](../AGENTS.md)：单人极简维护模式、核心业务红线、岗位矩阵与验证分档。
3. [`CONTEXT-MAP.md`](../CONTEXT-MAP.md)：定位 API、Web Admin、shared-domain、清单与运维入口。
4. [`docs/runbooks/solo-maintenance.md`](runbooks/solo-maintenance.md)：日常巡检、发版强确认与应急回滚手册。
5. [`docs/agents/development-loop.md`](agents/development-loop.md)：T1/T2/T3 变更分档、排障熔断与验证规程。

## 六大核心活文档（Living Specs）与规范基线

- [`contracts-and-settlements.md`](specs/contracts-and-settlements.md)：合同分类（表内/表外/对上/业主）、四层金额口径、内部先审批后盖章及 `#515-A1`/`#515-A2` 变更与归档规则、草稿清理与可见性矩阵、简易已签结算与全口径台账。
- [`operating-ledger-and-funds.md`](specs/operating-ledger-and-funds.md)：项目经营总账、付款执行与退款、公司资金/公共现金、`#578` 员工暂支备用金、接管基准日三态防错与营业外收入（`记法 B`）、历史合同/费用接管及清分对账导出红线。
- [`procurement-and-expenses.md`](specs/procurement-and-expenses.md)：零星材料采购与综合采购分流（取消收货）、批次成本确认、报销三类收敛与多维费用分类、对公现金归属与期初核销通道（`#704`）、合并报销与按收款人合批实付（`#707`）。
- [`approvals-and-notifications.md`](specs/approvals-and-notifications.md)：审批引擎能力、含 `#507` 最新调整的固定并联岗位矩阵、站内铃铛/条幅、快慢双轨短信引擎（工作日 `09:30`/`14:30` 汇总 + 30 条纯文字无变量模板与平滑回退）。
- [`organization-roles-and-access.md`](specs/organization-roles-and-access.md)：22 个正式业务岗位与 `super_admin` 边界、项目可见范围、唯一施工企业永久绑定、员工自助入职（`#750`）与精简人事 V2（`EmploymentPeriod`/`PersonnelChange`）。
- [`platform-architecture-and-unified-entry.md`](specs/platform-architecture-and-unified-entry.md)：前后端栈、全平台 4 位小数与人民币大写到厘毫、`BusinessEntryForm`/`UserFormDraft` 统一录入草稿箱、**V3 整站 UI/UX 定稿规范（WCAG AA Token、3 档断点、4 类骨架、15 个底座、L0–L3 确认分级）** 与自动化硬门禁。
- **专项版式与受门禁锚定原文**：
  - [`contract-word-layout-standard.md`](specs/contract-word-layout-standard.md)：合同 DOCX 版式与字体标准（后端 `contract-document-font-policy.ts` 引用）。
  - [`2026-08-12-project-operating-ledger-construction-enterprise-takeover-unified-entry.md`](specs/2026-08-12-project-operating-ledger-construction-enterprise-takeover-unified-entry.md)：受 `scripts/inspect-pol21-cross-domain-acceptance.mjs` 硬解析校验第 28 节的原始总纲（最新规则优先查上方活文档）。
- **架构决策记录（ADR）**：[`docs/adr/`](adr/)（`0001`–`0005`），记录合同变更权威、文书修订语义、资金执行四轴、余额核对冻结覆盖集合与离线 `docx4j` 运行时决策。

## 运维手册、业务操作与备份演练

- **业务操作合集**：[`business-operations-guide.md`](runbooks/business-operations-guide.md)（整合员工注册与账号、综合采购申请、基础资料维护、项目花名册维护四份日常操作单）。
- **短信通知运维**：[`approval-progress-sms.md`](runbooks/approval-progress-sms.md)。
- **备份身份与恢复演练**：[`production-db-backup-identity.md`](runbooks/production-db-backup-identity.md)、[`real-copy-migration-restore-cutover-rehearsal.md`](runbooks/real-copy-migration-restore-cutover-rehearsal.md)。

## 目录职责

| 路径 | 分类 | 是否持续维护 | 用途 |
| --- | --- | --- | --- |
| `docs/specs/` | 现行活文档与基线 | 是 | 6 份现行活文档、合同 Word 版式标准与受 `inspect-pol21` 锚定的 `2026-08-12` 总纲 |
| `docs/adr/` | 架构决策 | 追加为主 | 关键且难逆转的架构/资金/文书决策记录（`0001`–`0005`） |
| `docs/runbooks/` | 运维与操作控制面 | 是 | 巡检发布、备份恢复、本地门禁、Docker 清理、受控工具与业务操作指南 |
| `docs/agents/` | 工程开发规程 | 是 | 开发规程（T1/T2/T3）、领域文档规则、GitHub Issue 与分诊标签规则 |
| `docs/product/` | 生成证据与台账 | 是 | 路由、Web API wrapper、页面动作与能力矩阵治理清单 |
| `docs/progress/` | 现役发版回执 | 按需替换 | 仅保留当前线上最新主回执（如 `2026-12-11-prod-2782f54b3-brand-logo-svg-receipt.md`） |
| `docs/archive/` | 统一分层归档区 | 只读历史 | 按月压缩 `progress/` 汇总（`2026-08`/`11`/`12`）、演练夹具 `evidence/2026-11-24-issue-424/`，以及历史日期 `specs/`、`design/`、`data-migrations/`、`test-evidence/` |

## 新文档与归档规则

- 普通单测通过不单独新建进度文档，直接更新对应 Issue/PR 与 `PROGRESS.md` 摘要。
- 只有生产发布、T1 变更验收入库、恢复演练、安全审计或跨会话重大交接，才更新 `docs/progress/`；旧回执定期按月并入 [`docs/archive/progress/`](archive/progress/)，避免碎片文件长期膨胀。
- `PROGRESS.md` 始终只保留最新 1 条生产状态，整份不超过 30 行。
- 修改 `AGENTS.md` 或 `docs/agents/` 时单独提交；不新增第二份重复的根级指令副本（`CLAUDE.md` 仅作指向 `AGENTS.md` 的跳转入口）。

## 历史过程文档归档（Git Tag 留痕）

已闭环的历史过程稿与原始碎片已通过受保护 Git 标签完整留档，可随时只读还原：

- `archive/pre-phase2-cleanup-20261208`（`#554`）：2026-07 根目录报告、07-10 至 07-30 进度日志及早期 `docs/superpowers/`。
- `archive/pre-docs-governance-20261209`：上线前过程日志、`docs/plans/`、`prd.md`、旧 `obsidian-current/` 镜像等。
- `archive/pre-docs-consolidation-20261213`：本次目录瘦身与活文档收敛前的完整 `docs/`（含全部原始逐日发版回执与旧日期独立规格原文）。
- 只读查看示例：`git show archive/pre-docs-consolidation-20261213:<原相对路径>`。
