# 建工智管设计、UI 与 UX 整站规范（V3 定稿单一真相）

本规范与前端源码、[design-tokens.css](../../../apps/web-admin/src/app/design-tokens.css)、[responsive-layout.css](../../../apps/web-admin/src/app/responsive-layout.css)、硬门禁 [check-ui-rules.mjs](../../../apps/web-admin/scripts/check-ui-rules.mjs) 及 Playwright 几何哨兵保持三位一体。全站电脑、平板与手机共用同一套响应式 Web 系统（Vue 3 + TypeScript + TDesign Vue Next），不保留新旧双轨皮肤或废弃组件。

---

## 一、设计规范（Design System）

### 1.1 视觉气质与品牌统一

- **飞书 / Arco 级纯中性灰黑 + 克制企业蓝**：全站采用纯中性灰画布（`#f2f3f5`）、纯白平整业务面板（`#ffffff`）、实黑高对比正文（`#1d2129`）、利落 `4px` 圆角与 `1px #e5e6eb` 细边框；禁止自定义渐变、装饰性卡片投影（`hover-shadow` / `shadow`）、淡底图标小方框与花哨动效。
- **单一品牌标识**：浏览器标题统一为 `建工智管`（[index.html](../../../apps/web-admin/index.html)），标签页图标（[favicon.svg](../../../apps/web-admin/public/favicon.svg) / [favicon-512.png](../../../apps/web-admin/public/favicon-512.png)）与侧边栏、移动顶栏首页、登录/账号壳层（[AdminLayout.vue](../../../apps/web-admin/src/app/AdminLayout.vue)、[AuthPageShell.vue](../../../apps/web-admin/src/pages/login/AuthPageShell.vue)）统一使用同一套纯矢量立体三柱建筑徽标组件 [JgBrandMark.vue](../../../apps/web-admin/src/components/JgBrandMark.vue)（配色由 `--jg-color-brand-mark-dark` / `--jg-color-brand-mark-light` 驱动）。
- **单一数据源 Token**：颜色、字号、间距、圆角、边框、阴影、动效与布局尺寸全部源自 [design-tokens.css](../../../apps/web-admin/src/app/design-tokens.css) 的规范 `--jg-*` 变量（全部 27 个历史短别名、僵尸 Token 与旧蓝灰/未登记紫色残留已清零），严禁硬编码色值、硬编码阴影、`<11px` 字号、`>4px` 面板圆角及 `:style` 视觉属性内联。

### 1.2 WCAG AA 达标色彩体系

所有正文、辅助字、控件边框与浅底状态标签均按 WCAG 2.1 AA（正文/标签 `>= 4.5:1`，交互控件描边 `>= 3:1`）校核定稿：

| 角色 | 规范 Token | 色值 | 使用场景 |
| --- | --- | --- | --- |
| 页面画布底色 | `--jg-color-bg-page` | `#f2f3f5` | 主工作区纯中性灰画布 |
| 表面 / 面板 / 侧栏 | `--jg-color-bg-surface` / `--jg-color-bg-panel` / `--jg-color-bg-sidebar` | `#ffffff` | 顶栏、侧栏、一体台账卡、表单面板、输入框 |
| 浅底 / 表头 / 悬停 | `--jg-color-bg-muted` / `--jg-color-bg-hover` | `#f7f8fa` / `#f2f3f5` | 表头底、行悬停、静态摘要底 |
| 文档阅览底盘 | `--jg-color-bg-document-tray` | `#e5e6eb` | 多页 PDF 与凭证原件托盘底色 |
| 品牌主色 | `--jg-color-brand` | `#165dff` | 品牌徽标、核心主动作、激活态、链接 |
| 品牌悬停 / 按下 / 浅底 | `--jg-color-brand-hover` / `active` / `--jg-color-bg-brand-soft` | `#0e42d2` / `#0932a8` / `#e8f3ff` | 主按钮交互态、侧栏激活项、选中态 |
| 边框 / 弱分隔 / 强边框 | `--jg-color-border` / `subtle` / `strong` | `#e5e6eb` / `#f2f3f5` / `#86909c` | 面板细边框、行分隔线、控件描边（`#86909c` 达 WCAG 1.4.11 `>= 3:1`） |
| 主文字 / 次要 / 辅助文字 | `--jg-color-text-primary` / `secondary` / `tertiary` | `#1d2129` / `#4e5969` / `#646e7b` | 标题/金额/正文、表头/次级字段、元信息/占位符（`#646e7b` 达 WCAG AA `>= 4.5:1`） |
| 成功语义与浅底字色 | `--jg-color-success` / `--jg-status-success-ink` / `--jg-color-bg-success-soft` | `#008026` / `#00701e` / `#e8ffea` | 已生效、已归档、已完成、已付款、已确认 |
| 警告语义与浅底字色 | `--jg-color-warning` / `--jg-status-warning-ink` / `--jg-color-bg-warning-soft` | `#b85000` / `#954700` / `#fff7e8` | 待处理、待付款、部分已付、待补充 |
| 危险语义 | `--jg-color-danger` / `--jg-color-bg-danger-soft` | `#cb2634` / `#ffece8` | 已驳回、已作废、付款阻断、亏损/赤字风险、校验失败 |

### 1.3 字体、数字排版与金额色语义

- **字体栈**：`--jg-font-family-sans`（系统中文无衬线）与 `--jg-font-family-mono`（等宽编号与日期）。
- **字阶规范**：
  - 核心金额锚点：`--jg-font-size-hero-amount`（桌面 `24px` / 手机 `20px`，字重 `700`）。
  - 页面标题：`--jg-font-size-page-title`（桌面 `20px` / 手机 `19px`，字重 `700`）。
  - 区块标题：`--jg-font-size-section-title`（`15px`，字重 `600`）。
  - 正文、表格主文与表单：`--jg-font-size-body`（`14px`，行高 `1.55`）。
  - 辅助元信息与等宽单号：`--jg-font-size-meta`（`12px`）；全站最小允许字号为 `--jg-font-size-mini`（`11px`），`<11px` 由门禁零容忍拦截。
- **金额排版与唯一语义色**：
  - 全站所有金额、数量、单号、日期时间列必须启用 `font-variant-numeric: tabular-nums`；**表格金额列 100% 右对齐**。
  - **入账（正向流入）**：`.jg-money--inflow`（`--jg-status-success-ink` 绿色 `+¥`）。
  - **常规出账（正常支付/成本）**：`.jg-money--outflow`（`--jg-color-text-primary` 深灰实黑 `-¥`），严禁将正常业务付款标成报错红。
  - **亏损 / 赤字 / 逾期 / 风险扣减**：`.jg-money--risk`（`--jg-color-danger` 红色 `-¥`）。
- **等宽单号防截断**：`.jg-mono-code` 在表格内统一 `display: inline-block; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap`，配合 `title` 属性支持悬停查看完整编号。

### 1.4 间距、圆角、边框、固定列投影与极简功能动效

- **间距阶梯**：`4 / 8 / 10 / 12 / 14 / 16 / 20 / 24 / 32 px`（`--jg-space-*`）。
- **圆角与阴影**：控件与面板统一 **`4px`**（`--jg-radius-control` / `--jg-radius-panel`），弹窗/浮层 `6px`（`--jg-radius-overlay`），胶囊/圆点 `999px` 或 `50%`。业务面板零卡片投影，仅纸张原件使用 `--jg-shadow-paper`。
- **固定列滚动阴影**：[responsive-layout.css](../../../apps/web-admin/src/app/responsive-layout.css) 全局统一为左右固定列（`.t-table__cell--fixed-right-first::after` / `.t-table__cell--fixed-left-last::after`）及无固定列宽表右缘注入 `14px` 柔和渐变投影（`--jg-shadow-scroll-right` / `--jg-shadow-scroll-left`），杜绝硬切邻列文字。
- **极简功能动效 Token（零装饰动画）**：
  - 仅允许 3 档功能时长：`--jg-duration-fast: 120ms`、`--jg-duration-base: 180ms`、`--jg-duration-slow: 240ms`；2 条缓动曲线：`--jg-ease-standard: cubic-bezier(0.2, 0, 0, 1)`、`--jg-ease-exit: cubic-bezier(0.4, 0, 1, 1)`。
  - 骨架屏呼吸动画收敛于 [design-tokens.css](../../../apps/web-admin/src/app/design-tokens.css) 的 `@keyframes jg-skeleton-pulse`；所有路由级异步加载统一使用 `2px` 顶部延迟 `150ms` 切页进度条（[App.vue](../../../apps/web-admin/src/app/App.vue)）与 `<t-loading :delay="200">` / `:loading-props="{ delay: 200 }"` 防闪烁。
  - 全局强制遵循 `@media (prefers-reduced-motion: reduce)`，将动效时长降至 `0.01ms` 并停止骨架呼吸动画。
- **离线图标体系**：统一使用 [JgNavIcon.vue](../../../apps/web-admin/src/components/JgNavIcon.vue) 内置的 24×24 SVG 路径（零外部 CDN 依赖）。

---

## 二、UI 规范（官方 3 档断点、外壳与 V3 唯一底座）

### 2.1 官方 3 档断点（4 区间）与响应式外壳

全站彻底收敛为 **3 档官方媒体查询断点（`767px` / `1023px` / `1280px`）**，统一由 [useCompactViewport.ts](../../../apps/web-admin/src/composables/useCompactViewport.ts) 与 [admin-layout-breakpoints.ts](../../../apps/web-admin/src/app/admin-layout-breakpoints.ts) 驱动，杜绝零散野断点与断裂区间：

| 区间 | 视口范围 | 壳层与导航形态 | 内容区与触控规范 |
| --- | --- | --- | --- |
| **Mobile** | `<= 767px` | 顶部紧凑栏 + 底部 `56px` 高频主导航条（首页 / 待办审批 / 项目 / 全部业务，软键盘弹出自动隐藏）+ 左侧抽屉 | 单列移动卡片 / 吸底操作条；按钮、输入与可点热区 **`>= 44 CSS px`** |
| **Tablet** | `768px – 1023px` | 顶部栏 + 左侧抽屉导航（**无**手机底栏） | 紧凑表格或双列卡片，表单 2 列栅格 |
| **Laptop** | `1024px – 1280px` | 保留桌面侧栏，**默认自动折叠为 `56px` 图标侧栏 + Tooltip**（支持手动展开并持久化，**无**手机底栏） | 内容区宽度释放至 `~1192px`；审阅双栏容器阈值 `@container jg-page (min-width: 1120px)` |
| **Desktop** | `>= 1281px` | 展开 `220px` 纯白左侧导航栏 + `52px` 吸顶顶栏（折叠开关、分组面包屑、快捷跳转 `⌘K`/`Ctrl K`、`<t-popup>` 通知铃铛、账号菜单） | 全宽工作区（上限 `1920px`），备案页脚永远沉底 |

- **弹窗与抽屉唯一样式源**：所有 `.t-dialog*` 与 `.t-drawer*` 桌面与移动端滚动/安全区规则统一收口于 [responsive-layout.css](../../../apps/web-admin/src/app/responsive-layout.css)；业务页面禁止使用右侧 `<t-drawer>`（仅 `AdminLayout.vue` 移动导航抽屉例外），复杂录入与详情操作统一使用独立页面或 `JgFullscreenActionPage`。

### 2.2 四类标准页面骨架与移动端 3 级深化

所有 `src/pages/**/*Page.vue` 页面必须接入 4 类响应式骨架之一（由 `check:ui` 纳管）：

| 骨架类型 | 根类 / 标准壳层 | 适用场景 |
| --- | --- | --- |
| **1. 工作台 / 台账页** | `.jg-responsive-ledger` / `JgWorkbenchShell` | 首页、审批中心、审批单留存、合同/结算/付款/资金/采购/报销等台账 |
| **2. 表单录入 / 登记页** | `.jg-responsive-flow` / `JgActionPageShell` / `JgFullscreenActionPage` | 合同/结算/付款/资金/报销/合作单位新建与登记表单（限宽 `1120px`） |
| **3. 审阅 / 审批详情页** | `.jg-responsive-review` / `.jg-responsive-detail` / `JgApprovalDetailShell` | 审批办理、单据详情与页内连续 PDF 审阅（`>= 1120px` 容器双栏，上限 `1440px`） |
| **4. 专业工作区** | `.jg-responsive-workspace` + `.jg-workspace-scroll` | 合同多行清单编辑、历史合同接管、版式编排与组织架构管理 |

- **移动端 3 级深化策略**：
  - **Tier A（高频核心台账）**：通过 [JgLedgerCard.vue](../../../apps/web-admin/src/components/JgLedgerCard.vue) 内置 `useCompactViewport()` 单 DOM 切换桌面表格与 [BusinessMobileCards.vue](../../../apps/web-admin/src/components/BusinessMobileCards.vue) 移动卡片，严禁桌面/移动双挂载。
  - **Tier B（审批与单据详情页）**：通过 [JgApprovalDetailShell.vue](../../../apps/web-admin/src/components/JgApprovalDetailShell.vue) `#mobile-sticky` 插槽统一承接 [JgMobileStickyActionBar.vue](../../../apps/web-admin/src/components/JgMobileStickyActionBar.vue) 移动端吸底主操作栏并自动补齐底边距防遮挡。
  - **Tier C（低频宽表）**：统一由 `.jg-table-region` 在 `<= 767px` 提供「左右滑动查看完整列」轻量提示与右缘渐变滚动投影。

### 2.3 V3 唯一标准底座清单（与已退役旧轨边界）

全站共享 UI 与交互基础设施收口为以下唯一标准底座：

| 底座组件 / 模块 | 源码路径 | 核心职责与强约束 |
| --- | --- | --- |
| **`JgPageHeader` V2** | `components/JgPageHeader.vue` | 唯一通用页头（`title` / `subtitle` / `backTo` / `backLabel` + `#actions`，页头最多 1 个实心 `primary`） |
| **`JgDetailHeader`** | `components/JgDetailHeader.vue` | 唯一单据详情摘要头（编号复制 + 标题 + 状态标签 + 金额/责任人/当前节点/下一步 + `#actions`） |
| **`JgWorkbenchShell` V2** | `components/JgWorkbenchShell.vue` | 工作台/台账统一外框，支持 `skeleton` 声明与 `JgPageHeader` 联动 |
| **`JgLedgerCard`** | `components/JgLedgerCard.vue` | 唯一一体化台账面板（下划线页签 + 嵌入工具栏 + 表格滚动区 + 移动单 DOM 切换 + 底部条，严禁内部再套 `<t-card>`） |
| **`JgFilterBar` V2** | `components/JgFilterBar.vue` | 唯一筛选栏：必填 `filterMode: "server" \| "client-all"` 杜绝分页伪搜索；关键词框由 `--jg-layout-filter-keyword-width: clamp(220px, 24vw, 320px)` 限宽；DOM 与视觉顺序严格一致（禁 `order: -1`）；支持 `#primary`、`#advanced` 折叠计数与 Filter Chips |
| **`JgBusinessRecordLink` V2** | `components/JgBusinessRecordLink.vue` | 唯一业务记录跳转组件：默认 **`newTab: false`** 保返回记忆；仅台账行穿透详情、跨单对照联查、独立 PDF 预览显式传 `:new-tab="true"`；`medium` 严格 `32px`、`small` 严格 `24px`；`mono` 内置省略号与 `title` 悬停全号 |
| **`JgMoneyInput`** | `components/JgMoneyInput.vue` | 唯一金额输入组件：**必填显式 `unit: "yuan" \| "cents"`** 彻底消灭元/分语义倒挂；内置 `v-input-mode="'decimal'`、千分位失焦格式化、人民币大写提示与红框报错；标签由外层容器管理 |
| **`JgActionButton`** | `components/JgActionButton.vue` | 唯一带禁用态说明按钮：传入 `disabledReason` 时自动包裹 `<t-tooltip>` + 键盘可聚焦容器（支持鼠标悬停与键盘 Tab/Esc），移动端/粗指针自动满足 `>= 44px` 热区 |
| **`JgBrandMark`** | `components/JgBrandMark.vue` | 唯一纯矢量立体三柱建筑品牌徽标与「建工智管」字标（与 `favicon.svg` 几何完全一致），支持 `collapsed` 与 `size="sm" \| "md"` |
| **`SensitiveActionDialog` V2** | `components/SensitiveActionDialog.vue` | 唯一高风险二次确认弹窗：**`confirmTheme` 默认 `"danger"`**（正向入账显式传 `"primary"`）；支持结构化 `facts` 核对摘要卡、输入校验红框与密码框回车提交 |
| **`BusinessEntryFieldControl` V2** | `components/BusinessEntryFieldControl.vue` | 统一业务录入控件：外层 `div` + `aria-labelledby`、红色必填 `*`、全控件绑 `:status="error"`、内置 `JgBusinessHelp` 与 `JgMoneyInput` |
| **`JgResultState`** | `components/JgResultState.vue` | 四态合一结果容器（加载/报错/无权限/空态），内联空态引导动作，支持缺省 `loading`/`hasResults` 直接作为标准空态使用 |
| **`feedback-toast.ts`** | `lib/feedback-toast.ts` | 全站唯一分级提示封装：`toastSuccess`（`2500ms`）、`toastWarning`（`4500ms` + 可手动关闭）、`toastError`（`7000ms` + 可手动关闭） |
| **`useUnsavedChangesGuard`** | `lib/use-unsaved-changes-guard.ts` | 唯一未保存离页守卫（下沉接入 `BusinessEntryForm`，并与服务端草稿箱 `useServerFormDraft` 协同避免双弹窗） |
| **401 原位解锁 `JgIdleLockDialog`** | `components/JgIdleLockDialog.vue` + `api/api-fetch.ts` | 接口返回 `401` 且已有登录态时调用 `auth.markSessionExpired()` 保留页面 DOM 与在填表单，弹出 `mode="session_expired"` 原位校验密码（支持内联 2FA）后无缝恢复，不再踢回登录页丢数据 |

- **已彻底退役的 11 个旧轨组件（源码已删除且由 `check:ui` 永久阻断回流）**：
  `ActualPurchaseBatchPanel`、`BusinessTableToolbar`、`BusinessPageHeader`、`BusinessDetailHeader`、`BusinessStatusText`、`BusinessHelp`、`JgActionBar`、`JgApprovalTimeline`、`MoneyInput`、`YuanMoneyInput`、`EmptyBusinessState`。

### 2.4 唯一按钮尺寸、按钮分层与统一文案词典

- **唯一尺寸**：
  - 桌面端页头与筛选栏所有输入框、下拉框与按钮统一 **`size="medium"`（`32px`）**，相邻按钮高度差 `<= 2px`；紧凑标签/次级操作 `size="small"`（`24px`）。
  - 移动端主操作与交互控件触控高度 **`>= 44px`**。
- **按钮视觉层级**：
  - 每页页头至多 1 个实心 `theme="primary"` 主动作；筛选区「查询」使用 `theme="primary" variant="outline"`，「更多筛选 (N)」使用 `variant="outline"`，「重置」「列设置」使用 `variant="text"`。
  - 台账行末操作桌面端一律使用简洁蓝色文字链接，严禁每行堆叠实心按钮；危险动作使用 `theme="danger"`。
  - **禁用态透明化**：核心审批、出款、委托、归档与映射发布等禁用按钮一律接入 `JgActionButton` 并提供明确中文 `disabledReason`。
- **唯一标准文案词典**：
  - 筛选与表头：`查询`、`重置`、`更多筛选 (N)` / `收起筛选`、`列设置`、`导出当前筛选`。
  - 台账行操作：`查看详情`（待办队列用 `去办理`，审批单留存用 `查看原单` / `下载 PDF`）。
  - 表单与返回：`保存草稿`、`返回XX`。
  - **全站禁令**：严禁任何静态「刷新 / 刷新数据 / 刷新余额 / 刷新台账」按钮（仅报错反馈条保留「重试」，且极少数外部异步回查须显式声明 `ui-rules-ignore: async-status-poll`）。

### 2.5 原件连续预览与审批流程可视化

- **原件直出不折叠**：审批办理、结算确认与凭证查验场景中，有权查看的原件直接渲染在页面内，统一复用 [ContinuousPdfPreview.vue](../../../apps/web-admin/src/components/files/ContinuousPdfPreview.vue) 纵向连续滚动阅览。
- **七职责并签流程图**：全站审批进度统一复用 [ApprovalProgressPanel.vue](../../../apps/web-admin/src/components/ApprovalProgressPanel.vue) 与 [ApprovalTimeline.vue](../../../apps/web-admin/src/components/ApprovalTimeline.vue)（宽屏横排汇合、窄屏纵排分支、全员可催办、并签冻结申请金额）。

---

## 三、UX 规范（交互确认分级、防错与中文业务语言）

### 3.1 L0–L3 操作确认分级（严格区分于 `AGENTS.md` 验证分档 T1/T2/T3）

> **口径隔离声明**：下表 **L0–L3** 仅用于定义前端用户交互防误触确认级别；代码变更的测试与发布审查分档继续严格遵循仓库根目录 `AGENTS.md` 与 `docs/agents/development-loop.md` 定义的 **T1（资金与不可逆）/ T2（业务行为）/ T3（展示与文档）**。凡涉及 **L3** 动作的前后端改动，其工程验证分档一律归属 **T1**。

| 交互级别 | 确认形态 | 适用操作 |
| --- | --- | --- |
| **L0（直执无弹窗）** | 立即执行 | 查询、重置、切页签、保存草稿、复制单号、下载文件、增删空明细行 |
| **L1（轻气泡确认）** | `<t-popconfirm>` | 可逆或局部清理动作：撤回回草稿、删除草稿、删除明细行/附件/条款、结束临时填写、退出登录 |
| **L2（弹窗 + 必填原因）** | `SensitiveActionDialog`（免密码、必填原因，负向默认 `confirmTheme="danger"`） | 驳回 / 退回修改、撤销委托、停用公司主体/人员、强制下线设备、发布模板版式、作废发票/单据、放弃表外草稿 |
| **L3（弹窗 + 密码 + 核对卡）** | `SensitiveActionDialog`（必填登录密码 + 结构化 `facts` 金额/收款方核对卡） | 登记实付 / 合并实付、最终审批通过并入账（已签结算入账、历史费用入账）、冲红 / 期初更正、暂付转挂合同 / 转无合同费用、现金交接 / 接收、项目收口分润 / 暂分利润确认、敏感财务全量导出 |

### 3.2 信息密度、防错连续性与“去 AI 味”业务语言

- **台账一眼辨别**：列表与移动卡片直接呈现状态、业务编号、项目、收付款方/签约双方、金额口径、当前节点与操作；无权或缺失字段统一显示中性占位 `—`，严禁暴露 `null`/`undefined` 或裸数据库 ID。
- **队列与筛选记忆**：台账通过 `useUrlQuerySync` 保持队列、项目、关键词与页码；路由 `afterEach` 仅在真实路径变化（`to.path !== from.path`）时迁移焦点，杜绝搜索输入抢焦点；无权限跳转时统一给出明确警告提示。
- **未保存与 401 双重防丢**：核心录入表单与弹窗统一接入 `useUnsavedChangesGuard` 或 `useServerFormDraft`；会话过期触发原位解锁而非静默跳页。
- **去 AI 味中文红线**：标题直出内容，禁写空泛解释废话；同一事实不重复罗列；严禁暴露 `Forbidden`、`Invalid status transition`、`snapshot`、`workflow`、`forceSave`、`billItem`、`API`、`limit/offset` 等技术黑话。

---

## 四、核心页面清单（与当前仓库源码 100% 对齐）

以下列出各业务域现存真实路由页面组件（已彻底清除历史文档中的无效页面名）：

| 业务域 | 现存核心页面组件（`apps/web-admin/src/pages/`） |
| --- | --- |
| **工作台与审批** | `home/HomePage.vue`、`approval-center/ApprovalCenterPage.vue`、`approval-center/ApprovalDocumentsPage.vue`、`search/GlobalSearchPage.vue`、`delegations/DelegationListPage.vue` |
| **合同与模板** | `contracts/ContractListPage.vue`、`contracts/ContractWorkbenchPage.vue`、`contracts/ContractDetailPage.vue`、`contracts/ContractTakeoverPage.vue`、`contracts/SignedContractRecordPage.vue`、`contracts/ExternalContractCreatePage.vue`、`contracts/ExternalContractDetailPage.vue`、`contract-templates/LayoutTemplateManagementPage.vue`、`contract-templates/LayoutTemplateEditorPage.vue` |
| **结算与模板** | `settlements/SettlementListPage.vue`、`settlements/SignedSettlementLedgerPage.vue`、`settlements/SignedContractSettlementPage.vue`、`settlements/SettlementDetailPage.vue`、`settlements/HistoricalSettlementDraftPage.vue`、`settlement-templates/SettlementTemplateListPage.vue`、`settlement-templates/SettlementTemplateEditorPage.vue` |
| **付款与报销** | `payments/PaymentListPage.vue`、`payments/PaymentWorkbenchPage.vue`、`payments/PaymentDetailPage.vue`、`expense-claims/ExpenseClaimWorkbenchPage.vue`、`expense-claims/ExpenseClaimCreatePage.vue`、`expense-claims/ExpenseClaimDetailPage.vue` |
| **采购与暂付** | `spot-procurement/SpotProcurementWorkbenchPage.vue`、`spot-procurement/SpotProcurementDetailPage.vue`、`spot-procurement/SpotProcurementPaymentDetailPage.vue`、`general-procurement/GeneralProcurementWorkbenchPage.vue`、`general-procurement/GeneralProcurementDetailPage.vue`、`temporary-contract-advances/TemporaryContractAdvanceListPage.vue`、`temporary-contract-advances/TemporaryContractAdvanceDetailPage.vue` |
| **资金、清分与经营** | `funds/FundsWorkbenchPage.vue`、`funds/FundAccountsPage.vue`、`funds/FundAdvanceFormPage.vue`、`funds/FundAdvanceDetailPage.vue`、`funds/FundCashReturnFormPage.vue`、`funds/FundCashReturnDetailPage.vue`、`funds/NonOperatingIncomeFormPage.vue`、`funds/NonOperatingIncomeDetailPage.vue`、`funds/OfflinePaidBackfillCreatePage.vue`、`funds/OfflinePaidBackfillDetailPage.vue`、`funds/ExpenseClaimBatchPaymentPage.vue`、`fund-executions/FundExecutionWorkbenchPage.vue`、`fund-flow/FundFlowPage.vue`、`fund-movements/CompanyTransferPage.vue`、`fund-movements/FundMovementPage.vue`、`clearing/ClearingWorkbenchPage.vue`、`clearing/GlobalInvoiceWorkbenchPage.vue`、`corrections/FinancialCorrectionEntryPage.vue` |
| **项目与预留争议** | `projects/ProjectOperatingOverviewPage.vue`、`projects/ProjectOperatingTakeoverPage.vue`、`projects/ProjectRosterPage.vue`、`projects/HistoryExpensePage.vue`、`projects/ProjectExpenseApprovalDetailPage.vue`、`necessary-expense-reserves/NecessaryExpenseReserveWorkbenchPage.vue`、`project-fund-disputes/ProjectFundDisputeWorkbenchPage.vue` |
| **主数据、资料与系统** | `archives/ArchiveListPage.vue`、`business-parties/BusinessPartyListPage.vue`、`business-parties/BusinessPartyCreatePage.vue`、`business-parties/BusinessPartyEditorPage.vue`、`company-entities/CompanyEntityListPage.vue`、`organization/OrganizationManagementPage.vue`、`organization/EmployeeManagementPage.vue`、`audit/AuditLogPage.vue`、`settings/SettingsPage.vue`、`settings/HandwrittenSignaturePage.vue`、`login/LoginPage.vue`、`login/AuthPageShell.vue` |

---

## 五、自动化硬门禁与几何哨兵

所有前端改动必须通过以下静态、单元与浏览器几何门禁，禁止绕过或放宽：

1. **静态 UI 与业务语言硬门禁（`pnpm --filter @jiangkong/web-admin check:ui --strict-baseline`）**：
   - 脚本：[apps/web-admin/scripts/check-ui-rules.mjs](../../../apps/web-admin/scripts/check-ui-rules.mjs)，基线：[apps/web-admin/scripts/ui-rules-baseline.json](../../../apps/web-admin/scripts/ui-rules-baseline.json)（彻底废除永久文件白名单，仅保留 `design-tokens.css` 定义源豁免）。
   - **零容忍红线**：原生表单/表格/对话框控件、硬编码颜色、卡片 `hover-shadow`/`shadow`、硬编码阴影、`<11px` 字号、`>4px` 面板圆角、`.filter-field--keyword` 缺 `max-width` 设 `flex: 1`、静态/动态 `:style` 视觉属性、静态「刷新」按钮、自定义渐变、未授权 CSS `animation`、脱离动效 Token 的 `transition`、业务 `<t-drawer>`、原生 `window.confirm/prompt`、未定义 `--jg-*` Token、技术黑话。
   - **存量只减不增棘轮**：锁定 `hardcodedFontSize`、`hardcodedSpacing`、`legacyTokenAlias`（已清零）、`directTdVar`、`nonstandardBreakpoints`（已清零）、`deprecatedComponentImports`（已清零）与 `pagesMissingResponsiveSkeleton`；改造清理后运行 `node apps/web-admin/scripts/check-ui-rules.mjs --update-baseline` 单向收紧。
2. **Playwright 4 条运行时几何哨兵（[apps/web-admin/e2e/p0-browser-smoke.e2e.ts](../../../apps/web-admin/e2e/p0-browser-smoke.e2e.ts)）**：
   - 桌面端可见关键词搜索框 `.jg-filter-bar__keyword` 宽度 `<= 360px`；
   - 同排页头操作区 `.jg-page-header__actions` 可见按钮/链接高度差 `<= 2px`；
   - 整页无横向溢出（`document.documentElement.scrollWidth <= window.innerWidth`）；
   - 表格 `.jg-mono-code` 发生截断（`scrollWidth > clientWidth`）时必须具备非空 `title` 与 `text-overflow: ellipsis`。
3. **发布前必跑清单**：
   - `pnpm inspect:release-manifests`（10/10 全绿）
   - `pnpm --filter @jiangkong/web-admin typecheck && pnpm --filter @jiangkong/web-admin typecheck:e2e && pnpm --filter @jiangkong/web-admin lint && pnpm --filter @jiangkong/web-admin check:ui --strict-baseline && pnpm --filter @jiangkong/web-admin build && pnpm --filter @jiangkong/web-admin test`
