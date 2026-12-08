# 2026-12-07 生产上线 `7f95e3a80`（审批流调整 + 新版凭证级审批单 PDF V3.1）

- **线上版本**：`7f95e3a80a72282d16af74889bbef442b0e4af36`（`main`，合入 PR `#507` 审批流调整、PR `#508` 新版审批单 PDF V3.1 与 PG16 夹具补齐、PR `#509` 发布清单同步）。
- **核心上线内容**：
  1. **审批流调整（PR `#507`）**：副总经理保留新合同/合同变更/合同付款/综合采购付款审批并去掉报销、零星费用、零星材料付款、资金执行、本金退还复核及竣工盈亏确认审批（保留全部查看权，不影响已在途冻结老单）；材料采购/机械租赁合同付款由物资部主管替代综合部主管审批；前端「设置 → 审批流程说明」同步校准。
  2. **新版审批单 PDF V3.1（PR `#508`）**：正式凭证级版式（无顶部公司名、无页脚、无编号标题、无左侧装订区，签名列表头为「签名」，合同单显式展示甲方/乙方，付款与费用/零采付款单显式展示付款方/收款方）；仅合同审批单与项目付款审批表用 A4 竖向，其余全部审批单用 A5 横向严格 1 页（超长明细兜底 A 自动汇总并微调缩放）；统一中文字典与 PDF ToUnicode CMap 汉字归一化彻底消除英文泄露与部首码异常；业务详情页免密码直接全屏预览/一键打印/下载；审批单留存页新增预览内打印/下载、多维筛选与多选勾选批量合并打印/下载（单次上限 50 份）；历史已归档 V6 审批单原件保持不可变。
- **生产环境准备与数据库状态**：
  - 无新增 Prisma 迁移，维持 **361 条**基线（0 迁移变动）。
  - 为 `ubuntu` 运行用户安装 Playwright Chromium 1248 与系统依赖，实测默认沙箱可正常渲染中文 PDF（`PROD_V3_PDF_SMOKE_OK: 26718 bytes, pages=1, 595.28×419.53`）。
- **备份与回滚点**：
  - 上线前全库与文件备份：`20261207-230158`（`/usr/local/bin/jiangkong-backup`）。
  - 旧运行目录回滚快照：`/srv/jiangkong/apps/.rollback-20261207-pre-7f95e3a80/`（含上一版本 `ac1b8e7e4` 前后端完整目录）。
- **上线验收**：
  - `jiangkong-api` / `nginx` / `postgresql` 均为 `active`；`/usr/local/bin/jiangkong-healthcheck` 返回 `runtime health ok`；`Nest application successfully started` 零报错；`https://jgzg.site/` 返回 `HTTP/2 200`；未鉴权访问 `GET /api/approval-forms`、`POST /api/approval-forms/batch-merge`、`GET /api/organization/directory` 均返回 `HTTP 401`。
  - 线上验证链路：PR `#507` 10/10 绿、PR `#508` 10/10 绿、PR `#509` 10/10 绿，`main` 含 3 组真实 PostgreSQL 16 核心门禁全绿（Run `47849482525`）。
