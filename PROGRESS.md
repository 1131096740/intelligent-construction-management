# 建工智管当前状态

## 2026-12-08 生产上线 `c7f4fd5a2`（365 迁移基线 + 余额核对更正修复 + 本公司基本户统筹付款）

- **线上版本**：`c7f4fd5a24c55d88e55f469f67d8e01953be657d`（`main`，合入 PR `#550`；GitHub CI 13/13 全绿）。
- **数据库与核心发布**：经同机隔离库 `jiangkong_rehearsal_365` 演练通过后，生产库 `jiangkong` 升级至 **365 条迁移**（新增 `#365` 同公司基本户统筹余额守恒函数更新，0 失败 / 0 回滚）；同步修复「余额核对更正」报 `资金更正审批轮次授权不可用` 的线上判定 Bug，并支持本公司基本户内「待核对 / 公司日常」余额直接用于本公司任意项目的费用报销、零星费用与零星采购付款（继续严禁跨项目挪用其他项目专款及跨公司未核验代付）。回执见 [2026-12-08-prod-c7f4fd5a2-365-fund-correction-and-basic-pool.md](docs/progress/2026-12-08-prod-c7f4fd5a2-365-fund-correction-and-basic-pool.md)。
- **备份与回滚点**：发版前全库与文件备份 `20261208-150922`（837K + 78K）；旧运行目录 `/srv/jiangkong/apps/.rollback-20261208-pre-c7f4fd5a2/`（含上一版 `be19e0e5f`，与 365 增量函数兼容，可秒级回退）。
- **上线验收**：`jiangkong-api` / `nginx` / `postgresql` 及 3 个守护定时任务均为 `active`，5 秒启动就绪零告警，`LIVE_RUNTIME_ROUND_MODE=legacy`，`https://jgzg.site/` 返回 `200`，5 组核心受控接口未鉴权均返回 `401`，磁盘占用 `52%`（剩余 `28G`）。
- **下一步**：
  1. 财务强刷页面后可直接使用云南署舜建筑有限公司账上 ¥4,132.78（2026-12-07）为本公司项目零星费用/报销登记实付，并按需使用「核对更正余额」；
  2. 历史上线回执归档见 [2026-12-08-prod-be19e0e5f-364-expense-attachments.md](docs/progress/2026-12-08-prod-be19e0e5f-364-expense-attachments.md) 与 [2026-12-08-prod-1810474c3-362-four-axis-hardening.md](docs/progress/2026-12-08-prod-1810474c3-362-four-axis-hardening.md)。
