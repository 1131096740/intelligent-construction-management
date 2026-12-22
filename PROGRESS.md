# 建工智管当前状态

## 2026-12-22 生产上线 `d66934e82`（全站「其他合同/直接付款合同」统一收口、施工企业生效日调早与审批单 PDF 权限加固）

- **线上版本**：前后端 `d66934e8222220b3ab79575b790faaad9df1684d`（涵盖 PR `#890`–`#893`，`main` 全量 CI `#51021311399` 与 Gitleaks `#51021311147` 双绿）；通过本地隔离 Linux x64 脱机不可变发布包（`122,783,361` 字节，SHA256 `7f99a447...`，`17,199` 份文件，含原生 `sharp 0.35.5`，0 次生产机 `pnpm install`，全清单 `0` 差异）于 2026-12-22 17:49–17:50 CST 一次上线（`108s`）；运行时保持 Node `v22.24.0` LTS，数据库迁移基线升至 **`415`**（新增 2 项向后兼容迁移 `#414` 与 `#415`，5 份运行时最小权限脚本全部通过）。
- **核心交付**：统一收口全站表内/表外 6 类合同（含「其他合同」走结算、「直接付款合同」不结算直付）与对上 5 类合同（补齐对上补录 `contractType`、禁直付），打通「其他合同」已签结算、累计结算付款、合同预付款、历史接管历史已结算及 `other_project_cost` 归类，双层封堵直付误进结算与其他合同误走完工确认；支持项目施工企业生效日向前调早（`#892`）；封堵审批单 PDF 越权绕过、敏感读权升级 10 岗与全站 PDF 预览诊断（`#891`）。详见回执 [2026-12-22-prod-d66934e82-other-contract-and-acl-release-receipt.md](docs/progress/2026-12-22-prod-d66934e82-other-contract-and-acl-release-receipt.md)。
- **备份与回滚点**：上线前全库本机 + 成都 COS 异机加密备 `/srv/jiangkong-backups/db/jiangkong-20261222-175029.dump`（SHA256 `622d7cd2...`）；上一版运行快照 `/srv/jiangkong/.deploy-evidence.EfW3emn2/previous-runtime/{api,web-admin}`（`fa46bbfc2`，迁移 `#414`/`#415` 均为向后兼容扩展可安全回滚）。
- **上线验收**：7 项服务与定时守护 `active`，`runtime health ok`，`API PID 2186813`（`0` 告警），`sharp 0.35.5` 运行加载正常；外网金丝雀全绿（入口 `/assets/index-C-tFC1O7.js` `200`、健康与就绪 `200`、未鉴权 `401`、`/.env` `403`、`/jxc/` `200`、强制 CSP 响应头完好）；可用内存 `2.6Gi`，磁盘 `39%`。
- **下一步**：观察线上「其他合同 / 直接付款合同」全流程及施工企业生效日调早的真实使用反馈；继续推进《工程款对账单》整体排版优化与财务历史账收口（上份回执见 [2026-12-21-prod-fa46bbfc2-v2.6-wave-ad-release-receipt.md](docs/progress/2026-12-21-prod-fa46bbfc2-v2.6-wave-ad-release-receipt.md)）。
