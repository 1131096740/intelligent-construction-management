# 建工智管当前状态

## 2026-12-21 生产上线 `c0cb082a6`（修复手机端审批填写原因弹软键盘白屏及弹窗/聚焦缺陷）

- **线上版本**：前后端 `c0cb082a623abfc900928d87776615f4d9e84734`（涵盖 PR `#881`，`main` 全量 CI `#50743946178`、Gitleaks `#50743946352` 与依赖审计 `#50744510249` 三绿）；通过本地隔离 Linux x64 脱机不可变发布包（`122,094,350` 字节，SHA256 `29c1bfbf...`，`17,000` 份文件，含原生 `sharp 0.35.5`，0 次生产机 `pnpm install`，全清单 `0` 差异）于 2026-12-21 14:56–14:57 CST 一次上线（`86s`）；运行时保持 Node `v22.24.0` LTS，数据库迁移基线保持 **`412`**（零新增迁移，5 份运行时最小权限脚本全部通过）。
- **核心交付**：彻底修复手机端审批填写原因弹软键盘触发全屏白屏的 P0 缺陷（修正 `JgMobileStickyActionBar` / `BatchSelectionActionBar` 作用域 `:global(...)` 误编译为裸 `html[data-keyboard=open]{display:none}`），为 `SensitiveActionDialog` 补齐 `attach="body"` 防全屏页遮挡，修复付款/合同详情页手机快捷栏驳回聚焦滚动竞态，并新增全站 `:global(...)` 编译防回归单测。详见回执 [2026-12-21-prod-c0cb082a6-mobile-keyboard-white-screen-release-receipt.md](docs/progress/2026-12-21-prod-c0cb082a6-mobile-keyboard-white-screen-release-receipt.md)。
- **备份与回滚点**：上线前全库本机 + 成都 COS 异机加密备 `/srv/jiangkong-backups/db/jiangkong-20261221-145719.dump`（`14M`，SHA256 `aa20f4fd...`）；上一版运行快照 `/srv/jiangkong/.deploy-evidence.LFxMwMRg/previous-runtime/{api,web-admin}`（`0866be26b`，零表结构变更可安全回滚）。
- **上线验收**：7 项服务与定时守护 `active`，`runtime health ok`，`API PID 1784381`（`0` 告警），`sharp 0.35.5` 运行加载正常；外网金丝雀全绿（入口 `/assets/index-DeMEcvRz.js` `200`、线上 `JgMobileStickyActionBar-BqAU-0O7-r2.css` 与 `BatchSelectionActionBar-Dp5DXBWQ-r2.css` 零裸 `html[data-keyboard=open]` 规则、健康与就绪 `200`、未鉴权 `401`、`/.env` `403`、`/jxc/` `200`），可用内存 `2.6Gi`，磁盘 `39%`。
- **下一步**：新开窗口 `/grill-me` 专项优化《工程款对账单》整体排版；继续跟进财务 Batch 1B/Batch 2 历史账收口（上份回执见 [2026-12-21-prod-0866be26b-v2.6-stability-release-receipt.md](docs/progress/2026-12-21-prod-0866be26b-v2.6-stability-release-receipt.md)）。
