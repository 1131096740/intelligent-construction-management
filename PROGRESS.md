# 建工智管当前状态

## 2026-12-08 生产上线 `be19e0e5f`（364 迁移基线 + 费用附件全屏直显 + Nginx `.mjs` 修复）

- **线上版本**：`be19e0e5fa9e1490aa79831c91cc58c3e2a891d0`（`main`，合入 `#536`–`#547`；`main` CI Run `48002631293` 13/13 全绿）。
- **数据库与核心发布**：经隔离副本 `jiangkong_rehearsal_364` 演练通过后，生产库 `jiangkong` 升级至 **364 条迁移**（新增 `#363` V2 合同归档复核表与 `#364` 综合部合同台账付款结算依据只读函数，0 失败 / 0 回滚）；同步上线费用附件选完自动上传、草稿/详情/审批页大图与 PDF.js 直显+全屏查看、项目经理与审批人看图权限、兼任 `super_admin` 明确中文拦截提示、V2 归档双控、综合部发起合同付款、旧小程序与历史 410 路由退场（Batch 1–4），并修复线上 Nginx `/etc/nginx/mime.types` 补齐 `.mjs` 映射。回执见 [2026-12-08-prod-be19e0e5f-364-expense-attachments.md](docs/progress/2026-12-08-prod-be19e0e5f-364-expense-attachments.md)。
- **备份与回滚点**：发版前全库与文件备份 `20261208-143927`（835K + 78K）；旧运行目录 `/srv/jiangkong/apps/.rollback-20261208-pre-be19e0e5f/`；Nginx 原配置 `/srv/jiangkong/.config-snapshots/mime.types.pre-be19e0e5f`。
- **上线验收**：`jiangkong-api` / `nginx` / `postgresql` 及 3 个守护定时任务均为 `active`，`Nest application successfully started` 零告警，`/usr/local/bin/jiangkong-healthcheck` 返回 `runtime health ok`，`https://jgzg.site/` 返回 `HTTP/2 200`，`pdf.worker-CLesOks4.mjs` 返回 `application/javascript`，5 组核心受控接口未鉴权均返回 `401`。
- **下一步**：
  1. 业务所有者按 4 步指引完成独立「系统管理员」账号拆号，将「杨济旭」保留为纯「董事长」岗位并实测报销单附件直显与审批退回；
  2. 历史上线回执归档见 [2026-12-08-prod-1810474c3-362-four-axis-hardening.md](docs/progress/2026-12-08-prod-1810474c3-362-four-axis-hardening.md)。
