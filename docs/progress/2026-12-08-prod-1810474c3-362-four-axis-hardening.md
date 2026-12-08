# 2026-12-08 生产上线 `1810474c3`（362 迁移基线 + 四轴加固、提速、属性测试与无损瘦身）

- **线上版本**：`1810474c3471a296a53620d2b980400057507505`（`main`，合并总工单 `#510` 项下全部 11 个 `ready-for-agent` PR：`#524`–`#534`）。
- **核心上线内容**：
  1. **P0 资金与权限底线加固（PR `#524`–`#527`）**：补齐付款更正超额校验、付款更正/退款后经营投影金额守恒、严禁 `super_admin` 参与业务审批或委托、修复串行委托与代办自审拦截、加固私有文件 ACL 兜底与 `Prisma.Decimal` 金额精度。
  2. **P1 端到端提速（PR `#528`–`#531`）**：审批进度目录提升与缓存、首页待办 `/me/work-items` 并行化与请求去重、合同关联台账 `O(N)` 化、审批单 PDF 字体缓存 + 先合后单次水印 + A5 缩放二分查找 + 预览组件懒加载，以及第 **362 号纯增量查询索引迁移**（25 条幂等 `CREATE INDEX IF NOT EXISTS`）。
  3. **P2 属性测试防线（PR `#532`）**：引入 `fast-check` 建立 11 组确定性随机属性测试，覆盖资金精度、清算守恒、付款额度、审批权限与状态迁移不变量。
  4. **P3 无损代码瘦身（PR `#533`–`#534`）**：零引用核验清理 24 个死文件/孤立配置与 37 个零可达废弃前端页面/组件（累计净减 **17,192 行**），全站 940 路由清单保持 `0 阻塞`。
- **验证证据**：
  - `main` 全量 CI（Run `47908388891`）：**13/13 全绿**（含质量门禁、全站能力与入口清单、3 组真实 PostgreSQL 16 核心门禁与全部前后端单测/PBT）。
  - 同机隔离演练：使用上线前刚生成的备份 `db-20261208-103331.sql.gz` 还原至临时库 `jiangkong_rehearsal_362`，通过 `/etc/jiangkong/db-migration.env`（`DATABASE_MIGRATION_URL`）成功演练 `361 -> 362` 并验证 25 条索引后自动销毁临时库。
- **生产数据库迁移**：`_prisma_migrations` 升级至 **362 条**（`20261208020000_core_query_indexes`，0 失败 / 0 回滚），25 条高频查询索引在 `pg_indexes` 全部生效。
- **备份与回滚点**：
  - 上线前全库与文件备份：`20261208-103331`（`/usr/local/bin/jiangkong-backup`，`db-20261208-103331.sql.gz` 816K + `files-20261208-103331.tar.gz` 78K）。
  - 旧前后端运行目录回滚快照：`/srv/jiangkong/apps/.rollback-20261208-pre-1810474c3/`（含上一版本 `7f95e3a80` 完整运行目录；因 362 号为纯增量索引，应用层可随时秒级回退）。
- **上线验收**：
  - `jiangkong-api` / `nginx` / `postgresql` 与 3 个自动守护定时任务均为 `active`；`/usr/local/bin/jiangkong-healthcheck` 返回 `runtime health ok`；`Nest application successfully started` 零报错。
  - `https://jgzg.site/` 返回 `HTTP/2 200`；未鉴权访问 `GET /api/approval-forms`、`POST /api/approval-forms/batch-merge`、`GET /api/organization/directory`、`GET /api/me/work-items`、`GET /api/contracts` 均返回 `HTTP 401`。
  - 发布后磁盘占用 `51%`（剩余 `29G`），可用内存 `2.7Gi`，无遗留临时库。
