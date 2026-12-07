# 建工智管当前状态

## 2026-12-07 生产上线 `4259d3cec`（360 迁移基线 + `#494` 短信全链路与超期催办生效）

- **线上版本**：`4259d3cec57e4667fc6b1028e0a24ea3555321eb`（`main` 全量 CI Run `47766315937` **13/13 全绿**；在 `c7d46fbc7` 360 基线之上新增 PR `#495` `#458` 阶段 2 下线付款工作台旧阶段分支、PR `#497` 关闭 `#494` 15 条纯文字短信模板/驳回全链路/每日 `09:30` 超期自动催办与审批中心高亮）。
- **生产发布与回执**：`jgzg-prod` 本次增量发布 0 数据库迁移，`_prisma_migrations` 维持 **360**（0 失败）；服务端 `/etc/jiangkong/api.env` 已启用 15 条腾讯云纯文字模板与每日 `09:30`（`24/72/144h` 三档封顶）超期催办，零密钥入仓。本次回执见 [2026-12-07-prod-4259d3cec-360-sms.md](docs/progress/2026-12-07-prod-4259d3cec-360-sms.md)，`#494` 本地 PG16 实库 T1 回执见 [2026-12-07-issue-494-sms-upgrade-t1-receipt.md](docs/progress/2026-12-07-issue-494-sms-upgrade-t1-receipt.md)。
- **备份与回滚点**：上线前快照 `20261207-150130`（`jiangkong-backup`）；旧前后端目录 `/srv/jiangkong/apps/.rollback-20261207-pre-4259d3cec/`，旧环境配置 `/etc/jiangkong/api.env.bak-20261207-pre-4259d3cec`（`0600 root:root`）。
- **上线验收**：`jiangkong-api` / `nginx` / `postgresql` 均为 `active`，`Nest application successfully started` 零报错，`/usr/local/bin/jiangkong-healthcheck` 返回 `runtime health ok`，`GET /health` 正常，`https://jgzg.site/` 返回 `HTTP/2 200`。
- **下一步**：
  1. 观察线上真实待办/驳回/次日 `09:30` 超期短信触达表现与真实岗位日常使用反馈；
  2. 推进在途需求 `#487`（费用报销交互与抽屉全屏化）；历史回执见 [2026-12-07-rollout-checklist-356-to-360.md](docs/progress/2026-12-07-rollout-checklist-356-to-360.md) 与 [2026-12-07-prod-5cb42196b-356.md](docs/progress/2026-12-07-prod-5cb42196b-356.md)。
