# 2026-12-14 生产全量上线（全站统一审批流程图 + 全业务并联审批 + 北京时间修正 + 表格吸底滚动条修复）验收回执

- **上线时间**：2026-12-14 12:41 – 12:43 CST（获业务所有者明确确认「确认发布到生产」后执行）
- **目标主机**：腾讯云轻量 `jgzg-prod`（`https://jgzg.site`，Ubuntu 24.04 x86_64，3.6GiB RAM / 59GiB SSD）
- **版本演进**：`482c56a1f`（网络安全大升级 1/2A + 锁屏动效） → `2a6f44dd6195e40455096d98d998a4fb66d0db8f`
- **运行时环境**：Node.js `v22.24.0` LTS（无变更）
- **数据库迁移基线**：保持 **`394`**（本次 0 新增迁移，运行时权限脚本复核无差异）
- **发布方式**：使用 GitHub Actions 脱机构建的不可变 Linux x64 发布包 `jiangkong-release-prod-20261214-2a6f44dd6195.tar.gz`（Run `#49210097973`，`116,994,212` 字节，SHA256 `0befa96b59ad2a2c897bc6890fdff48181fe67d5524ab8efb4e0a8bef93ae70c`），全量 10 份阶段/快照/安装清单元数据核验 `0` 差异，生产机全程 0 次 `pnpm install`（`75s` 一次成功）。

## 1. 涵盖的已合并 PR 清单（`main` 全量 CI `#49208865487` 与 Gitleaks `#49208865527` 双绿）

| 序号 | PR | 合并 SHA | 核心改动 |
| --- | --- | --- | --- |
| 1 | `#773` | `730706994` | 全站审批流统一默认展示可视化流程图（升级 `ApprovalProgressPanel.vue` 并补齐表外合同/待补合同暂付款/综合采购/公司互转/资金执行/垫资额度 6 个页面）；表外/对上合同升级为并联审批（在途旧单 100% 兼容，缺业主主合同或超额风险确认按所有者拍板仅在董事长/总经理节点勾选）；全站前后端展示时间统一固定北京时间（`Asia/Shanghai` / UTC+8） |
| 2 | `#774` | `5fbd522c9` | 零星材料采购日期格式化改用 `@jiangkong/shared-domain` 的 `chinaDateOnly`，同步更新 `web-api-wrappers.json` 与 `web-page-actions.json` 发布清单 |
| 3 | `#775` | `2a6f44dd6` | 剩余 4 类旧串联业务模块全面升级并联审批（普通合同付款申请 6 岗、待补合同暂付款 4 岗 + 转无合同费用特批 2 岗、项目支出审批 4 岗、项目垫资额度 2 岗，保留全部在途旧单串联兼容；停用的旧线上结算保留只读历史不升级）；修复 `AdminLayout.vue` 持久 `translateZ(0)` 导致 TDesign 表格横向吸底滚动条浮在数据行中间的全站问题 |

## 2. 备份与回滚锚点（实机已核验）

- **上线前全库本地 + 成都 COS 异机加密备份**：`/srv/jiangkong-backups/db/jiangkong-20261214-124219.dump`（由发版脚本自动校验本地与异机落盘）
- **上一版运行态快照**：`/srv/jiangkong/.deploy-evidence.LYcK7bF1/previous-runtime/{api,web-admin}`（上一版 `482c56a1f`）
- **历史发布源留存**：`/srv/jiangkong/releases/` 自动保留最近 3 份（`2a6f44dd6`、`482c56a1f`、`f44b73fc9`），自动清理更旧的 `2782f54b3`

## 3. 验收证据

- **外网金丝雀**：
  - `GET https://jgzg.site/` → `HTTP/2 200`，命中新版 `/assets/index-DRLgpfF2.js`（`200`），`Content-Security-Policy-Report-Only`、`Strict-Transport-Security` 与 `X-Frame-Options: DENY` 响应头完好
  - `GET https://jgzg.site/api/health` → `200`（`{"status":"ok","service":"jiangkong-api"}`）
  - `GET https://jgzg.site/api/health/readiness` → `200`（`{"status":"ready","service":"jiangkong-api","checks":{"database":"ok"}}`）
  - `GET https://jgzg.site/api/contracts` → `401`
  - `GET https://jgzg.site/.env` → `403`
  - `GET https://jgzg.site/jxc/` → `200`（独立 `X-Frame-Options: SAMEORIGIN` 与独立 `Content-Security-Policy` 未受污染）
- **生产内部状态**：
  - 核心服务与定时守护（`jiangkong-api`、`nginx`、`postgresql`、`jiangkong-healthcheck.timer`、`jiangkong-db-backup-monitor.timer`、`jiangkong-daily-reconciliation.timer`、`certbot.timer`）全部 `active`
  - `sudo /usr/local/bin/jiangkong-healthcheck` → `runtime health ok`
  - `jiangkong-api.service` `MainPID 3441409`（2026-12-14 12:42:32 CST 启动，Node `v22.24.0`），重启后近 5 分钟 0 条告警/错误日志
  - 主机资源：可用内存 `2.7Gi / 3.6Gi`，磁盘占用 `37%`（剩余 `36G`）
