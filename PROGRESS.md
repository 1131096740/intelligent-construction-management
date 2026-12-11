# 建工智管当前状态

## 2026-12-11 生产全量上线 `cce95c5d9`（迁移 390 → 391 · 全站 UI/UX 阶段二/三收官 + 统一表单草稿箱）

- **线上版本**：前后端 `cce95c5d9b64925297bae43555370d97eab6cd68`（`main` 全量 CI `48776382976` 全绿）；数据库迁移基线 **391**（`20261211150000_user_form_draft_box`，由 390 经隔离库 `jiangkong_rehearsal_cce95c5d` 演练 20 秒全绿后平滑升级）。
- **核心交付**：
  1. **全站 UI/UX 阶段二 P1 统一与门禁锁死（PR `#746`）**：核心主链路/财务/采购全部迁入 V3 台账与统一按钮词典、清理重复侧栏与 21 条无标题路由、`ProjectOperatingOverviewPage`（40 原生控件清零出白名单）与 `ExpenseClaimDetailPage` 渐进拆解、`check:ui` 棘轮硬门禁与 4 条 Playwright 几何哨兵；
  2. **全站 UI/UX 阶段三 P2 收官与旧轨退役（PR `#748`）**：401 登录过期原位解锁保表单、15 处高危表单未保存守卫、顶部切页进度条与分级报错、关键禁用按钮原因透明化、移动端 3 级深化、11 个旧轨组件 / 294 旧 Token 别名 / 78 非标断点全部归零、`<JgBrandMark>` 统一与设计规范文档重写；
  3. **统一服务端表单草稿箱（PR `#747` / 迁移 `#391`）**：新增 `UserFormDraft` / `UserFormDraftAttachment` 两表及最小权限授权（零修改既有账务表），支持跨设备安全暂存与恢复表单草稿。详见回执 [2026-12-11-prod-cce95c5d9-ui-ux-full-release-receipt.md](docs/progress/2026-12-11-prod-cce95c5d9-ui-ux-full-release-receipt.md)。
- **备份与回滚点**：上线前全库异机备 `/srv/jiangkong-backups/db/jiangkong-20261211-205548.dump`（`11,899,538` 字节，含 `.sha256` 与成都 COS `.offsite.json`）；运行目录回滚快照 `/srv/jiangkong/.deploy-evidence.8jUOOT09/previous-runtime/{api,web-admin}`（上一版 `70339a8af`）。
- **上线验收**：8 项核心服务与定时守护 `active`，`runtime health ok`，外网金丝雀 `/`（`<title>建工智管</title>`，`/assets/index-CiqUcmri.js`）、`/api/health`、`/api/health/readiness` 均 `200`，未鉴权 `/api/contracts` 与 `/api/user-form-drafts` 返回 `401`，缺失资源 `404` 无 `immutable`，API（`PID 2488412`）重启后 0 警告日志；可用内存 `2.8Gi`、磁盘占用 `40%`（剩余 `35G`）。
- **下一步**：观察合同/结算/付款/报销/项目总览真实使用体验、401 原位重登与跨端表单草稿箱反馈，并关注次日 `2026-12-12 07:30 CST` 正式只读对账巡检；上一份已归档发版回执见 [2026-12-11-prod-70339a8af-ui-p0-and-outbox-reconciliation-receipt.md](docs/progress/2026-12-11-prod-70339a8af-ui-p0-and-outbox-reconciliation-receipt.md)。
