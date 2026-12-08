# 2026-12-08 生产上线 `be19e0e5f`（364 迁移基线 + 费用附件自动上传全屏直显 + Nginx `.mjs` 修复）

- **线上版本**：`be19e0e5fa9e1490aa79831c91cc58c3e2a891d0`（`main`，相对上一生产基线 `1810474c3` 累计合入 PR `#536`–`#547`）。
- **核心上线内容**：
  1. **费用报销附件选完自动上传与全屏直显（PR `#545`）**：
     - 消除选完文件后 TDesign 等待时钟图标与二次手动点击，上传中或失败附件未处理时拦住提交审批。
     - 草稿页、费用详情主屏与「办理费用审批」页均直接铺开展示费用事由、费用明细、图片原图与 PDF.js 逐页渲染内容，配备一键「全屏查看」（缩放/旋转/翻页）与「下载原件」。
     - 后端放开未移除费用附件图片（JPG/PNG/WEBP/GIF）受控在线预览（短时票据 + 审计留痕），补齐项目经理与当前/冻结审批候选人看图权限。
     - 兼任全局 `super_admin` 的账号不再误显可点「办理审批」按钮，前后端统一给出清晰中文提示，保持技术管理与业务审批权限分离底线。
  2. **同步落地的 `main` 业务与清理更新（PR `#536`–`#544`、`#546`–`#547`）**：
     - `#539` V2 合同归档双控复核（第 363 号迁移 `20261208113000_contract_v2_archive_review`）；
     - `#540` 综合部主管/综合员与项目经理从合同台账发起付款（第 364 号迁移 `20261208120000_signed_settlement_payment_basis_comprehensive_roles`）；
     - `#538` 零星费用付款与期初余额填写体验修复；`#541`–`#544`、`#546` 旧微信小程序与历史 410 路由退场（Batch 1–4）；`#547` 对齐 `task10-custom-net-body.http.spec.ts` 测试超时为 30s。
  3. **生产 Nginx `.mjs` 媒体类型修复**：
     - 在 `/etc/nginx/mime.types` 补齐 `application/javascript js mjs;`，通过 `nginx -t` 并平滑重载，修复 `pdf.worker-*.mjs` 被返回为 `application/octet-stream` 导致浏览器拦阻 PDF.js 渲染的问题。
- **验证证据**：
  - `main` 全量 CI（Run `48002631293`）：**13/13 全绿**（含质量门禁、全站 881 路由能力清单、P0 Playwright 浏览器冒烟、3 组真实 PostgreSQL 16 核心门禁与全部前后端单测）。
  - 同机隔离演练：使用上线前备份 `db-20261208-143927.sql.gz` 还原至临时库 `jiangkong_rehearsal_364`，成功演练 `362 -> 364`（0 失败 / 0 回滚），核验 `jiangkong_runtime` 与 `jiangkong_backup_reader` 对 `ContractV2ArchiveReview` 权限均为 `true`，随后自动销毁临时库。
- **生产数据库迁移**：`_prisma_migrations` 升级至 **364 条**（终端迁移 `20261208120000_signed_settlement_payment_basis_comprehensive_roles`，0 失败 / 0 回滚）。
- **备份与回滚点**：
  - 发布前全库与文件快照：`20261208-143927`（`db-20261208-143927.sql.gz` 835K + `files-20261208-143927.tar.gz` 78K）。
  - 旧前后端运行目录快照：`/srv/jiangkong/apps/.rollback-20261208-pre-be19e0e5f/`（含旧 API `1810474c3` 与旧 Web `8f0a3fca6`，与 364 增量结构兼容，可秒级回退）。
  - Nginx 原配置备份：`/srv/jiangkong/.config-snapshots/mime.types.pre-be19e0e5f`。
- **上线验收**：
  - `jiangkong-api` / `nginx` / `postgresql` 及 3 个守护定时任务均为 `active`；7 秒内健康就绪，`/usr/local/bin/jiangkong-healthcheck` 返回 `runtime health ok`，`journalctl -u jiangkong-api -p warning` 零告警。
  - `https://jgzg.site/` 返回 `HTTP/2 200`；`https://jgzg.site/assets/pdf.worker-CLesOks4.mjs` 返回 `HTTP/2 200` + `content-type: application/javascript`；5 组核心受控接口未鉴权均返回 `HTTP 401`。
  - 发布后磁盘占用 `51%`（剩余 `28G`），可用内存 `2.7Gi`，无遗留演练临时库。
