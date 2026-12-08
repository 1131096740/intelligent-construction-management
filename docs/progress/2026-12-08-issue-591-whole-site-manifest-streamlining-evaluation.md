# Issue #591 全站清单与门禁体系瘦身评估报告（只读评估，第 9 批第 2 步）

- **关联单据**：#591（父单 #510）
- **评估基线**：`main`（`92b83a41c`，含第 1 步 `#589` 合入后的最新基线，全站 **838 条后端业务路由 / 424 个前端页面动作 / 0 阻塞**）
- **验证分档**：`T3`（纯只读评估与文档归档）
- **核心前提声明**：本次为**纯粹的只读盘点与方案评估**，**未修改、未删除任何清单 JSON、门禁脚本、业务代码或测试文件，也绝对未触碰生产服务器（`jgzg-prod`）、生产数据库与腾讯云 COS**。后续是否按方案推进、以及何时启动第 3 步和第 4 步，全部等待业务所有者拍板后再执行。

---

## 1. 评估背景与结论摘要（给业务所有者的一页纸大白话导读）

### 为什么要先做这次只读体检？

接下来第 9 批还剩两项大工程要拆分瘦身：
- **第 3 步**：把前端一份 **7,442 行、包含 230 个接口函数** 的超级文件 `core-flow-read.api.ts` 按业务域拆干净；
- **第 4 步**：把 **8 个 1,900～4,500 多行** 的超级审批详情页（最大的是合同详情页 `ContractDetailPage.vue`，4,536 行）拆成清晰的子组件和逻辑模块。

如果不先摸清仓库里这套“全站清单与发布门禁体系”的脾气就直接动手拆文件，马上会撞上两堵墙：
1. **一改业务就牵动巨型快照**：每次哪怕只挪动几个按钮或拆一个函数，都要重新生成并提交几份加起来几兆、十几万行的 JSON/Markdown 快照，不仅 Git 变更记录很难看，还会直接触发 CI 跑最重的一整套全量测试；
2. **门禁把源码写法“死绑”住了**：部分检查脚本并不是在检查“权限安不安全”，而是在逐行对比代码里的变量名、函数顺序、甚至中文提示语；只要拆文件换个写法或提个公共函数，安全本身没问题，门禁却会直接亮红灯拦截。

### 一句话推荐结论

**建议采用“方案 B（分 B1 / B2 / B3 三小步稳健瘦身）”**：
- **死守真正防资金/越权风险的硬核防线**（后端路由与权限守卫 1:1 对齐、按钮必须受服务端权限兜底、已下线接口 410 防复活、合同变更权限边界、跨领域验收基线）；
- **把“100% 自动算出来的巨型冗余快照”“同一遍扫描重复跑 7 次”“把源码字面逐句死绑的脆性校验”去掉或松绑**，改为用更可靠的真实单元测试和语义级权限校验来保护；
- 在不动生产、不留安全盲区的前提下，把全站清单文件体积压缩 **80%～93%**（从 `6.61 MB` 降到约 `0.45～1.3 MB`），把单次发布前核验重复启动后台和解析代码的次数从 **7 次/6 次降到 1 次**，彻底扫清第 3 步和第 4 步的结构性障碍。

---

## 2. 全站清单与门禁现状盘点（附精确量化数据）

经过对仓库代码与配置文件的逐项盘点，当前与“清单和门禁”相关的文件体量如下：

### 2.1 `docs/product/manifests/*.json`（共 12 份，178,190 行 / 6.39 MB）

这 12 份 JSON 实际上分成了性质完全不同的两类：
- **7 份自动生成的巨型快照（合计 164,952 行 / 5.99 MB，占目录总字节数的 91.5%）**：完全可以由代码和另外 5 份小台账确定性算出来；
- **5 份人工维护的小型台账与规格书（合计 13,238 行 / 410.2 KB，仅占 8.5%）**：记录了无法仅靠扫描代码推导的人工分类、已退役接口清单和验收标准，是真正有价值的“源文件”。

| 清单文件 | 行数 | 体积 | 记录内容 | 维护方式 | 对应检查脚本 |
| --- | ---: | ---: | --- | --- | --- |
| `whole-site-capability-matrix.json` | 49,607 | 1,952.2 KB | 838 条后端路由全站能力总表 | **自动生成快照**（`--write`） | `inspect-whole-site-capability-matrix.mjs` |
| `route-usage.json` | 34,418 | 1,331.3 KB | 838 条路由的使用去向明细 | **自动生成快照**（`--write`） | `inspect-whole-site-route-usage-manifest.mjs` |
| `web-page-actions.json` | 32,620 | 1,174.0 KB | 424 个页面动作的解析结果 | **自动生成快照**（`--write`） | `inspect-whole-site-page-action-manifest.mjs` |
| `web-api-wrappers.json` | 24,064 | 782.4 KB | 755 个前端导出包装函数、113 个退役、5 处认证例外、19 组重复 | **自动生成快照**（`--write`） | `inspect-whole-site-web-api-manifest.mjs` |
| `nest-business-routes.json` | 16,365 | 644.2 KB | 838 条后端 NestJS 业务路由 | **自动生成快照**（`--write`） | `inspect-whole-site-capabilities.mjs` |
| `user-fill-entry-inventory.json` | 7,044 | 221.4 KB | 415 个业务动作、6 个技术动作、13 个只读旧入口 | **自动生成快照**（`--write`） | `inspect-user-fill-entry-inventory.mjs` |
| `contract-mutation-authority.json` | 834 | 29.4 KB | 67 条合同变更路由与动作投影 | **自动生成快照**（`--write`） | `inspect-contract-mutation-authority-manifest.mjs` |
| `web-page-actions.registry.json` | 10,702 | 310.9 KB | 分布在 96 个前端文件里的 424 个动作登记表 | **人工维护台账** | `inspect-whole-site-page-action-manifest.mjs` |
| `route-usage.registry.json` | 1,950 | 71.9 KB | 210 条路由分类覆盖、107 条消费方覆盖及 SHA 校验 | **人工维护台账** | `inspect-whole-site-route-usage-manifest.mjs` |
| `pol21-cross-domain-acceptance.json` | 314 | 16.4 KB | 15 条跨领域主线与 17 条证据目录 | **人工维护验收规范** | `inspect-pol21-cross-domain-acceptance.mjs` |
| `retired-web-api-wrappers.json` | 253 | 10.6 KB | 19 组（共 113 个）已退役前端 API 包装函数 | **人工维护台账** | `whole-site-web-api-manifest.mjs` + Vitest |
| `pol23-release-candidate.json` | 19 | 0.4 KB | 2 项前置条件、5 项发布检查、4 项禁止动作 | **人工维护发布规范** | `inspect-pol23-release-candidate.mjs` |

> **历史变更频次佐证**：在主干最近 80 次合入（`git log --first-parent -n 80`）中，`docs/product/whole-site-capability-matrix.md` 被连带改动了 **31 次**，`docs/product/manifests/web-page-actions.json` 被连带改动了 **29 次**（在最近 80 个普通提交中亦达 **8 次**）——只要改到路由或页面动作，就会把几份巨型派生快照一起拖进变更列表。

### 2.2 `docs/product/*.md` 与 `.json`（共 4 份，1,395 行 / 227.7 KB）

| 文件 | 行数 | 体积 | 说明 |
| --- | ---: | ---: | --- |
| `docs/product/whole-site-capability-matrix.md` | 901 | 171.0 KB | **自动生成快照**：838 行 Markdown 表格，内容完全重复 `whole-site-capability-matrix.json` |
| `docs/product/contract-workbench-capability-matrix.md` | 326 | 44.7 KB | **自动生成快照**：合同工作台能力矩阵（`inspect-contract-workbench-capabilities.mjs --write`） |
| `docs/product/business-language-surface-registry.json` | 121 | 3.7 KB | **人工维护台账**：7 处业务语言界面与例外，由 `scripts/check-business-language.mjs` 校验 |
| `docs/product/editable-detail-grid-gap-inventory.md` | 43 | 8.3 KB | 历史参考文档 |

### 2.3 清单脚本库、检查入口与测试文件体量

- **17 份核心库文件（`scripts/lib/`，合计 38,600 行 / 1.33 MB）**：
  - 仅 `scripts/lib/whole-site-page-action-manifest.mjs` 一份文件就高达 **24,179 行（917 KB，495 个顶层声明）**；
  - 其余包括 `whole-site-web-api-manifest.mjs`（5,369 行）、`whole-site-capability-matrix.mjs`（2,930 行）、`whole-site-route-usage-manifest.mjs`（1,025 行）、`whole-site-route-manifest.mjs`（788 行）、8 份领域动作证明模块 `*-page-action-proof.mjs`（174～654 行不等，共 3,315 行）以及 `pol21`/`pol23`/`user-fill-entry`/`contract-mutation-authority` 等 4 份辅助库（1,010 行）。
- **11 份非测试检查命令行脚本（`scripts/inspect-*.mjs`，合计 2,538 行 / 80.7 KB）**：其中 `inspect-contract-workbench-capabilities.mjs` 独自占 **1,339 行**。
- **22 份清单专项测试（`scripts/*.test.mjs`，合计 22,039 行 / 769.9 KB）**：最大的一份 `inspect-whole-site-page-action-manifest.test.mjs` 达到 **11,542 行（419.7 KB）**，其次是 `inspect-whole-site-web-api-manifest.test.mjs`（3,461 行）、`inspect-whole-site-capability-matrix.test.mjs`（1,837 行）、`inspect-whole-site-route-usage-manifest.test.mjs`（1,436 行）和 `inspect-contract-workbench-capabilities.test.mjs`（1,056 行），另有 17 份 33～645 行的小型测试文件。

### 2.4 `services/api/prisma/*.json`（共 14 份，36,200 行 / 1.99 MB）——明确不纳入本次瘦身

这 14 份文件虽然也是 JSON，但**不属于前端/API 全站能力清单体系**，而是数据库迁移基线、PostgreSQL 16 动态门禁与历史 Task 12 / Task 16 权限证明基线：
- 最核心的是 **`database-dynamic-gate-manifest.json`**（1,232 行 / 38.7 KB），记录当前 **370 份迁移基线、49 个分组 / 644 条 PG16 测试**，被 `.github/workflows/ci-full-matrix.yml`、`pol21` 和 `pol23` 直接读取；
- 其余 13 份为 `task16-registered-access.json`（19,288 行）、`task16-baseline-access.json`（9,042 行）、`local-staged-tail-qualification.json`（1,523 行）、`production-migration-source.json`（1,432 行）等历史迁移与表级 ACL 锁定证据。
- **处理建议**：**保持原样，不混入本次前端/API 清单瘦身**，避免动摇数据库迁移与 PG16 安全基线。

### 2.5 门禁接线实况与重复执行浪费

排查 `.github/workflows/ci.yml`、`ci-full-matrix.yml`、`deploy-production.yml`、`scripts/ops/run-local-release-gate.sh`、`scripts/ops/run-fast-local-check.mjs` 和 `scripts/inspect-release-manifests.mjs` 后，发现两处明显的工程摩擦：

1. **单次 `pnpm inspect:release-manifests` 存在严重“套娃重复执行”**：
   `scripts/inspect-release-manifests.mjs` 按顺序串行调用 10 个子脚本（如不传 `--skip-build` 还会先执行 `api build`），由于每个带 `--require-ready` 的脚本都会独立从头校验所有上游输入且不共享内存结果，**跑一次 `inspect:release-manifests` 会重复执行**：
   - 启动完整的 NestJS `AppModule`（`SKIP_DATABASE_CONNECT=true`）：**7 次**（第 1、2、3、4、5、9、10 步各启 1 次）；
   - 全量解析前端 `apps/web-admin/src` 全部 API 包装函数（`inspectWholeSiteWebApiManifest`）：**6 次**（第 1、3、4、5 步各 1 次，第 10 步 `whole-site-capability-matrix` 内部直接与间接再跑 **2 次**）；
   - 全量解析所有 `.vue`/`.ts` 页面的动作语法树（`inspectWholeSitePageActionManifest`）：**2 次**（第 4、10 步）；
   - 计算全站路由使用分类（`inspectWholeSiteRouteUsageManifest`）：**2 次**（第 5、10 步）。
2. **CI 与本地快检的放大器效应**：
   - `.github/workflows/ci.yml` 仅在推送到 `main`、`workflow_dispatch` 或 PR 涉及 `prisma` 改动时才运行 `pnpm inspect:release-manifests --skip-build`（普通前端/API/文档 PR 会跳过该步骤）；同时其路径正则把 `scripts/` 与 `docs/product/manifests/` 划为最高敏感路径（`ci=true`），因此哪怕只改动一行清单或检查脚本，就会触发 **API 4 分片 + 前端全量测试 + `shared-domain` + Playwright 浏览器安装** 的全量作业；
   - `.github/workflows/ci-full-matrix.yml` 在 `build-and-smoke` 已编译完 API 后，运行 `pnpm inspect:release-manifests`（未带 `--skip-build`）时还会再编一遍 API；
   - `scripts/ops/run-fast-local-check.mjs`（`pnpm check:fast`）只要检测到工作区碰了 `scripts/*` 或 `docs/product/*(manifest|capabilit|matrix)*`，就会直接拒绝快检（exit code 2），强制改跑耗时的全套 `pnpm release:local`；
   - `scripts/ops/run-local-release-gate.sh`（第 13/17 步）与 `deploy-production.yml` 依赖 `inspect:release-manifests --skip-build` 的结果签发发布回执。

---

## 3. 护城河与痛点拆解：哪些必须死守，哪些只是过度僵化的“硬捆绑”

### 3.1 必须死守的 5 条核心安全防线（绝对不能删）

1. **后端运行期路由与权限守卫 1:1 对齐**（`whole-site-route-manifest.mjs`）：启动 `AppModule` 核对 Nest 元数据与 Express 实际路由栈完全一致，校验每条接口的 `@Public()`、`@RequirePositions(...)`、`@RequireProjectRole(...)`，严防新增接口“裸奔”或权限标签冲突。
2. **前端接口可达性与违规请求拦截**（`whole-site-web-api-manifest.mjs`）：拦截调了后端不存在的接口（`frontendWithoutBackend` / `authWithoutBackend`）、同一个写入接口存在多个未声明别名的重复包装（`duplicateWriteWrappers`）、绕开统一 `apiFetch` 直接手写 `fetch`/`axios` 的野路子。
3. **按钮必须受服务端权限兜底（核心能力支配规则）**（`whole-site-page-action-manifest.mjs` 通用分析器）：禁止任何写入按钮仅凭前端角色/状态隐藏就放行（拦截 `client_role_or_status`、`none`），强制检查前端能力查询接口与最终提交接口之间的权限兼容性（`capabilityServerProvenance`、`dominatesTrigger`、`capabilitySourceAuthorizationIsCompatible`）。
4. **已退役 410 接口防复活闭环**（`whole-site-route-usage-manifest.mjs` + `user-fill-entry-inventory.mjs`）：确保全站 838 条路由无一漏网分类，所有标记为退场候选（`exit_candidate`）的旧写入接口必须被 `retired-write-entry.guard.ts` 统一挡成 `410 Gone`，且在确认删除前生产前端零调用。
5. **合同变更权限边界与跨领域发布闭环**（`contract-mutation-authority-manifest.mjs`、`pol21`、`pol23`）：确保 67 条合同变更接口与后台权限配置一致，15 条跨领域主线具备可执行 PG16 动态门禁，且本地发布门禁接线完整。

### 3.2 可以精简或松绑的 3 类过度僵化“硬捆绑”

1. **4 份文件重复拷贝同一批 838 条路由的派生大表**：
   同一套 838 条路由和 424 个动作被反复展开存进 `nest-business-routes.json`（644 KB）、`route-usage.json`（1.33 MB）、`web-page-actions.json`（1.17 MB）、`user-fill-entry-inventory.json`（221 KB）、`whole-site-capability-matrix.json`（1.95 MB）和 `whole-site-capability-matrix.md`（171 KB）里，单是 838 条路由对象就被重复序列化了 **4 份**（合计约 **4.0 MB**）；外加 `inspect-contract-workbench-capabilities.mjs`（1,339 行）又在单独扫一遍控制器正则与 `API_FILES`，与全站路由/包装扫描高度重叠。
2. **约 3,500～4,500 行“逐字逐句死绑源码 AST”的脆性校验**：
   本仓库已有 **`scripts/lib/temporary-contract-advance-page-action-proof.mjs`（311 行）** 证明：即使只用轻量的标准化源码片段校验（`guardPin`、`read.pin`、`serverPins`）加基本结构检查，而**不采用整段 ESTree AST 节点全等模板（`approvalAstShape`）**，也完全可以完成前端动作的合规性证明；而实际上只要改用通用能力支配分析器加行为单测，连字面源码引脚也可以一并摆脱。但 `whole-site-page-action-manifest.mjs` 与另外 7 份 `*-page-action-proof.mjs` 却把大量内部实现细节“焊死”在复杂模板里：
   - **后端短信通知字面 AST 死绑（约 1,242 行，第 17394–18636 行）**：12 个校验函数（含 `approvalSmsAuthorityIsProven` 等）直接解析 15 个以上 NestJS 控制器和服务文件，把 SQL 片段、中文报错文案（如 `"当前待办或短信记录已变化，请刷新"`）、方法内第几条语句下标（`retry[2]`、`message[4]`）和局部变量名写死在断言里；例如第 1 步合并 `ExpenseClaimFundingNotificationService` 到基类时，就必须小心翼翼避开 4 个方法的一丁点写法改动。
   - **合同详情页与分档页语句顺序/文案死绑（约 2,240+ 行）**：`ContractDetailPage.vue`、`core-flow-read.api.ts` 以及印章、归档、签署页、实地采购、历史费用、成本归属、公款现金移交等 7 份证明模块，通过 `approvalAstShape` / `containsOrderedSourceFragments` / `statements = { ... }` 写死了内部 helper 名称（如 `run`、`reload`）、toast 文案、`localStorage` 写法和固定文件路径。
3. **跨文件/中转导出追踪能力缺失**：
   - 当前清单一方面要求每个前端动作只能绑定单个 `sourceFile`（424 个动作中有 **321 个（75.7%）** 只能用合成标记 `module@call` 登记为后台动作），另一方面又不支持把逻辑拆到独立组合式函数（`use-*.ts`）或子组件后跨文件追踪能力支配，也不支持 `core-flow-read.api.ts` 做 `export { ... } from` 转发。

---

## 4. 与后续第 3 步、第 4 步的联动影响分析

### 4.1 第 3 步：拆分 `apps/web-admin/src/api/core-flow-read.api.ts`

- **当前体量与牵连半径**：
  - 单文件 **7,442 行（230.3 KB / 235,808 字节）**，包含 **270 个导出类型/接口** 与 **230 个导出函数**，横跨合同、结算、付款、项目经营、挂靠、报销、归档、下载凭证、接管、委托、完工确认、签章与审计日志；
  - 前端内部有 **约 80 个业务文件** 直接从它 import；
  - `scripts/` 下有 **13 个脚本和测试文件** 直接引用了 `core-flow-read.api.ts`（含 `whole-site-page-action-manifest.mjs` 的 4 处路径硬编码、`contract-seal`/`contract-generated-archive`/`contract-signed-pages` 3 份证明脚本、`inspect-contract-workbench-capabilities.mjs` 的 `API_FILES` 列表及对应测试）；
  - `docs/product/manifests/retired-web-api-wrappers.json` 在该文件路径下登记了 **7 组、合计 57 个已退役/测试专用包装函数**（第 51–97 行为前 3 组 18 个，第 108–252 行另有 4 组 39 个），数百条清单条目也记录着它的路径；
  - 前端有 **8 份 `*.structure.test.ts`** 直接用 `readFileSync` 读取 `core-flow-read.api.ts` 做源码字符串断言。
- **关键技术陷阱——“中转站转发（barrel re-export）失效陷阱”**：
  很多人拆分大 API 文件时的第一反应是：把函数拆到 `contract.api.ts`、`settlement.api.ts` 等新文件，然后在原 `core-flow-read.api.ts` 保留 `export { ... } from "./contract.api"` 做兼容过渡，这样不用一口气改 80 个业务页面。
  **但按当前清单脚本的实现，这样做会立刻失败！** 原因是 `scripts/lib/whole-site-web-api-manifest.mjs` 的 `inspectApiModule` 只索引当前文件内直接声明的 `FunctionDeclaration` 和函数变量，**完全忽略 `export { ... } from` 转发语句**；同时 `consumerImports` 把调用关系算在被 import 的文件头上并在 5200 行跳过非本地导出。结果就是：函数一旦搬走并留转发层，新文件里的函数会被判成“0 个调用方（`orphanWrappers`）”，前端页面也会被判成“调用了未登记写接口”，双双报错拦截。
  因此，第 3 步只有两条路可走：要么**先让 `whole-site-web-api-manifest.mjs` 支持解析 `export { ... } from` 转发**（推荐，可安全小步拆），要么每次搬迁函数时同步改完所有业务页面、人工台账、13 处脚本和 8 份结构测试。

### 4.2 第 4 步：拆分 8 份大型审批详情页（1,902～4,536 行）

下表列出第 4 步涉及的 8 份大型审批详情页（另注：`projects/ProjectOperatingOverviewPage.vue` 达 4,562 行 / 17 个动作，是全站最大页面，但属于经营总览页而非本次审批详情页范围）：

| 审批详情页（`apps/web-admin/src/pages/...`） | 行数 | 体积 | 已登记动作 | 硬编码 AST / 脚本耦合 | 直接读源码的 `*.structure.test.ts` / 单测 |
| --- | ---: | ---: | ---: | --- | --- |
| `contracts/ContractDetailPage.vue` | 4,536 | 166.8 KB | 18 | 约 **778 行**字面 AST 死绑（`contractApprovalPageCausalProof`、`signingMaterialChangeCausalProof`）+ `finalContractWriteCausalProof` + 印章父组件校验 | 9 份（含 `contract-approval-review-action.structure.test.ts`、`contract-lifecycle-capability-gates.structure.test.ts`、`ui-5-core-flows.structure.test.ts` 等） |
| `payments/PaymentDetailPage.vue` | 3,173 | 113.6 KB | 15 | `DUTY_SMS_DOMAINS` 硬编码（`paymentDetail.id`）+ 15 个动作绑定 `sourceFile` | 3 份（`payment-capability-gates.structure.test.ts`、`payment-workbench.structure.test.ts`、`approval-rejection-ux.test.ts`） |
| `expense-claims/ExpenseClaimDetailPage.vue` | 3,131 | 142.0 KB | 15 | `DUTY_SMS_DOMAINS` 硬编码（`detail.id`）+ 15 个动作绑定 `sourceFile` | 6 份（`expense-claim-stage-d-capability-gates.structure.test.ts` 等） |
| `spot-procurement/SpotProcurementPaymentDetailPage.vue` | 2,954 | 124.1 KB | 15 | `DUTY_SMS_DOMAINS` 硬编码（`payment.id`）+ 15 个动作绑定 `sourceFile` | 4 份（`spot-procurement-stage-d-capability-gates.structure.test.ts` 等） |
| `spot-procurement/SpotProcurementDetailPage.vue` | 2,547 | 95.8 KB | 15 | 15 个动作绑定 `sourceFile` | 4 份（`spot-procurement-stage-d-capability-gates.structure.test.ts` 等） |
| `projects/ProjectExpenseApprovalDetailPage.vue` | 2,205 | 72.3 KB | 6 | 6 个动作绑定 `sourceFile` | 2 份（`project-stage-d-capability-gates.structure.test.ts`、`approval-rejection-ux.test.ts`） |
| `temporary-contract-advances/TemporaryContractAdvanceDetailPage.vue` | 1,955 | 67.5 KB | 13 | 硬编码于 `temporary-contract-advance-page-action-proof.mjs` + 13 个动作绑定 `sourceFile` | 1 份（`temporary-contract-advance.structure.test.ts`） |
| `settlements/SettlementDetailPage.vue` | 1,902 | 61.1 KB | 7 | `DUTY_SMS_DOMAINS` 硬编码（`settlementDetail.settlementId`）+ 7 个动作绑定 `sourceFile` | 5 份（`settlement-capability-gates.structure.test.ts`、`settlement-approval-withdrawal-action.structure.test.ts` 等） |

拆这 8 个页面时，必须提前扫清 4 个障碍：
1. **跨文件/组合式函数（`use-*.ts`）权限支配未打通**：目前权限能力读取和按钮保护必须在同一个 `action.sourceFile` 里完成；如果把操作函数抽到 `useContractApprovalActions.ts` 或子组件 `*Section.vue`，而能力读取还在主页面，就会直接报 `WRITE_WITHOUT_SERVER_CAPABILITY` 或 `ACTION_HANDLER_UNRESOLVED`。
2. **`ContractDetailPage.vue` 被约 778+ 行字面 AST 锁死**：只要改个内部辅助函数名、抽一个 `useContractReview()`、或者把 `<SensitiveActionDialog>` 挪进子组件，都会立刻触发 `contractApprovalPageCausalProof` / `signingMaterialChangeCausalProof` / `finalContractWriteCausalProof` 报错。
3. **4 份页面被 `<MultiDutySmsStatusPanel>` 父组件硬编码校验锁死**：`PaymentDetailPage.vue`、`ExpenseClaimDetailPage.vue`、`SettlementDetailPage.vue`、`SpotProcurementPaymentDetailPage.vue` 必须由该页面自身直接引入并渲染 `<MultiDutySmsStatusPanel>`，且 `:business-id` 表达式字面不可改。
4. **配套 `*.structure.test.ts` 的源码字符串断言**：几十份结构测试直接用 `readFileSync` 读取 `*DetailPage.vue` 检查特定函数名是否存在；拆分页面时必须同步更新这些测试，改为验证抽离后的子组件/组合式函数或运行期 DOM 行为测试。

---

## 5. 精简可行范围与三档备选方案对比

| 评估维度 | 现状基线 | 方案 A（零风险去重与快照瘦身） | **方案 B（推荐：适度松绑 AST + 合并共享校验）** | 方案 C（激进全删静态清单） |
| --- | --- | --- | --- | --- |
| **`docs/product/` 入库清单体积** | **6.61 MB**（179.6k 行） | **约 1.3～3.2 MB**（减少 53%～80%，消减 12.4 万～16.5 万行派生冗余） | **约 0.45～1.3 MB**（减少 **80%～93%**，仅保留 5 份约 410 KB 人工台账 + 轻量索引） | 约 0.03 MB |
| **脚本库与检查脚本代码行数** | **41,138 行** | 约 41,000 行（新增共享执行器与转发解析） | **约 34,000～36,000 行**（净删 **5,000～7,000 行** 脆性字面 AST 与重复逻辑） | 约 2,000 行 |
| **单次全站检查启动 Nest 次数** | **7 次** | **1 次** | **1 次** | 1 次 |
| **单次全站解析前端 API 次数** | **6 次** | **1 次** | **1 次** | 0 次 |
| **是否解锁第 3 步（拆 `core-flow-read.api.ts`）？** | 否（转发即报错） | **是**（补齐 re-export 解析） | **是**（支持平滑拆分与渐进迁移） | 是 |
| **是否解锁第 4 步（拆 8 份大详情页）？** | 否（778+ 行 AST 锁死） | 部分（仍卡死 `ContractDetailPage` 等） | **是**（支持 `use-*.ts` / 子组件拆解） | 是 |
| **是否完整保留能力支配与 410 防线？** | 是 | 是 | **是（核心安全规则一条不丢）** | **否（出现真实安全盲区）** |

### 各方案具体内容、收益与风险

- **方案 A：零风险去重与快照瘦身**
  - **做法**：① 把 `inspect-release-manifests.mjs` 改为内存共享一次 Nest 启动 + 一次前端 API/动作/路由解析；② 停止把 `whole-site-capability-matrix.json/.md`、`route-usage.json`、`user-fill-entry-inventory.json` 等纯派生快照入库 Git，改为 `--check` 时依据 5 份小台账动态内存核验（Markdown 报表仅在按需 `--write` 或 CI 产物里输出）；③ 给 `whole-site-web-api-manifest.mjs` 补上 `export { ... } from` 解析。
  - **局限**：只解决“体积膨胀、跑得慢、第 3 步卡脖子”，**没有松绑 `ContractDetailPage.vue` 等字面 AST 校验**，第 4 步依然难拆；另有 1 份单测读取 `web-api-wrappers.json`、5 份单测读取 `web-page-actions.registry.json`（台账本来就保留，部分快照可先保留或顺手改读内存/台账）。

- **方案 B：适度松绑脆性 AST + 合并共享校验（推荐）**
  - 在包含**方案 A 全部收益**的基础上，再做 4 项精准改造：
    1. **用真实后端单元测试替代 ~1,242 行后端短信字面 AST 校验**：先逐一核实 12 个短信域在 NestJS 控制器守卫与服务事务/归属权单测上的覆盖（第 1 步刚补齐 `ExpenseClaimFundingNotificationService` 的 9/9 单测就是标准样板），确认覆盖完整后再撤除源码逐句 AST 模板；
    2. **用语义级权限校验替代 ~2,240+ 行前端语句字面死绑**：吸收 `temporary-contract-advance-page-action-proof.mjs`（311 行，未采用整段 ESTree `approvalAstShape` 全等模板）摆脱 AST 节点锁死的经验，并更进一步——用通用能力支配分析器（`dominatesTrigger`、`capabilityServerProvenance`、`capabilitySourceAuthorizationIsCompatible`）+ 组合式函数归属 + 行为级 Vitest 单测，彻底替代 `ContractDetailPage` 4 组证明与 8 份 `*-page-action-proof.mjs` 中的源码字面模板与硬编码语句引脚；
    3. **让 `whole-site-page-action-manifest.mjs` 识别 `use-*.ts` 组合式函数与子组件归属**：允许把复杂审批页的操作逻辑和能力守护一并抽进领域 composable/子组件，不再因跨文件而报假警；
    4. **把 `inspect-contract-workbench-capabilities.mjs`（1,339 行）并入统一的全站路由/包装检查链路**，保留其遗留接口检查逻辑（约 150 行），避免维护两套重叠的正则与文件列表。
  - **风险与兜底**：中等风险在于若还没确认行为级单测已覆盖就提前删掉某些流程字面校验，可能出现回归盲区；并且需要同步更新 `inspect-whole-site-page-action-manifest.test.mjs`（11,542 行）等清单单测。**兜底办法**：严格坚持“**先补/验单测，再撤字面模板**”，同时始终把通用能力支配检查（`dominatesTrigger`、`capabilityServerProvenance`、`capabilitySourceAuthorizationIsCompatible`）作为不可绕过的发布硬门禁。

- **方案 C：激进全删静态清单（明确不推荐）**
  - **做法**：删掉全部页面动作、API 包装、路由使用与能力矩阵脚本及 JSON，只留后端路由校验与常规 Jest/Vitest/Playwright。
  - **为何否决**：① 常规单测测不到“全站新增了一个只用前端角色隐藏、没有服务端权限接口兜底的按钮”，也防不住“漏掉 410 退场守卫的新增旧接口”；② 会直接打穿 `pol21`、`pol23`、`run-local-release-gate.sh` 与 `deploy-production.yml` 的发布回执闭环；③ 安全隐患与改造成本远大于收益，得不偿失。

---

## 6. 推荐方案与分阶段实施建议（等待所有者拍板）

如业务所有者批准采用 **方案 B**，建议按 **B1 → B2 → B3** 三个独立小步（每步独立建单、独立跑通 CI 与发布门禁后再合入）稳健推进：

1. **阶段 B1（紧接在第 3 步 `core-flow-read.api.ts` 拆分之前）**：
   - 将 `inspect-release-manifests.mjs` 改造为共享单次 `AppModule` 启动与单次 AST 解析（Nest **7 次→1 次**，Web API **6 次→1 次**）；
   - 将纯自动生成的 `whole-site-capability-matrix.json/.md`、`route-usage.json`、`user-fill-entry-inventory.json` 移出 Git 入库快照，改为 `--check` 时动态实时核验（5 份人工小台账保留入库）；
   - 给 `whole-site-web-api-manifest.mjs` 补齐 `export { ... } from` 转发解析能力，**彻底解锁第 3 步渐进拆分**。
2. **阶段 B2（紧接在第 4 步 8 份审批详情页拆分之前）**：
   - 核实并补齐 12 个短信通知域的后端行为单测，撤除约 1,242 行后端短信字面 AST 校验；
   - 将 `ContractDetailPage` 与 8 份 `*-page-action-proof.mjs` 的字面语句模板与源码引脚升级为通用能力支配校验（`dominatesTrigger`、`capabilityServerProvenance`、`capabilitySourceAuthorizationIsCompatible`）+ 行为级 Vitest 单测；
   - 打通 `whole-site-page-action-manifest.mjs` 对 `use-*.ts` 组合式函数与子组件权限归属的支持，**彻底解锁第 4 步页面拆解**。
3. **阶段 B3（第 4 步完成后的可选收尾）**：
   - 合并 `inspect-contract-workbench-capabilities.mjs`（1,339 行）至统一流水线；
   - 评估将 `web-page-actions.json`（1.17 MB）也转为纯内存动态核验，仅留 `web-page-actions.registry.json` 等精简台账。

---

> **当前停靠点说明**：本报告已完成第 9 批第 2 步的只读评估与文档归档任务。截至目前，仓库中**所有清单 JSON、门禁脚本、业务代码均未作任何修改**；**第 3 步（拆 `core-flow-read.api.ts`）、第 4 步（拆 8 份大详情页）以及方案 B（B1/B2/B3）均未启动**，静待业务所有者审阅并拍板下一步行动指令。
