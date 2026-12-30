# 平台架构、统一业务录入、整站 UI/UX 与工程验收活文档（Living Spec）

> **本文档状态**：现行权威活文档（Living Spec）。整合自 `2026-11-05` 简化规格（`BAS` / `UI` / `NUM` / `CUT`）、`2026-08-12` 规格第 20/21/26 节、`2026-08-10` 生产路由观察输入安全规则与原 `docs/design/web-admin-v2-enterprise-ui.md`（V3 整站 UI/UX 规范），并包含 `#391` 服务端业务表单草稿箱等最新增强。
>
> 被整合的旧日期规格已归档至 [`../archive/specs/`](../archive/specs/)，原 V3 UI 规范归档至 [`../archive/design/web-admin-v2-enterprise-ui.md`](../archive/design/web-admin-v2-enterprise-ui.md)；受门禁硬解析的 [`2026-08-12-project-operating-ledger-construction-enterprise-takeover-unified-entry.md`](2026-08-12-project-operating-ledger-construction-enterprise-takeover-unified-entry.md) 原文及第 28–29 节保持原地不动。

---

## 一、技术栈与全平台总则（`BAS-01`–`BAS-06`）

### 1.1 单一响应式 Web 系统（`BAS-01`–`BAS-03`）

- **前端主系统**：`Vue 3 + TypeScript + TDesign Vue Next + Vite`（[`apps/web-admin/`](../../apps/web-admin/)），电脑与手机共用同一套响应式 Web 系统，可通过电脑浏览器、手机浏览器及微信链接打开；**不新建第二套 UI 组件库、通用工作流/低代码平台、独立 App 或小程序**（原生微信小程序骨架 `apps/miniprogram`、`POST /auth/wx-login` 与空列 `User.wxOpenid` 已在 `#523`/`#610` 永久下线退役）。
- **后端业务中心**：`Node.js + NestJS + PostgreSQL`（[`services/api/`](../../services/api/)）；共享领域契约收口于 [`packages/shared-domain/`](../../packages/shared-domain/)。
- **人机边界（`BAS-02`）**：系统展示真实依据与关键金额；不做附件 OCR、金额自动识别/比对，也不自动代替业务人员判断验收、付款条件等线下事实。状态流转、资金余额、权限与防重全部在后端数据库事务中强制校验。
- **全部保留模块（`BAS-03`）**：合同、结算、付款、零星材料采购、综合采购、报销、历史接管、项目经营总账、资金往来、组织权限与人员入离职、合同版式模板、审批与通知、档案、审计日志与全局搜索。
- **目标用户规模（`BAS-05`）**：按真实中小企业日常规模（总用户约 10 人左右、常态并发 2–3 人及合理安全余量）验收，必须覆盖真实业务并发竞争锁控制。

### 1.2 日期口径与中文业务语言（`BAS-06` & `2026-08-12` §21）

- **时间口径**：全平台统一按**北京时间（`Asia/Shanghai`，`UTC+8`）**展示和判断日期；允许补录过去真实业务日期；实际收款、实际付款、实际退款不得填写未来日期。
- **中文与“去 AI 味”红线**：界面与中文错误提示须明确说明问题与下一步动作，严禁向业务用户暴露 `Forbidden`、`Invalid status transition`、`snapshot`、`workflow`、`forceSave`、`billItem`、`API`、`limit/offset`、裸数据库 UUID 或原始异常堆栈。
- **全平台实体语义隔离（`BAS-04`）**：`表内合同` = 我方公司与下游；`表外合同` = 施工企业与下游；`对上合同` = 我方公司与施工企业；`业主` 与施工企业的关系单独表达，严禁混称为我方对上合同。

---

## 二、全平台精度与金额展示规则（`NUM-01`–`NUM-05`）

| 规则编号 | 核心要求 | 口径说明 |
| --- | --- | --- |
| **`NUM-01`** | **4 位小数录入与大写到厘/毫** | 数量、单价和非付款业务金额录入、保存、展示最多支持 **4 位小数**；超过 4 位保留用户输入并提示修改，不自动截断或静默舍入。实际付款金额按 **2 位小数（分）四舍五入**。业务金额中文大写保留到**厘、毫**（如 `1.5340` 元展示“壹元伍角叁分肆厘”）；实际付款中文大写到分。 |
| **`NUM-02`** | **清单行金额精确汇总** | `数量 × 单价` 结果四舍五入到 4 位小数后再逐行相加（例：`1.2345 × 1.2345 = 1.52399025`，行金额为 `1.5240`）。缺少数量或单价时不按 `0` 计算。 |
| **`NUM-03`** | **累计汇总后再取分作支付上限** | 合同累计结算等金额先以 4 位小数精确累加，再四舍五入到分作为支付上限（如两笔 `0.005` 结算累计支付上限为 `0.01`，而非逐笔舍入成 `0.02`）。 |
| **`NUM-04`** | **支付尾差视为结清** | 如 `100.005` 业务金额实际付 `100.01`，按支付口径视为付清，不提示 `0.005` 超付或欠款；合同、采购、报销全链路一致，且不改写原业务金额。 |
| **`NUM-05`** | **区分未知与零** | 「未约定」「待确定」「待核对」与「零」语义严格区分；不将空白当 `0`，不臆测历史丢失精度，不重算或覆盖历史已确认原事实。 |

---

## 三、统一业务录入引擎与多维表格体验（`UI-01`–`UI-17` & `#391`）

### 3.1 工作台、六大台账与全页表单（`UI-01`–`UI-03`, `UI-11`–`UI-17`）

- **首页与菜单导航（`UI-01`–`UI-02`）**：首页优先呈现本人分组待办（待审批、待复核、待采购、待付款等）与关键入口，不以炫技大盘图表挤占操作区；左侧导航与快捷入口严格按岗位与兼岗动态显示。
- **录入与列表分离（`UI-03`）**：工作台列表区与完整填写页严格分离；合同采用单页分区与定位目录，不强行拆为窄抽屉或强制多步向导。
- **六类独立查账台账（`UI-11`–`UI-13`）**：合同、结算、付款、零星材料采购、综合采购、报销各自拥有独立台账页；草稿、审批中与待复核/待确认过程单据统一归工作台，归档或复核确认生效后统一迁入对应正式台账（合同、结算、付款三大主链均严格遵守下方黄金铁律 1A 生效彻底迁出，零重叠）。台账展示真实业务对象，支持个人列显隐、列宽、列序、排序偏好保存（不改变数据权限与含义）。
- **对标钉钉的「工作台 vs 台账」全站 5 条黄金铁律（2026-12-30 老板拍板方案 B）**：
  1. **职责一刀切（过程归工作台，结果归台账）**：工作台是“办事大厅/流水线”，仅保留未落定的办理件（新建、我的草稿、退回待修改、审批中、待盖章/传双签件/归档确认/补录待确认）及已结束/作废历史；台账是“正式档案室/总账”，仅统计已归档或已确认生效（付款台账仅统计已实际付出的净额事实）的权威业务事实；单据一旦生效即彻底迁出工作台、落入台账，双页零重叠。
  2. **一页只放一张主表（零叠罗汉）**：任何工作台或台账主体区有且仅有 1 张主列表/表格（移动端单 DOM 切换卡片）；跨合同分类与办理阶段统一收敛到同一张表的页签与筛选器，严禁同页垂直叠放多张同源大表；低频专项核对（如疑似重复合同复核、历史口径只读预检）收口至页头「更多」二级独立页。
  3. **视觉差异化，绝不撞脸**：台账页使用「份数 + 金额」分口径统计卡供查账对数；工作台严禁放置类似台账的总额统计卡，顶部改为紧凑可点「办理进度轻状态条」（合同：`审批中 / 待盖章 / 待传双签件 / 待归档与待确认`；付款：`审批中 / 已批待付 / 部分付款 / 待确认补录/更正`；结算：`待合同主管复核 / 表外/对上/业主待确认`，三链统一去除与「退回待修改」页签重复的胶囊，台账页头亦统一去重与下方互链条重复的跳转按钮），一眼区分办理与查账。
  4. **同名数字全站唯一口径、差额当场说清并可互跳**：双页顶部常驻随当前项目实时联动的互链对账条（`已生效 M 份 ↔ 办理中 N 份`），直接带项目条件互跳；若存在「待确认分类（`unclassified`）」单据，必须在台账分类卡下方显式弹出警示条，确保「四卡份数 + 待确认份数 === 列表总行数」严丝合缝。
  5. **谁能看、能导出，所见即所得**：页面列表、顶部计数与 Excel 导出 100% 共用同一后端筛选与状态口径，严禁前端拼凑多路接口截断凑数；合同、付款、结算的状态分桶规则收口到共享领域单一真相源，禁止前端组件和业务 Service 各自猜状态。
- **方案 B 三期改造路线边界**：审批中心 / 审批归档 / 资料库、零星采购、综合采购、业主结算与收款、资金流水、借款总台账已符合单表清晰标杆，维持不动；三期改造严格限定于核心三大主链逐期施工——**第 1 期：合同工作台 vs 合同台账**；**第 2 期：付款工作台 vs 合同付款台账（协同资金办理工作台）**；**第 3 期：结算工作台 vs 结算台账（含结算台账独立 14 岗读取权限与报销/资金定位小修）**。
- **业务 Excel 导入导出（`UI-14`–`UI-15`）**：导出遵循当前筛选与展示列并附带项目、双方等必要中文业务列，不含原始技术字段；批量导入模板为纯中文列（无隐藏工作表/技术列），上传后预览并逐行逐格定位校验错误，确认后仅写入草稿（支持追加或带撤销保护的替换），绝不自动提交或入账。
- **档案汇总与全局搜索（`UI-16`–`UI-17`）**：独立档案中心支持按项目/合同/单据检索并勾选批量打包下载（逐文件执行后端权限校验与下载审计）；全局搜索覆盖有权查看的项目、合同、单位名称与业务编号。

### 3.2 统一业务录入引擎与服务端草稿箱（`2026-08-12` §20 & `#391`）

- **统一录入内核（`UI-04`–`UI-07`）**：全站结构化明细录入（合同清单、零星/综合采购、报销明细、历史无合同费用等）统一复用 `BusinessEntryForm` / `BusinessEntryFieldControl` 多维表格与表单控件。
  - **单元格键盘与输入法**：支持 `Tab`/`Shift+Tab` 横向、`Enter`/`Shift+Enter` 纵向移动、`Esc` 恢复，不截获中文输入法组字；支持多行多列粘贴并精确报错定位到单元格。
  - **行操作与批量处理**：支持左侧复选/全选/Shift 连续选、单行复制/删除/适用的上下移动、批量操作与撤回删除。
- **草稿自动保存、防丢与并发防重（`UI-09`–`UI-10` & `#391`）**：
  - 统一接入前端未保存离页守卫 `useUnsavedChangesGuard` 与服务端业务表单草稿箱 `UserFormDraft`（`#391` 新增与上线）；草稿按用户与业务页面作用域云端持久化，支持跨终端/刷新恢复，提交成功或主动放弃后清理；未联网或保存失败保留当前输入。
  - 提交请求结果未知时进入「待核对」并阻止重复写入，禁止前端自动重放不可逆资金请求。

---

## 四、整站设计、UI 与 UX 规范（V3 定稿单一真相）

本节与前端源码、[`design-tokens.css`](../../apps/web-admin/src/app/design-tokens.css)、[`responsive-layout.css`](../../apps/web-admin/src/app/responsive-layout.css)、静态硬门禁 [`check-ui-rules.mjs`](../../apps/web-admin/scripts/check-ui-rules.mjs) 及 Playwright 几何哨兵保持三位一体。

### 4.1 视觉气质、品牌徽标与 WCAG AA Token 体系

- **飞书 / Arco 级纯中性灰黑 + 克制企业蓝**：全站采用纯中性灰画布（`#f4f5f7`）、纯白平整面板（`#ffffff`）、实黑高对比正文（`#1d2129`）、`6/8/10px` 精致圆角（`--jg-radius-control: 6px`、`--jg-radius-panel: 8px`、`--jg-radius-overlay: 10px`）、`1px #e5e6eb` 细边框与极克制的主卡片微阴影（`--jg-shadow-card`，嵌套次级卡片零阴影）；禁止自定义渐变、装饰性卡片投影（`hover-shadow`/`shadow`）、淡底图标小方框与花哨动效。
- **单一品牌标识**：浏览器标题统一为 `建工智管`（[`index.html`](../../apps/web-admin/index.html)），标签页图标（[`favicon.svg`](../../apps/web-admin/public/favicon.svg) / [`favicon-512.png`](../../apps/web-admin/public/favicon-512.png)）与导航/登录壳层（[`AdminLayout.vue`](../../apps/web-admin/src/app/AdminLayout.vue)、[`AuthPageShell.vue`](../../apps/web-admin/src/pages/login/AuthPageShell.vue)）统一使用纯矢量立体三柱建筑徽标组件 [`JgBrandMark.vue`](../../apps/web-admin/src/components/JgBrandMark.vue)（配色由 `--jg-color-brand-mark-dark` / `--jg-color-brand-mark-light` 驱动）。
- **核心 Token 与 WCAG AA（正文/标签 `>= 4.5:1`，控件描边 `>= 3:1`）**：

| 角色 | 规范 Token | 色值 | 使用场景 |
| --- | --- | --- | --- |
| 画布 / 表面 / 浅底 | `--jg-color-bg-page` / `surface` / `muted` | `#f4f5f7` / `#ffffff` / `#f7f8fa` | 主画布 / 面板顶栏侧栏 / 表头静态摘要 |
| 文档阅览底盘 | `--jg-color-bg-document-tray` | `#e5e6eb` | 多页 PDF 与凭证原件托盘 |
| 品牌主色与浅底 | `--jg-color-brand` / `hover` / `active` / `bg-brand-soft` | `#165dff` / `#0e42d2` / `#0932a8` / `#e8f3ff` | 主按钮、激活项、链接与选中态 |
| 边框体系 | `--jg-color-border` / `subtle` / `strong` | `#e5e6eb` / `#f2f3f5` / `#86909c` | 细边框、分隔线、强描边（`>= 3:1`） |
| 文字体系 | `--jg-color-text-primary` / `secondary` / `tertiary` | `#1d2129` / `#4e5969` / `#646e7b` | 标题金额正文 / 表头次级 / 元信息占位（`>= 4.5:1`） |
| 成功 / 警告 / 危险 | `--jg-color-success` / `warning` / `danger` | `#008026` / `#b85000` / `#cb2634` | 配合 `--jg-status-*-ink` 与 `--jg-color-bg-*-soft` |

- **字体栈、B2B 光学字阶、金额与单号排版**：
  - **字体栈与零 CLS 加载**：[`fonts.css`](../../apps/web-admin/src/app/fonts.css) 自托管开源 `Inter Variable`（SIL OFL 1.1）拉丁/数字/财务符号 `.woff2` 子集（`"JG Inter"`，保留 `wght`/`opsz` 可变轴与 `tnum`/`cv05`/`zero`/`kern`，双向精确 `unicode-range` 严禁拦截汉字与中文标点），配套 `"JG Inter Fallback"` 度量校准（`local("Arial")` + `size-adjust: 106.92%`）防加载跳动；中文完整由跨平台原生系统栈（苹方 / 鸿蒙 / MiSans / 微软雅黑 / 思源黑体，`system-ui` 置后防老 Windows 误映宋体）渲染。
  - **B2B `1px` 光学字阶与双节奏行高/字距**：`--jg-font-size-hero-amount`（`24px`/`20px`）、`page-title`（`20px`/`19px`）、`summary-value`（`18px`）、`card-title`（`16px`）、`section-title`（`15px`）、`body`（`14px`）、`compact`（`13px`，表头/表单标签/扫读元信息）、`meta`（`12px`）、最小允许 `--jg-font-size-mini`（`11px`，`<11px` 门禁零容忍）；行高统一无单位倍数（`none: 1.15`、`tight: 1.25`、`title: 1.35`、`compact: 1.42`、`body: 1.55`、`relaxed: 1.68`）；字距反向耦合字号（`display: -0.02em`、`title: -0.01em`、`normal: 0em`、`label: 0.02em`、`code: 0.015em`）。
  - **金额排版**：全站金额/数量/单号/日期启用 `tabular-nums lining-nums`，**表格金额列 100% 右对齐**；入账 `.jg-money--inflow`（绿色 `+¥`）、常规业务出账 `.jg-money--outflow`（深黑 `-¥`，禁止标红）、亏损/赤字/逾期 `.jg-money--risk`（红色 `-¥`）。
  - **等宽单号防截断**：`.jg-mono-code` 启用 `tabular-nums lining-nums`、`font-feature-settings: "zero" 1, "cv05" 1` 与 `--jg-letter-spacing-code`，单行省略号配合 `title` 悬停完整编号；内联于正文/描述段时缩放 `0.92em` 平衡灰度。
- **间距、圆角、微阴影、滚动阴影与极简动效**：
  - 间距 `--jg-space-*`（`4/8/10/12/14/16/20/24/32px`）；控件 `6px`（`--jg-radius-control`）、面板 `8px`（`--jg-radius-panel`）、浮层 `10px`（`--jg-radius-overlay`）；主卡片与浮层统一使用 `--jg-shadow-card` / `--jg-shadow-popover`（纸张原件使用 `--jg-shadow-paper`）；宽表与固定列在 `responsive-layout.css` 自动注入 `14px` 渐变滚动投影（`--jg-shadow-scroll-right` / `left`）。
  - 仅允许 `120ms / 180ms / 240ms` 三档动效时长与 `jg-skeleton-pulse`；强制遵守 `prefers-reduced-motion: reduce`；图标内置于 [`JgNavIcon.vue`](../../apps/web-admin/src/components/JgNavIcon.vue)，零外部 CDN 依赖。

### 4.2 官方 3 档断点（4 区间）、4 类骨架与移动端 3 级深化（`UI-08`）

| 区间 | 视口范围 | 壳层与导航形态 | 内容区与触控规范 |
| --- | --- | --- | --- |
| **Mobile** | `<= 767px` | 顶部紧凑栏 + 底部 `56px` 主导航条（首页/待办审批/项目/全部业务，键盘弹出自动隐藏）+ 左侧抽屉 | 单列移动卡片或局部横滑宽表 + 吸底操作条；可点热区 **`>= 44 CSS px`** |
| **Tablet** | `768px – 1023px` | 顶部栏 + 左侧抽屉导航（无底栏） | 紧凑表格或双列卡片，表单 2 列栅格 |
| **Laptop** | `1024px – 1280px` | 桌面侧栏默认折叠为 `56px` 图标栏 + Tooltip（可手动展开并持久化，无底栏） | 审阅双栏 `@container jg-page (min-width: 1120px)` |
| **Desktop** | `>= 1281px` | 展开 `220px` 左侧导航栏 + `52px` 吸顶顶栏（面包屑、`⌘K`/`Ctrl K`、`t-popup` 铃铛、账号菜单） | 上限 `1920px`，备案页脚沉底 |

- **弹窗与抽屉约束**：所有 `.t-dialog*` / `.t-drawer*` 统一定位于 `responsive-layout.css`；**业务页面严禁右侧 `<t-drawer>`**（仅 `AdminLayout.vue` 移动导航抽屉例外），复杂操作使用独立页或 `JgFullscreenActionPage`。
- **4 类响应式页面骨架**（全部 `src/pages/**/*Page.vue` 必接其一）：
  1. **工作台 / 台账页**（`.jg-responsive-ledger` / `JgWorkbenchShell`）
  2. **表单录入 / 登记页**（`.jg-responsive-flow` / `JgActionPageShell` / `JgFullscreenActionPage`，限宽 `1120px`）
  3. **审阅 / 审批详情页**（`.jg-responsive-review` / `.jg-responsive-detail` / `JgApprovalDetailShell`，上限 `1440px`）
  4. **专业工作区**（`.jg-responsive-workspace` + `.jg-workspace-scroll`）
- **移动端 3 级深化**：**Tier A**（高频核心台账经 `JgLedgerCard` 内置 `useCompactViewport()` 单 DOM 切换 `BusinessMobileCards`，严禁双挂载）、**Tier B**（详情页经 `JgApprovalDetailShell` `#mobile-sticky` 承接 `JgMobileStickyActionBar`）、**Tier C**（低频宽表由 `.jg-table-region` 在移动端提示横滑并带右缘渐变阴影）。

### 4.3 V3 标准底座清单、按钮层级与交互确认分级（L0–L3）

- **16 个 V3 唯一标准底座**：`JgPageHeader`（V2）、`JgDetailHeader`、`JgWorkbenchShell`（V2）、`JgLedgerCard`、`JgFilterBar`（V2，必填 `filterMode: "server" | "client-all"`，关键词框 `clamp(220px, 24vw, 320px)`）、`JgBusinessRecordLink`（V2，默认 `newTab: false`，穿透详情/联查/PDF 预览显式 `:new-tab="true"`）、`JgMoneyInput`（必填 `unit: "yuan" | "cents"`）、`JgActionButton`（带 `disabledReason` Tooltip 与键盘聚焦）、`JgBrandMark`、`SensitiveActionDialog`（V2，`confirmTheme` 默认 `"danger"`）、`BusinessEntryFieldControl`（V2）、`JgResultState`、`JgFileUploader`（全站唯一上传底座，支持点击/拖拽/智能 Ctrl+V 粘贴/移动端拍照、0ms 本地即时预览、自动图片压缩与未绑定临时文件静默清理，与 `JgInlineFileGallery` 协同并严守 `z-index <= 2550 < 2600` 水印防遮挡红线）、`feedback-toast.ts`（成功 `2500ms`/警告 `4500ms`/错误 `7000ms`）、`useUnsavedChangesGuard`（协同 `useServerFormDraft`）、401 原位解锁 `JgIdleLockDialog`（接口 `401` 时调用 `auth.markSessionExpired()` 保留当前表单与 DOM，原位校验密码及 2FA 后恢复，不踢回登录页丢数据）。
- **已彻底退役并永久阻断回流的 12 个旧轨组件**：`ActualPurchaseBatchPanel`、`BusinessTableToolbar`、`BusinessPageHeader`、`BusinessDetailHeader`、`BusinessStatusText`、`BusinessHelp`、`DurableFilePicker`、`JgActionBar`、`JgApprovalTimeline`、`MoneyInput`、`YuanMoneyInput`、`EmptyBusinessState`。
- **按钮尺寸与统一文案**：桌面筛选与页头控件统一 `size="medium"`（`32px`，高度差 `<= 2px`），每页页头最多 1 个实心 `primary` 主动作，行末操作用蓝色文字链接；禁用核心操作必带中文 `disabledReason`；全站严禁静态「刷新」按钮（仅报错重试或极少数声明 `ui-rules-ignore: async-status-poll` 例外）。
- **交互防误触分级 L0–L3**（注意：**L0–L3 仅定义前端交互确认形式，代码测试验证分档遵循 `AGENTS.md` T1/T2/T3**，凡涉及 L3 动作的前后端改动工程分档一律归属 **T1**）：
  - **L0（直执无弹窗）**：查询、重置、切页签、保存草稿、复制单号、下载文件、增删空行、移除未提交/草稿附件（点 `×` 直接移除并后台静默清理未绑定临时文件，不弹二次确认气泡）。
  - **L1（`<t-popconfirm>` 轻确认）**：撤回草稿、删除草稿/明细行/条款、结束临时填写、退出登录。
  - **L2（`SensitiveActionDialog` 免密码 + 必填原因）**：驳回/退回、撤销委托、停用主体/人员、强制下线设备、发布模板版式、作废单据、放弃表外草稿。
  - **L3（`SensitiveActionDialog` 必填登录密码 + 结构化 `facts` 核对卡）**：登记实付/合并实付、终审入账、冲红/期初更正、暂付转挂/转费用、现金交接/接收、项目收口分润确认、敏感财务全量导出。

### 4.4 建工智管排版十条红线

1. **间距先于分割线**：模块与字段分组优先用 `4px / 16px / 24px`（4:1–6:1）亲密间距，禁止随意堆砌 `<t-divider>` 或卡片套卡片。
2. **金额统一组件与红黑语义**：一律使用 `<JgAmount>` / `<JgMoneyInput>` / `lib/money.ts`，严禁 `` `¥${...}` `` 拼接和 JS `Number()` 格式化；常规支出/应付保持深黑，仅异常风险标红；空值严禁显零；严禁用已舍入的 `≈` 展示文本反算正式合计。
3. **全域等宽对齐数字**：金额、KPI、日期、页码、表格与表单输入统一无衬线 + `tabular-nums lining-nums`，金额列右对齐；等宽代码字体与斜杠 `0`（`zero`）仅限编号/税号/流水号，绝不用于金额或中文文本。
4. **双节奏与 52 字阅读行宽**：扫读元数据用 `12–13px / 1.42`，精读长文本（条款、事由、审批意见）用 `14px / 1.68` + `--jg-layout-readable-line`（`52ic`）。
5. **中文纯 CSS 混排与原值神圣**：依赖 `text-autospace: normal` 实现中西文空隙（并在输入/编辑/编码区关闭 `no-autospace`），严禁 JS 修改合同号/发票号/名称等业务原值加空格；中文禁止假斜体（全局仅用零特异性 `:where(:lang(zh)) em` 重置 `font-style`）；数值与单位用 `&nbsp;` 绑定。
6. **移动端可读与防断行底线**：手机正文值 `>= 14px`、标签 `>= 12px`、KPI `>= 18px`；严禁对金额使用 `word-break: break-all` 或 `overflow-wrap: anywhere`；跨日时间必须带 `MM-DD`。
7. **禁外链字体与重型在线中文字库**：遵守生产 CSP `font-src 'self' data:`，只允许零外链原生中文字体栈 + 极轻量自托管西文/数字子集（主字体与回退字体双向限 `unicode-range` 并配 `size-adjust` 防 CLS）。
8. **标点与词典唯一真相**：中文表头/文案一律全角括号 `（）` 与全角空值 `—`；角色名 100% 取自 `packages/shared-domain/src/roles.ts`。
9. **正式文书与冻结红线**：严禁触碰正式合同 Word 母版 1.0、`docx4j` 锁文件和 `NotoSansSC-Regular.otf` 原件；严守 A5 单页、资金计划零余额与对外无内控水印红线。
10. **基线同步铁律**：清理任何 UI 存量违规必在同提交运行 `node apps/web-admin/scripts/check-ui-rules.mjs --update-baseline` 并通过 `apps/web-admin/src/app/check-ui-rules.test.ts`（`--strict-baseline`）。

---

## 五、生产运维观察输入、数据迁移切换与自动化硬门禁

### 5.1 生产路由观察脱敏输入（`2026-08-10` 规格摘要）

- `scripts/ops/inspect-production-route-hits.mjs` 从受控脱敏文件读取 Nginx 访问计数摘要并只读比对 `docs/product/` 清单；禁止自动 SSH 抓生产原日志、禁止接收含完整 URL 查询串/Token/手机号/真实项目名的高危日志；找不到有效输入或格式损坏时按 **fail-closed** 失败退出，不伪造零命中结论。

### 5.2 真实数据迁移、上线切换与验收约束（`CUT-01`–`CUT-08` & `2026-08-12` §26）

- **保护真实历史数据（`CUT-01`–`CUT-04`）**：绝不以清库或篡改金额使验收通过；迁移前已完成的审批与签字永久保留；已明确退出的历史模块（独立多节点结算申请、工资、员工借款默认通道、独立收货登记、独立用印流程、结算模板生成、垫资额度/利息）保持停用/兼容只读边界，共用组件不误删（注：员工备用金/借款登记在 `efc0208cc` 经所有者拍板做受控恢复，详见 [`operating-ledger-and-funds.md`](operating-ledger-and-funds.md)）。
- **四阶段停写切换状态机（`2026-08-12` §26）**：严格按照运维手册 [`../runbooks/pol25b-maintenance-activation.md`](../runbooks/pol25b-maintenance-activation.md) 与 [`../runbooks/pol23-unified-cutover-release-candidate.md`](../runbooks/pol23-unified-cutover-release-candidate.md) 的备份、全链路核对与受控窗口执行。

### 5.3 前后端与 UI 自动化硬门禁

- **静态 UI 与业务语言门禁**：`pnpm --filter @jiangkong/web-admin check:ui --strict-baseline`（脚本 [`apps/web-admin/scripts/check-ui-rules.mjs`](../../apps/web-admin/scripts/check-ui-rules.mjs)，单向棘轮基线 [`ui-rules-baseline.json`](../../apps/web-admin/scripts/ui-rules-baseline.json)）。
- **Playwright 4 条运行时几何哨兵**（[`apps/web-admin/e2e/p0-browser-smoke.e2e.ts`](../../apps/web-admin/e2e/p0-browser-smoke.e2e.ts)）：关键词框宽度 `<= 360px`、同排页头操作高度差 `<= 2px`、整页零横向溢出、`.jg-mono-code` 截断必带非空 `title` 与省略号。
- **产品清单门禁**：`pnpm inspect:release-manifests`、`scripts/inspect-pol21-cross-domain-acceptance.mjs`（硬依赖 [`2026-08-12-project-operating-ledger-construction-enterprise-takeover-unified-entry.md`](2026-08-12-project-operating-ledger-construction-enterprise-takeover-unified-entry.md) 第 28 节）。
