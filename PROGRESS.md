# 建工智管当前状态

## 2026-12-11 生产全量上线 `2782f54b3`（0 新增迁移 · 整站品牌 Logo 统一为纯矢量立体建筑 SVG）

- **线上版本**：前后端 `2782f54b370aac0bc638783d57722187b7854f19`（`main` 全量 CI `48803189537` 13/13 全绿）；数据库迁移基线维持 **391**（`20261211150000_user_form_draft_box`，0 新增迁移）。
- **核心交付**：
  1. **整站品牌 Logo 统一（PR `#753`）**：[JgBrandMark.vue](apps/web-admin/src/components/JgBrandMark.vue) 替换为按原图精确提取的纯矢量立体三柱建筑 SVG（桌面展开/折叠侧栏、手机顶栏首页、登录/改密页同步生效），配色收口至 `--jg-color-brand-mark-dark` / `--jg-color-brand-mark-light`；
  2. **标签页纯矢量图标同步**：新增 [favicon.svg](apps/web-admin/public/favicon.svg) 与 `favicon-512.png` 双兜底挂载，并由单测锁定 `JgBrandMark.vue` 与 `favicon.svg` 几何一致。详见回执 [2026-12-11-prod-2782f54b3-brand-logo-svg-receipt.md](docs/progress/2026-12-11-prod-2782f54b3-brand-logo-svg-receipt.md)。
- **备份与回滚点**：上线前全库异机备 `/srv/jiangkong-backups/db/jiangkong-20261211-230653.dump`（`11,914,195` 字节，含 `.sha256` 与成都 COS `.offsite.json`）；运行目录回滚快照 `/srv/jiangkong/.deploy-evidence.8wkZFecx/previous-runtime/{api,web-admin}`（上一版 `639666994`）。
- **上线验收**：8 项核心服务与定时守护 `active`，`runtime health ok`，外网金丝雀 `/` 命中新入口 `/assets/index-CA55o0qs.js` `200`、`/favicon.svg` `200`（`image/svg+xml`）、`/api/health` 与 `/api/health/readiness` 均 `200`，未鉴权 `/api/contracts` 返回 `401`，API（`PID 2526425`）重启后 0 警告日志；可用内存 `2.8Gi`、磁盘占用 `41%`（剩余 `34G`）。
- **下一步**：刷新浏览器确认新纯矢量 Logo 呈现效果并持续观察全站日常使用反馈，关注次日 `2026-12-12 07:30 CST` 正式只读对账巡检；上一份已归档发版回执见 [2026-12-11-prod-639666994-onboarding-and-detail-doc-receipt.md](docs/progress/2026-12-11-prod-639666994-onboarding-and-detail-doc-receipt.md)。
