# 2026-12-07 生产上线 `ac1b8e7e4`（361 迁移基线 + 综合部综合员角色与人事调整生效）

- **线上版本**：`ac1b8e7e40ab69ec2478adc68412f865db4e941c`（`main`，合入 PR `#500` / `#501` / `#503` `#487` 全屏子页改造、PR `#502` 新增「综合部综合员」`comprehensive_staff` 角色与第 361 号迁移）。
- **验证证据**：
  - PR `#502` 全量 CI（Run `47786032182`）：**13/13 全绿**（含质量门禁、全站能力清单、3 组 PG16 核心实库与全部前后端单测）。
  - 本地隔离 PG16 与权限完整性 T1 验证回执：[2026-12-07-comprehensive-staff-role-t1-receipt.md](2026-12-07-comprehensive-staff-role-t1-receipt.md)。
- **生产数据库迁移**：`_prisma_migrations` 升级至 **361 条**（0 失败/0 回滚），新增第 361 号幂等迁移 `20261207160000_comprehensive_staff_position`，`"Position"` 已写入 `comprehensive_staff = 综合部综合员`。
- **线上人事与岗位调整最终状态**（全程记录 `PersonnelChange` 与 `AuditLog`，原会话已刷新）：
  - **曾颖**（`13278728182`）：新建财务部启用账号，授予公司级 + 6 个启用项目（`JGXM-001` ~ `JGXM-006`）`财务部成员/出纳` 岗位与花名册，首次登录强制改密。
  - **路雪娟**（`18295490698`）：调入综合部，撤销全部财务部成员/出纳权限，正式切换为公司级 + 6 个启用项目 `综合部综合员`（方案 B 权限，保留 6 个项目花名册）。
  - **张齐**（`18184832343`）：撤销 `JGXM-001` 残留物资部主管兼职，仅保留公司管理层 `副总经理`。
  - **杨东旭**（`13759403504`）：全公司唯一 `物资部主管`。
- **备份与回滚点**：
  - 人事调整前快照：`20261207-160356`；发版迁移前快照：`20261207-171333`（`jiangkong-backup`）。
  - 旧前后端运行目录快照：`/srv/jiangkong/apps/.rollback-20261207-pre-ac1b8e7e4/`。
- **上线验收**：
  - `jiangkong-api` / `nginx` / `postgresql` 均为 `active`；`/usr/local/bin/jiangkong-healthcheck` 返回 `runtime health ok`；`GET /health` 正常；`https://jgzg.site/` 返回 `HTTP/2 200`；`Nest application successfully started` 零报错；未鉴权接口 `/organization/directory` 与 `/business-parties/create-capability` 均返回 `401`。
  - 全库权限完整性核验：`blockingIssues = 0`、`warningIssues = 0`、`issues = []`。
