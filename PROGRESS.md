# 建工智管当前状态

## 2026-12-14 生产全量上线 `9a4c7ea68`（资金域三大核心能力 `#779/#783/#787` + 统一待办与公司互转 V2）

- **线上版本**：前后端 `9a4c7ea6822929209ba799534f4c75dc00934ae1`（涵盖 Epic `#779`/`#783`/`#787` 全部 9 项子交付与 `#796`/`#798`/`#799`/`#801`/`#803`，`main` 全量 CI `#49307135004` 与 Gitleaks `#49307135011` 双绿）；通过脱机不可变 Linux x64 发布包 `jiangkong-release-prod-20261214-9a4c7ea68229.tar.gz`（Run `#49313699210`，0 次生产机 `pnpm install`，`69s` 一次成功）完成发版；运行时保持 Node `v22.24.0` LTS，数据库迁移基线由 `394` 平滑升级至 **`398`**（一次性应用 `#395`–`#398`）。
- **核心交付**：
  1. **对上合同收款联动余额 + 明细账标准 Excel（`.xlsx`）导出**（Epic `#779` / 迁移 `#395`）：取消转我方待确认中间态改为财务核实一步直生效并同事务增加公司对公户余额与项目可用来源批次，原单更正支持净差额/换公司双锁/跨余额核对护栏，资金明细账全面升级后端 `exceljs` 标准 `.xlsx` 导出。
  2. **垫资全额录借入 + 出资方跨项目滚动归还补录**（Epic `#783` / 迁移 `#396`）：新增已归还本金补录全屏页与出资方 FIFO 滚动抵扣引擎（支持外部历史渠道、第三方代收与超还顺延），待归还本金页升级按出资方汇总视图并接入统一待办。
  3. **公司对公户银行手续费与独立银行扣费记账**（Epic `#787` / 迁移 `#398`）：5 条对公户出款链路新增选填随单手续费（含公司互转 V2 迁移 `#397`、`#796` 与统一待办红点 `#798`）+ 独立登记银行扣费全屏页，明细账单独成行并统一接入 `.xlsx` 导出。详见回执 [2026-12-14-prod-9a4c7ea68-funds-three-epics-and-unified-todo-receipt.md](docs/progress/2026-12-14-prod-9a4c7ea68-funds-three-epics-and-unified-todo-receipt.md)。
- **备份与回滚点**：上线前全库本地 + 成都 COS 异机备 `/srv/jiangkong-backups/db/jiangkong-20261214-231025.dump`；运行目录快照 `/srv/jiangkong/.deploy-evidence.6y7n7aVP/previous-runtime/{api,web-admin}`（上一版 `e7a648ec6`）。
- **上线验收**：全套 7 项服务与定时守护 `active`，`runtime health ok`，外网金丝雀 `/` 命中 `/assets/index-Di23L1wI.js` `200`（带 `CSP-Report-Only`）、`/api/health` 与 `/api/health/readiness` `200`、`/api/contracts` / `/api/bank-fees` / `/api/principal-repayment-backfills` / `/api/fund-account-ledger/export.xlsx` 均 `401`、`/.env` `403`、同机 `/jxc/` `200`，API（`PID 3601046`）重启后 `0` 告警；可用内存 `2.7Gi`、磁盘 `39%`（剩余 `35G`）。
- **下一步**：业务侧实测对上收款自动联动余额、明细账 `.xlsx` 导出、出资方滚动归还补录与对公户银行手续费；持续观察生产日志与次日 `07:30` 非 `root` 对账巡检；上一份回执见 [2026-12-14-prod-e7a648ec6-draft-save-next-and-fund-fixes-receipt.md](docs/progress/2026-12-14-prod-e7a648ec6-draft-save-next-and-fund-fixes-receipt.md)。
