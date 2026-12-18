# 建工智管当前状态

## 2026-12-18 生产全量上线 `11a227941`（《项目资金计划表》阶段 0 + 阶段 1 核心闭环 MVP，迁移 `#411/#412`）

- **线上版本**：前后端 `11a227941a2b9760758c6e313c7ba3a7355987c3`（涵盖 `#849`–`#854` 共 6 个已合 PR，`main` 全量 CI `#50259163330` 与 Gitleaks `#50259163493` 双绿）；通过本地隔离 Linux x64 脱机不可变发布包 `jiangkong-release-prod-20261218-11a227941a2b.tar.gz`（`120,757,179` 字节，SHA256 `6c5b24e1bd96fd13ed7b81e61239dd12fa850b3a5091d2ce2502a74bdad286f2`，`16,963` 份文件，0 次生产机 `pnpm install`，API/Web 安装清单 `0` 差异）于 2026-12-18 17:17–17:19 CST 一次上线成功；运行时保持 Node `v22.24.0` LTS（`soffice` 就绪），数据库迁移基线 **`410` → `412`**（2 条向后兼容迁移与 5 份运行时最小权限脚本全部通过，0 active failed）。
- **核心交付**：
  1. **《项目资金计划表》核心闭环 MVP（`#854`，迁移 `#411`/`#412`）**：按单个项目周期（周/半月/月/自定义）打包已签合同付款，表内（我方公司）与表外（施工企业）同表分区展示不混算；严禁出纳建表守住职责分离；按角色实施三级余额脱敏与双口径测算；动态合并 5–7 岗并联审批每人签 1 次并原生升级 4 个实付数据库守卫函数；批后生成 1 份脱敏 A4 多页汇总审批单 PDF 并直通出纳/公共现金待付（表外分流施工企业待付）；PC 极简批量编制与 375px 手机审阅页全量上线；同步修复表外已签结算排序缺陷并放开表内合同直付与表外一次性撤回未付余额。
  2. **合同与金额体验小优化（`#850`–`#853`）**：新签表外/对上合同支持上传 Excel 清单与单价表附件；回填编辑金额输入框去掉千分位逗号并兼容标准千分位输入。详见回执 [2026-12-18-prod-11a227941-project-fund-plan-receipt.md](docs/progress/2026-12-18-prod-11a227941-project-fund-plan-receipt.md)。
- **备份与回滚点**：上线前全库本地 + 成都 COS 异机加密备 `/srv/jiangkong-backups/db/jiangkong-20261218-171830.dump`（`14M`）；运行目录快照 `/srv/jiangkong/.deploy-evidence.rHjlDSTx/previous-runtime/{api,web-admin}`（上一版 `9b1a19894`）。
- **上线验收**：全套 7 项服务与定时守护 `active`，`runtime health ok`，外网金丝雀 `/` 命中 `/assets/index-DBiMeezZ.js` `200`（带 `HSTS`/`X-Frame-Options`/`CSP-Report-Only`）、`/api/health` 与 `/api/health/readiness` `200`、5 项受保护接口（含新上线 `/api/project-fund-plans` 与 `/api/project-fund-plans/create-capability`）均 `401`、`/.env` `403`、同机 `/jxc/` `200`，API（`PID 749970`）重启后 `0` 告警；可用内存 `2.6Gi`、磁盘 `40%`（剩余 `35G`）。
- **下一步**：业务侧实测「统一付款办理 → 项目资金计划」建表、375px 手机审阅签字、脱敏 A4 汇总 PDF 与批后出纳实付闭环，并按试跑 1–2 周反馈规划阶段 2 体验增强；持续观察生产日志与次日 `07:30` 非 `root` 对账巡检；上一份回执见 [2026-12-18-prod-9b1a19894-finance-three-phases-receipt.md](docs/progress/2026-12-18-prod-9b1a19894-finance-three-phases-receipt.md)。
