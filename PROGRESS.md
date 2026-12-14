# 建工智管当前状态

## 2026-12-14 生产全量上线 `e7a648ec6`（全站 6 表单「存稿并录下一笔」+ 资金账户读取异常修复）

- **线上版本**：前后端 `e7a648ec62d142b873cd363a095b41f3296849aa`（涵盖 PR `#777`、`#778`、`#791`、`#792`，`main` 全量 CI `#49233405519` 与 Gitleaks `#49233405584` 双绿）；通过脱机不可变 Linux x64 发布包 `jiangkong-release-prod-20261214-e7a648ec62d1.tar.gz`（Run `#49234445985`，0 次生产机 `pnpm install`，`70s` 一次成功）完成发版；运行时保持 Node `v22.24.0` LTS，数据库迁移基线保持 **394**（0 新增迁移）。
- **核心交付**：
  1. **全站 6 个草稿表单支持「存稿并录下一笔」**（`#791`）：线下已付补录、项目现金回流、垫资与借款、营业外收入、付款工作台、待补合同暂付款底部提交按钮旁统一新增「存稿并录下一笔」，存稿后原地切到新一笔空白单（资金类保留当前账户、付款/暂付款类保留当前项目，其余金额/日期/摘要/附件/密码全部清空防串单；空单不生废草稿、保存失败绝不丢数据）。
  2. **资金账户只读报错与误提示修复**（`#777` + `#792`）：彻底消除存在待复核余额更正时 `GET /fund-accounts` 触发只读事务行锁报错的问题，并修复资金账户读取失败时报销/批量付款页误弹期初未核对提示。详见回执 [2026-12-14-prod-e7a648ec6-draft-save-next-and-fund-fixes-receipt.md](docs/progress/2026-12-14-prod-e7a648ec6-draft-save-next-and-fund-fixes-receipt.md)。
- **备份与回滚点**：上线前全库本地 + 成都 COS 异机备 `/srv/jiangkong-backups/db/jiangkong-20261214-154517.dump`；运行目录快照 `/srv/jiangkong/.deploy-evidence.srAQvAYB/previous-runtime/{api,web-admin}`（上一版 `9c6e6f7f7`）。
- **上线验收**：全套服务与定时守护 `active`，`runtime health ok`，外网金丝雀 `/` 命中 `/assets/index-MINRWXtK.js` `200`（带 `CSP-Report-Only`）、`/api/health` 与 `/api/health/readiness` `200`、`/api/contracts` `401`、`/.env` `403`、同机 `/jxc/` `200`，API（`PID 3490618`）重启后 0 告警；可用内存 `2.7Gi`、磁盘 `39%`（剩余 `35G`）。
- **下一步**：业务侧实测「线下已付补录」及全站草稿表单的「存稿并录下一笔」连录体验；持续观察生产日志与次日 `07:30` 非 `root` 对账巡检；上一份回执见 [2026-12-14-prod-2a6f44dd6-parallel-approvals-diagram-timezone-receipt.md](docs/progress/2026-12-14-prod-2a6f44dd6-parallel-approvals-diagram-timezone-receipt.md)。
