# 建工智管当前状态

## 2026-12-08 生产上线 `1810474c3`（362 迁移基线 + 四轴加固、提速、PBT 与无损瘦身）

- **线上版本**：`1810474c3471a296a53620d2b980400057507505`（`main`，合入 `#510` 项下 11 个 PR `#524`–`#534`；`main` CI Run `47908388891` 13/13 全绿）。
- **数据库与核心发布**：隔离副本演练通过后，生产库 `jiangkong` 升级至 **362 条迁移**（新增第 362 号纯增量迁移 `20261208020000_core_query_indexes`，25 条高频查询索引生效，0 失败 / 0 回滚）；同步生效付款更正/经营投影守恒、`super_admin` 审批隔离、私有文件 ACL 加固、首页待办与批量合并审批单 PDF 提速、11 组 `fast-check` 属性测试及 17,192 行零可达死代码清理。回执见 [2026-12-08-prod-1810474c3-362-four-axis-hardening.md](docs/progress/2026-12-08-prod-1810474c3-362-four-axis-hardening.md)。
- **备份与回滚点**：发版前全库与文件备份 `20261208-103331`；旧运行目录 `/srv/jiangkong/apps/.rollback-20261208-pre-1810474c3/`（兼容 362 索引结构，可秒级回退）。
- **上线验收**：`jiangkong-api` / `nginx` / `postgresql` 均为 `active`，`Nest application successfully started` 零报错，`/usr/local/bin/jiangkong-healthcheck` 返回 `runtime health ok`，`https://jgzg.site/` 返回 `HTTP/2 200`，5 组核心受控接口未鉴权均返回 `401`。
- **下一步**：
  1. 与所有者讨论并拍板 `#515`（已签合同变更与新版 `signed-archive` 业务口径）和 `#523`（410 历史退场路由与旧微信小程序目录退场前生产日志核查）；
  2. 历史上线回执归档见 [2026-12-07-prod-7f95e3a80-approval-flow-pdf-v3.md](docs/progress/2026-12-07-prod-7f95e3a80-approval-flow-pdf-v3.md) 与 [2026-12-07-prod-ac1b8e7e4-361-comprehensive-staff.md](docs/progress/2026-12-07-prod-ac1b8e7e4-361-comprehensive-staff.md)。
