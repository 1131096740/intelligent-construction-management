# 建工智管当前状态

## 2026-12-21 生产上线 `fa46bbfc2`（2.6 Wave A~D 回归全量修复、资金计划迁移 `#413` 与全站审批单 PDF 统一）

- **线上版本**：前后端 `fa46bbfc23aea060d1573c743ca24a72948c2d75`（涵盖 PR `#883`–`#889`，`main` 全量 CI `#50782123483` 与 Gitleaks `#50782123551` 双绿）；通过本地隔离 Linux x64 脱机不可变发布包（`122,182,795` 字节，SHA256 `26996e2a...`，`17,010` 份文件，含原生 `sharp 0.35.5`，0 次生产机 `pnpm install`，全清单 `0` 差异）于 2026-12-21 19:10–19:11 CST 一次上线（`81s`）；运行时保持 Node `v22.24.0` LTS，数据库迁移基线升至 **`413`**（新增向后兼容迁移 `20261221010000_project_fund_plan_system_affiliate_contracts`，5 份运行时最小权限脚本全部通过）。
- **核心交付**：落地 Wave A~D 全部回归修复（系统健康体检恢复给董/总、敏感结算付款与银行凭证读权收回 9 岗、6 项 P0 止血、全站多端 `z-index` 层级穿帮与防截屏水印根治、侧栏与台账常用列回暖、宽表弹窗扩容、报表导出与审计日志修复、窄桌面顶栏与侧栏红点修复），零迁移救活 V2 零采审批单 PDF、统一全站审批单 PDF ACL 与顶底双入口（含审批中带水印），解耦零采办结与出纳实付，零采直付保留综合主管并补物资主管，打通混用直付/报销与个人通用备用金冲账，并同步项目资金计划正式台账（`#885`）与强制 CSP（`#887`）。详见回执 [2026-12-21-prod-fa46bbfc2-v2.6-wave-ad-release-receipt.md](docs/progress/2026-12-21-prod-fa46bbfc2-v2.6-wave-ad-release-receipt.md)。
- **备份与回滚点**：上线前全库本机 + 成都 COS 异机加密备 `/srv/jiangkong-backups/db/jiangkong-20261221-191057.dump`（`14M`，SHA256 `65e05403...`）；上一版运行快照 `/srv/jiangkong/.deploy-evidence.ZGOaORoC/previous-runtime/{api,web-admin}`（`c0cb082a6`，迁移 `#413` 为纯扩展向后兼容约束可安全回滚）。
- **上线验收**：7 项服务与定时守护 `active`，`runtime health ok`，`API PID 1850217`（`0` 告警），`sharp 0.35.5` 运行加载正常；外网金丝雀全绿（入口 `/assets/index-PXcNx6x8.js` `200`、健康与就绪 `200`、未鉴权 `401`、`/.env` `403`、`/jxc/` `200`、强制 CSP 响应头完好）；可用内存 `2.7Gi`，磁盘 `39%`。
- **下一步**：观察线上实际使用体验；继续推进《工程款对账单》整体排版优化与财务 Batch 1B/Batch 2 历史账收口（上份回执见 [2026-12-21-prod-c0cb082a6-mobile-keyboard-white-screen-release-receipt.md](docs/progress/2026-12-21-prod-c0cb082a6-mobile-keyboard-white-screen-release-receipt.md)）。
