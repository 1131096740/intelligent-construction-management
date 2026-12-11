# 建工智管当前状态

## 2026-12-11 生产全量上线 `639666994`（0 新增迁移 · 员工管理入职申请去重与审批单移入员工详情）

- **线上版本**：前后端 `639666994d2044177301efb179a23957498a0441`（`main` 全量 CI `48797594807` 13/13 全绿）；数据库迁移基线维持 **391**（`20261211150000_user_form_draft_box`，0 新增迁移）。
- **核心交付**：
  1. **员工管理顶部去重（PR `#750`）**：入职申请列表（`GET /employee-onboarding/applications`）不再混入已开通（`approved`）历史记录，顶部入职申请卡片在无未办结申请时完全隐藏不占位；
  2. **入职审批单移入员工详情（PR `#750` / `#751`）**：员工任职履历接口（`GET /organization/users/:userId/employment`）附带已批准的自助入职申请信息，「员工详情」新增「入职审批单」在线预览与 PDF 下载区块，并同步全站动作清单 `web-page-actions.json`。详见回执 [2026-12-11-prod-639666994-onboarding-and-detail-doc-receipt.md](docs/progress/2026-12-11-prod-639666994-onboarding-and-detail-doc-receipt.md)。
- **备份与回滚点**：上线前全库异机备 `/srv/jiangkong-backups/db/jiangkong-20261211-221222.dump`（`11,913,907` 字节，含 `.sha256` 与成都 COS `.offsite.json`）；运行目录回滚快照 `/srv/jiangkong/.deploy-evidence.bDJBKAtt/previous-runtime/{api,web-admin}`（上一版 `cce95c5d9`）。
- **上线验收**：8 项核心服务与定时守护 `active`，`runtime health ok`，外网金丝雀 `/` 命中新入口 `/assets/index-DsnJkJso.js` `200`、`/api/health` 与 `/api/health/readiness` 均 `200`，未鉴权 `/api/contracts` 与 `/api/employee-onboarding/applications` 返回 `401`，API（`PID 2511132`）重启后 0 警告日志；可用内存 `2.8Gi`、磁盘占用 `40%`（剩余 `34G`）。
- **下一步**：观察员工管理与全站日常业务使用反馈，并关注次日 `2026-12-12 07:30 CST` 正式只读对账巡检；上一份已归档发版回执见 [2026-12-11-prod-cce95c5d9-ui-ux-full-release-receipt.md](docs/progress/2026-12-11-prod-cce95c5d9-ui-ux-full-release-receipt.md)。
