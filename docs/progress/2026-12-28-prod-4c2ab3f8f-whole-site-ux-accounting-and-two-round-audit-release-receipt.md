# 2026-12-28 生产上线验收回执（`4c2ab3f8f` · 全站双端 UI/UX 升级、经营账与四大财务报表口径拉齐、Wave 4–6 缺陷治理与两轮上线前专家大抽查修复）

- **上线时间**：2026-12-28 03:48:37 – 03:49:40 CST（总耗时 `63s`，含上线前全库本机 + 成都 COS 异机加密备、0 迁移基线核验、5 份最小权限校验、10 份零差异清单校验与外网 HTTPS 金丝雀验收，一次成功；经业务所有者于 2026-12-28 01:21–01:22 CST 明确授权“两轮多专家大抽查 + 全量修复后直接上线”）
- **目标主机**：腾讯云轻量 `jgzg-prod`（`https://jgzg.site`，Ubuntu 24.04 x86_64，3.6GiB RAM / 59GiB SSD）
- **版本演进**：`b998a7bc2eba3568da841ac3177f820b6b261468` → `4c2ab3f8f6155a8d5956a346818aa8e9911974c7`
- **前置门禁**：
  - 最终候选 `main` `4c2ab3f8f` 全量 `CI` Run `#52160753509` **13/13 一次全绿**（含 3 组 PostgreSQL 16 核心门禁与 `jiangkong_runtime` 最小权限 SQL 核验、Quality gates、Build & smoke + Playwright P0 浏览器冒烟、Web/Shared-domain 与 4 路全量 API 单测、Release gates）及 `Secret Scan (Gitleaks)` Run `#52160753424` 双绿通过；
  - 上线前完成**两轮独立多专家大抽查**：① Round 1 四路专家（资金后端/前端状态机/UX 视觉/1440px+390px 真实浏览器 17 张截图肉眼验图）共挖出并经 PR `#977`–`#979` 修复 **3×P0 + 25×P1**；② Round 2 三路独立专家（含在 `jgzg-prod` PostgreSQL 严格 `default_transaction_read_only=on` 下对新 `fund-flow` SQL 干跑 `40/40` 零膨胀验收 + 1440px/390px 13 项修复 13/13 真机验图）复核出并经 PR `#980` 收口 **2×P1 + 4×P2**。
- **数据库迁移基线**：**严格保持 `424` 零变更**（`git diff b998a7bc2..4c2ab3f8f -- services/api/prisma/` 为空，上线时 `424 migrations found / No pending migrations to apply`，5 份运行角色最小权限脚本全绿），因此本次发布属于 **100% 双向可逆（Two-way）零迁移升级**。
- **防泄密水印守恒**：`apps/web-admin/src/app/design-tokens.css`（`--jg-color-watermark: rgba(29, 33, 41, 0.055)`）与 `apps/web-admin/src/styles/print.css`（`body::after` 打印受控斜纹水印）**100% 原样保留未触碰**。
- **发布方式**：在本地隔离 `linux/amd64` `node:22-bookworm-slim`（`Node v22.24.0` / `pnpm 9.15.9` / OpenSSL `3.0.22`）容器内对只读仓库挂载构建不可变脱机发布包 `jiangkong-release-prod-20261228-4c2ab3f8f615.tar.gz`（`115,392,746` 字节，SHA256 `15c7a2daabb9da9fe69139ca81ac47b23f10472c89c302f18e753101126b427a`，`15,812` 份文件全部通过 `SHA256SUMS` 校验，剥离 `1,222` 份 `.d.ts`，含 `377` 份 `.gz` / `377` 份 `.br` 预压缩静态资源）；容器内离线完成 `prisma 5.22.0`、`sharp 0.35.5 linux x64`、`PrismaClient`、`AppModule`、4 份 API 字体与 Web 自托管 `inter-latin-digits-var-B2P2UFkn-r2.woff2` 冒烟；生产机全程 `0` 次 `pnpm install`，全部 10 项阶段/快照/安装清单核验 **`0` 差异**；一次性构建容器 `jk-release-build-4c2ab3f8f`（`docker rm --force --volumes`，卷数 `10 → 10` 零泄漏）、本地暂存目录与远端 `/srv/jiangkong/.deploy-bundles/` 全部清空零残留。

## 1. 涵盖的已合并 PR 清单（`b998a7bc2` 之后 24 次提交，PR `#957`–`#980`）

| PR 范围 | 代表合并 SHA | 核心交付 |
| --- | --- | --- |
| `#957` | `0fc2e1e8e` | 归档 `b998a7bc2` 生产上线验收回执。 |
| `#958`–`#961` | `f56894bb6`、`e11e8f44c`、`b6b44cd3c`、`47ff6a73b` | **Wave 0+1+2 全站视觉底座、双相对方清晰双显与 3 秒看清摘要**：修复侧栏与手机底栏红点裁切、统一全站视觉令牌与 UI 门禁棘轮、后端全量补齐 17+ 业务双相对方与摘要元数据、完成审批中心/付款台账/付款详情/报销新建/项目驾驶舱/方案 A 资金办理工作台 6 间样板间统一换肤。 |
| `#962`–`#963` | `4ce8f4abe`、`e6c2ac080` | **Wave 3A/3B 经营账与跨表财报拉齐**：根治 `JGXM-001` 五项口径偏差（历史合同期初已付归集、可分配利润现金上限守恒、7 类历史接管适配器修平）；拉齐老板 4 张财务报表、资金流水明细账与内部银行总表口径。 |
| `#964`–`#968` | `da145e758`、`e6bf3bbbf`、`d41ca7d8c`、`cda296d34`、`8658dac44` | **桌面 C 档终极校准版 + 手机版全站精进**：冷墨微阴影质感底座与打印彻底零阴影、审批中心右侧悬浮 Peek 工作台、移动端审批否决二级确认防误点、统一移动壳层、2×2 指标宫格、底部筛选抽屉与审批/资金流水/合同/付款/借款 5 大高频台账 3 秒轻卡片。 |
| `#969`–`#972` | `eeaec3f23`、`7297be8a2`、`a93661816`、`6c29562a3` | **Wave 4A–4D 全站高危写链路与状态清零**：修复 16 项 P0 资金/付款/合同/结算/采购/借款/清分写链路死锁与算账漏洞、角色权限边界对齐、12 条损坏深链修复、审批委托撤销审计原因、审计日志服务端稳定排序、17 页同路由防串单 `:key`、通知铃铛防翻页闪回与 6 处跨单脏数据清零。 |
| `#973`–`#976` | `89c6e7524`、`c966d3699`、`dc39961cf`、`13093b84a` | **Wave 5A–5C + Wave 6 全站组件收口与移动触控升级**：18 个详情页统一 `JgDetailHeader`（综合采购需求清单前置至审批上方）、15 个填报表单统一 `JgFormActionBar` + `JgSubmitResult`、资金账户总池汇总与按钮去重、公司互转筛选与 6 页宽表移动卡片、通知/全局搜索/委托/连审 5 要素摘要、自研多点触控看图器 `JgTouchImageViewer`、手机/微信端 PDF 工具栏瘦身与报销明细删除 6 秒撤销条。 |
| `#977`–`#979` | `b08997042`、`8143d5ec8`、`9f1409b84` | **上线前 Round 1 专家大抽查修复**：① 后端 13 项（表 2 部分待核定小计契约修复、表 1 欠票剔除表外实付、经营账含期初暂付款/更正 `simpleMode`/老施工企业转我方事实保留/员工借款去重、资金流水抵扣+更正扣减、资金计划容量 3 边界、借款台账排除 `returned`、回款冲正 409 防重守卫、表外 6 类后续审批甲方与委托撤销 `?reason=` 兼容）；② 表单与看图器（9 个资金/借款表单续录重拉防 409 + 混池回流防卡死、12 表单恢复离开守卫、`JgFormActionBar` 拆分禁用与手机两行防裁切、`JgTouchImageViewer` 触控翻页防吞 + 引用计数滚动锁 + `rgba` 兜底、报销撤销条 `z-index: 20` 实底防穿透）；③ 台账与详情页（公司互转 1440px 单行筛选与诚实提示、委托台账合并双列一屏看全、连审顶条 `ResizeObserver` 动态吸顶偏移、停用未开户账户去误报与长尾页状态兜底）。 |
| `#980` | `4c2ab3f8f` | **上线前 Round 2 独立复核最终收口**：修复 `JgInlineApprovalPanel` 在同时开启退回与驳回且选「退回上一节点」时点驳回误带 `returnTarget` 的高危隐患；为 `fund_advance_receipt`/`bank_fee_registration` 补齐真实收款方并为单边业务引入 `JgPartyPair` `allowSingleSide` 消除误现「待确定」；加固委托撤销 query 数组防 500、`JgFullscreenActionPage` SSR 保护、统筹入账日期禁用与横屏打印侧栏防裁切。 |

## 2. 备份与回滚锚点（实机已核验）

- **上线前全库本机 + 成都 COS 异机加密备份**：`/srv/jiangkong-backups/db/jiangkong-20261228-034920.dump`（`15,580,483` 字节，SHA256 `909a2abd32407a0246b2f1f82f93af9f8a69c1e7a2d346258f22a2df62156604`，同目录含 `.sha256` 与 `.offsite.json` 异机上传回执）
- **上一版运行态快照**：`/srv/jiangkong/.deploy-evidence.aJYeEExf/previous-runtime/{api,web-admin}`（上一版 `b998a7bc2`）
- **回滚边界说明（双向秒级可逆）**：本次上线**零数据库迁移（保持 `424`）**，如遇任何应用层异常，仅需停止 `jiangkong-api`、将 `/srv/jiangkong/.deploy-evidence.aJYeEExf/previous-runtime/{api,web-admin}` 原子切回并重启即可无损秒级回退至 `b998a7bc2`，无需还原数据库。
- **历史发布源留存**：`/srv/jiangkong/releases/` 自动保留最近 3 份（`4c2ab3f8f`、`b998a7bc2`、`7ec1e04e2`），自动清理更旧的 `86a500036`。

## 3. 上线后实机验收证据

- **外网 HTTPS 全量金丝雀**：
  - `GET https://jgzg.site/` → `HTTP/2 200`，新版入口脚本 `/assets/index-Df_j6nV-.js` → `HTTP/2 200`（`immutable`）
  - 自托管 Web 字体：`HEAD https://jgzg.site/assets/inter-latin-digits-var-B2P2UFkn-r2.woff2` → `HTTP/2 200`（`font/woff2`、`33816` 字节、`immutable`）
  - 安全响应头完好：`Strict-Transport-Security: max-age=31536000; includeSubDomains`、`X-Content-Type-Options: nosniff`、`X-Frame-Options: DENY`、强制态 `Content-Security-Policy`
  - `GET https://jgzg.site/api/health` → `200`（`{"status":"ok","service":"jiangkong-api"}`）
  - `GET https://jgzg.site/api/health/readiness` → `200`（`{"status":"ready","service":"jiangkong-api","checks":{"database":"ok"}}`）
  - 未鉴权与边界防线：`/api/contracts` → `401`、`/api/expense-claims` → `401`、`/api/general-procurements` → `401`、`/.env` → `403`、同机 `/jxc/` → `200`
- **生产内部服务、字体与资产**：
  - 8 项核心服务与定时守护（`jiangkong-api`、`nginx`、`postgresql`、`jiangkong-healthcheck.timer`、`jiangkong-db-backup-monitor.timer`、`jiangkong-daily-reconciliation.timer`、`certbot.timer`、`jiangkong-draft-retention.timer`）全部 `active`
  - `sudo /usr/local/bin/jiangkong-healthcheck` → `runtime health ok`
  - `jiangkong-api.service` 新 `MainPID 4120525`（`2026-12-28 03:49:30 CST` 启动），启动后 `0` 条 warning/error 日志
  - `sharp` `0.35.5` 运行加载正常（`SHARP_RUNTIME_OK 0.35.5 linux x64`）；离线 Chromium（`288M`）完好；`/srv/jiangkong/apps/api/assets/fonts/` 全部 4 份字体完好，宿主机 `fc-match` 精确命中 `NotoSansCJK-Bold.ttc` 与 `NotoSerifCJK-{Regular,Bold}.ttc`
- **PostgreSQL 只读核验**：`_prisma_migrations` 精确为 **`424`**（`20261225030000_project_owner_contract_trigger_and_takeover_guard`）
- **主机资源与收尾清理**：可用内存 `2.7Gi / 3.6Gi`，磁盘占用 `39%`（剩余 `35G`）；本地/远端临时发布包与一次性 Docker 构建容器（卷数 `10 → 10`）全部清理零残留。

## 4. 后续事项

- 结合公司日常真实业务，重点观察 `JGXM-001` 经营驾驶舱与财务报表中心（4 张老板表）、审批中心桌面 Peek / 手机端 3 秒卡片、连续录入资金单据以及手机端多图触控看图与报销行撤销的真实手感；
- 上份回执见 [2026-12-26-prod-b998a7bc2-typography-and-migrations-422-424-release-receipt.md](docs/progress/2026-12-26-prod-b998a7bc2-typography-and-migrations-422-424-release-receipt.md)。
