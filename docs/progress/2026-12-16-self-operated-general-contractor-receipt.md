# 2026-12-16 我方公司自营总包项目模式（PR 1–3）阶段交付与验收回执

- **日期**：2026-12-16
- **交付状态**：**代码已合入 `main` 全绿，待所有者确认正式发布生产**（当前未对生产服务器、生产数据库及 COS 执行任何写入/发布操作，`PROGRESS.md` 线上生产基线维持 `06aaae56b` 不变）
- **数据库迁移基线**：`405` → **`406`**（PR 1 新增 `20261216200000_self_operated_general_contractor`，SHA256 `65709f7ef97aed49b9499fa1ca93b4c2be10e89cb2f730f19400cdf729970873`；PR 2 / PR 3 均为 `0` 新增迁移）
- **活规格同步**：已更新 [`docs/specs/operating-ledger-and-funds.md`](../specs/operating-ledger-and-funds.md) 与 [`docs/specs/contracts-and-settlements.md`](../specs/contracts-and-settlements.md)；严格保留受门禁解析的 `docs/specs/2026-08-12-project-operating-ledger-construction-enterprise-takeover-unified-entry.md` 第 28 节零改动。

---

## 1. 三阶段 PR 交付清单

| 阶段 | PR / 分支 | 合并提交 / 档位 | 核心交付内容 |
| --- | --- | --- | --- |
| **PR 1** | `#842`（已合入 `main`） | `fe3ef134f`（`T1`） | 迁移 `#406` 引入三态 `Project.contractingMode`（`unconfigured` / `external_construction_enterprise` / `self_operated`）与 `generalContractor*`、`ProjectAffiliateAssignment.assignmentKind`（`external_affiliate` / `self_operated_anchor`）及 DB 双模式防火墙（8 张封印表触发器零漂移）；新增 `POST /projects/:projectId/self-operated-general-contractor` 一步绑定我方总包公司并自动启用经营账；项目设置页双模式配置与只读锁定；补齐跨模块防火墙与 4 处硬编码主体修复。 |
| **PR 2** | `#843`（已合入 `main`） | `fd3999517`（`T1`） | 复用迁移 `#406` 打通自营总包业主直付收款（`owner_payment_to_company`）与我方总包对公户资金三态联动（`post_opening_add` 一步确认加余额/建「业主工程款 · `<业主名称>`」来源批次/进自有资金池与经营总账，绝不写 `construction_enterprise_funds_*`；核对日前 `included_in_opening` 仅财务主管可录且不动余额；支持 `OPS-09` 链式更正、红冲与跨 `correction` 硬拦截）；业主主合同双模式读写作答（`contractorPartyKind = "self_operated_company"`）；资金明细账与 `.xlsx` 导出接入 `owner_direct_receipt` / `owner_direct_correction` / `owner_direct_reversal`；结项读模型透出 `companyProjectFundsByCompanyCents` 修复流式聚合持资归零。 |
| **PR 3** | `feat/self-operated-general-contractor-pr3`（本 PR） | `T2` | 全站前端精简适配与跨工作台自营总包体验收口：项目经营总览隐藏施工企业挂靠层与施工留存卡片（收敛为「项目合并整体经营 + 我方公司主体分账」双层）、业主直收资金联动面板与「业主结算与收款」一步登记适配、业主主合同双模式展示；合同工作台/新建/已签补录/历史接管/全口径合同与结算台账对自营项目自动收口为表内+业主主合同并隐藏表外/对上入口；资金明细账支持 `owner_direct_{receipt,correction,reversal}` 标签筛选与期初折叠；清分/必要支出预留/资金争议/现金回流/统一资金办理工作台解除自营阻断并过滤外部挂靠项；修复 `ContractListPage.vue` `serverFilters` 立即监听器 TDZ 初始化崩溃；同步全站发布清单与活规格文档。 |

---

## 2. 完整验证证据

### 2.1 PR 1 / PR 2 后端与真实隔离 PostgreSQL 16 证据（已随 `#842` / `#843` 合入 `main` 全绿）

- **运行环境**：一次性本地 `postgres:16` 容器（`--pull=never`，严禁影响存量容器，验完彻底清理 `0` 残留），在严格非超管运行时角色 `jiangkong_runtime`（`rolsuper = false`）下全量应用 `406` 份迁移：
  - PR 1（`#842`）：`self-operated-general-contractor-migration-405.pg.spec.ts`（10/10，含 8 张封印表触发器 SHA-256 零漂移）、`self-operated-general-contractor-pr1-e2e.pg.spec.ts`（2/2）、`project-operating-profile-db.spec.ts`（32/32，含 POL-284 并发锁序）、`issue780-upward-remittance.http.pg.spec.ts`（1/1）、`operating-projection-watermark-migration-386.spec.ts`（7/7）全通过。
  - PR 2（`#843`）：`self-operated-general-contractor-pr2-e2e.http.pg.spec.ts`（2/2，端到端覆盖绑定 → 业主主合同 → 业主直收预付款/Excel/自有资金池/无施工企业分录 → 正负业主结算核抵 → `OPS-09` 更正/红冲/跨 `correction` 拦截/核对日前折叠 → 多公司结项暂分与终分持资归集 → 外部入口硬拦截）、PR 1 E2E（2/2）与老外部模式 E2E（1/1）零回归。

### 2.2 PR 3 本地全量前端与跨仓库门禁验收

| 检查项 | 结果 | 详情 |
| --- | --- | --- |
| `pnpm verify:verification-tier:local` | PASS | 自动计算 `T2` |
| `pnpm --filter @jiangkong/web-admin test` | PASS | 全量 Vitest `408 / 408` 文件、`2806 / 2806` 用例通过（含 PR 3 新增 8 份自营总包与跨工作台单测/组件测试） |
| `pnpm --filter @jiangkong/web-admin typecheck` | PASS | `vue-tsc --noEmit` 0 错误 |
| `pnpm --filter @jiangkong/web-admin lint` | PASS | `eslint src --ext .ts,.vue` 0 错误 |
| `pnpm --filter @jiangkong/web-admin check:ui` | PASS | 全站 312 个样式/模板文件，0 零容忍违规，0 棘轮超限 |
| `pnpm --filter @jiangkong/web-admin build` | PASS | Vite 生产构建 0 错误 |
| `CI=true pnpm --filter @jiangkong/web-admin test:e2e:p0` | PASS | Playwright P0 浏览器冒烟 `17 passed / 2 skipped / 0 failed`（同步捕获并修复 `ContractListPage.vue` `serverFilters` TDZ 崩溃） |
| `pnpm inspect:release-manifests` | PASS | 991 路由、893 封装 / 978 绑定、564 页面动作（0 阻塞）、991 路由分类（0 未分类）、用户可填写入口清单 ready（业务动作 548 / 技术动作 13 / 阻塞 0）、合同工作台矩阵 `matched`、POL-21 `15/15`、POL-23 `ready`、合同写权限清单（67 路由 / 19 动作）、能力矩阵 `991 routes / 0 blockers` |
| `pnpm check:business-language` | PASS | 中文业务语言登记表与已知制品泄漏检查通过 |
| `pnpm check:architecture-boundaries` | PASS | 1820 个生产源码文件，0 新增违规 |
| `pnpm check:migration-baseline` | PASS | `expectedDirectoryCount: 406`，`drift: []` |
| `pnpm test:ci-orchestration` | PASS | `293 / 293` 通过 |

---

## 3. 生产发布待办（需所有者明确确认）

- 当前仅完成代码开发、全量门禁验证与合入 `main`；**尚未执行任何生产数据库迁移（`402 → 406`）或生产服务器发布**。
- 待所有者明确确认发布窗口后，再按单人极简运维手册打包脱机不可变发布包并更新 `PROGRESS.md` 与生产实机上线回执。
