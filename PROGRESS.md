# 建工智管当前状态

## 2026-12-16 生产全量上线 `5c50a1019`（我方公司自营总包全链路 + 业主结算收款一步登记 + 实付更正退款 + 全站大白话化）

- **线上版本**：前后端 `5c50a10196719f53e36a4734d23afedf2f3a79bc`（涵盖 `#835`–`#844` 共 10 个已合 PR，`main` 全量 CI `#49835201933` 与 Gitleaks `#49835201911` 双绿）；通过本地隔离 Linux x64 脱机不可变发布包 `jiangkong-release-prod-20261216-5c50a1019671.tar.gz`（`119,777,454` 字节，SHA256 `e95ad6df6226f1df329da8a91f49c3b04ecfc5818b34bb04ff3e468d44789504`，`16,826` 份文件，0 次生产机 `pnpm install`，10 份清单 `0` 差异）于 2026-12-17 00:09–00:10 CST 一次上线成功；运行时保持 Node `v22.24.0` LTS（`soffice` 就绪），数据库迁移基线 **`402` → `406`**（4 条向后兼容迁移与 5 份运行时最小权限脚本全部通过，0 failed）。
- **核心交付**：
  1. **我方公司自营总包项目模式全链路（`#842`/`#843`/`#844`，迁移 `#406`）**：支持未配置空白项目一次性选择我方公司自营总包并绑定我方总包主体，内置数据库级自营防火墙、业主直收资金联动、业主主合同与总账闭环、全站精简界面与活规格同步。
  2. **业主结算收款一步登记与实付更正退款（`#840`/`#841`，迁移 `#404`/`#405`）**：新增「业主结算与收款」一步登记与经营控制对照页；补齐已入账实付更正/退款及历史合同接管已付更正链路。
  3. **对上收款链路、接管交互与全站大白话化（`#836`/`#837`/`#838`/`#839`，迁移 `#403`）**：打通对上历史接管/V2 合同及结算到施工企业转我方收款全链路，支持待确认表外合同事实追加留痕作废；全站台账去英文大白话化、原生一体横滚并统一「当前待办人」真实姓名展示。详见回执 [2026-12-16-prod-5c50a1019-self-operated-general-contractor-receipt.md](docs/progress/2026-12-16-prod-5c50a1019-self-operated-general-contractor-receipt.md)。
- **备份与回滚点**：上线前全库本地 + 成都 COS 异机加密备 `/srv/jiangkong-backups/db/jiangkong-20261217-001030.dump`；运行目录快照 `/srv/jiangkong/.deploy-evidence.yEefRyvZ/previous-runtime/{api,web-admin}`（上一版 `06aaae56b`）。
- **上线验收**：全套 7 项服务与定时守护 `active`，`runtime health ok`，外网金丝雀 `/` 命中 `/assets/index-DqqWWZvQ.js` `200`（带 `HSTS`/`X-Frame-Options`/`CSP-Report-Only`）、`/api/health` 与 `/api/health/readiness` `200`、`/api/contracts` / `/api/spot-procurements` / `/api/expense-claims` / `/api/outbound-loans` / `/api/bank-fees` 均 `401`、`/.env` `403`、同机 `/jxc/` `200`，API（`PID 140170`）重启后 `0` 告警；可用内存 `2.7Gi`、磁盘 `39%`（剩余 `35G`）；只读核验 `JGXM-007`（水务局运维项目）保持 `unconfigured`、既有 6 个外部项目（`JGXM-001`–`JGXM-006`）均准确回填 `external_construction_enterprise`。
- **下一步**：业务侧为 `JGXM-007`（水务局运维项目）直接绑定云南署舜开启我方公司自营总包，并实测业主结算收款一步登记与实付更正退款；持续观察生产日志与次日 `07:30` 非 `root` 对账巡检；上一份回执见 [2026-12-15-prod-06aaae56b-sitewide-tables-and-outbound-loans-receipt.md](docs/progress/2026-12-15-prod-06aaae56b-sitewide-tables-and-outbound-loans-receipt.md)。
