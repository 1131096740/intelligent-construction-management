# 建工智管当前状态

## 2026-12-18 生产全量上线 `2b98ad2b2`（施工企业转我方极简重构 + CI Chromium 冷启动修复，无新迁移）

- **线上版本**：前后端 `2b98ad2b20468142683bed16e785d60e71329d8e`（涵盖 `#855`–`#857` 共 3 个已合 PR，`main` 全量 CI `#50279316041` 与 Gitleaks `#50279316202` 双绿）；通过本地隔离 Linux x64 脱机不可变发布包 `jiangkong-release-prod-20261218-2b98ad2b2046.tar.gz`（`120,763,221` 字节，SHA256 `13c3778cbf016e32b86b95c45d0824190768929140eaba635ed0fcc981cf0a67`，`16,963` 份文件，0 次生产机 `pnpm install`，API/Web 安装清单 `0` 差异）于 2026-12-18 19:11–19:12 CST 一次上线成功；运行时保持 Node `v22.24.0` LTS（`soffice` 就绪），数据库迁移基线保持 **`412`**（无新增迁移，5 份运行时最小权限脚本全部通过，0 active failed）。
- **核心交付**：
  1. **施工企业转我方极简重构（`#856`，无新迁移）**：去掉发票必填限制、自动识别最新结算口径并允许无结算预收入账；同步重构前端抽屉/弹窗与资金联动面板、回款纠偏及台账/谱系校验。
  2. **CI Chromium 冷启动配置修复（`#857`）**：允许受限环境变量配置共享 Chromium 冷启动与渲染超时。详见回执 [2026-12-18-prod-2b98ad2b2-simplify-upward-remittance-receipt.md](docs/progress/2026-12-18-prod-2b98ad2b2-simplify-upward-remittance-receipt.md)。
- **备份与回滚点**：上线前全库本地 + 成都 COS 异机加密备 `/srv/jiangkong-backups/db/jiangkong-20261218-191203.dump`（`14M`）；运行目录快照 `/srv/jiangkong/.deploy-evidence.MVfEHqCr/previous-runtime/{api,web-admin}`（上一版 `11a227941`）。
- **上线验收**：全套 7 项服务与定时守护 `active`，`runtime health ok`，外网金丝雀 `/` 命中新版 `/assets/index-CkKJQ5la.js` `200`（带 `HSTS`/`X-Frame-Options`/`CSP-Report-Only`）、`/api/health` 与 `/api/health/readiness` `200`、5 项受保护接口均 `401`、`/.env` `403`、同机 `/jxc/` `200`，API（`PID 779340`）重启后 `0` 告警；可用内存 `2.6Gi`、磁盘 `39%`（剩余 `35G`）。
- **下一步**：业务侧同步实测新版「施工企业转我方」无发票/无结算预收入账流程及「项目资金计划表」闭环，持续观察生产日志与次日 `07:30` 非 `root` 对账巡检；上一份回执见 [2026-12-18-prod-11a227941-project-fund-plan-receipt.md](docs/progress/2026-12-18-prod-11a227941-project-fund-plan-receipt.md)。
