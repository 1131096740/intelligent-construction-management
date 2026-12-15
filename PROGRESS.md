# 建工智管当前状态

## 2026-12-15 生产全量上线 `6e0720324`（零星采购直付/手机端输入修复 + 暂付款/工作台优化 + 全站附件内联预览）

- **线上版本**：前后端 `6e0720324e8cf5ba1fee4b1f30b6bbb5656af35a`（涵盖 `#808`/`#809`/`#810`/`#811`/`#812`，`main` 全量 CI `#49475431309` 与 Gitleaks `#49475431317` 双绿）；通过脱机不可变 Linux x64 发布包 `jiangkong-release-prod-20261215-6e0720324e8c.tar.gz`（SHA256 `a1a432caae38a13561c3a655260e51e80a8092de3d2bcf9c8c4556abac6b89de`，0 次生产机 `pnpm install`，`75s` 一次成功）完成发版；运行时保持 Node `v22.24.0` LTS（`soffice` 就绪），数据库迁移基线保持 **`398`**（本次 `0` 条新增迁移）。
- **核心交付**：
  1. **零星材料采购付款与手机端报销输入修复（`#812`）**：修复审批后提交直付申请报 HTTP 400“提交内容格式不正确”，修复手机端费用报销卡片无法输入金额，详情页编辑 `direct_v2` 草稿改复用直付弹窗并透出后端校验明细。
  2. **待补合同暂付款与付款工作台优化（`#811`）**：修复待补合同暂付款列表横向溢出遮挡发起按钮，优化付款工作台合同选择排序、搜索与空态引导。
  3. **全站审批与详情页附件内联展开预览（`#809`/`#810`）**：支持图片/PDF 及 Word/Excel 后端转 PDF 缓存页内展开预览，并同步修复私有文件下载与发布清单。详见回执 [2026-12-15-prod-6e0720324-spot-procurement-and-inline-preview-receipt.md](docs/progress/2026-12-15-prod-6e0720324-spot-procurement-and-inline-preview-receipt.md)。
- **备份与回滚点**：上线前全库本地 + 成都 COS 异机备 `/srv/jiangkong-backups/db/jiangkong-20261215-145307.dump`；运行目录快照 `/srv/jiangkong/.deploy-evidence.AUeGjkEn/previous-runtime/{api,web-admin}`（上一版 `9a4c7ea68`）。
- **上线验收**：全套 7 项服务与定时守护 `active`，`runtime health ok`，外网金丝雀 `/` 命中 `/assets/index-hOXbsom1.js` `200`（带 `CSP-Report-Only`）、`/api/health` 与 `/api/health/readiness` `200`、`/api/contracts` / `/api/spot-procurements` / `/api/expense-claims` / `/api/bank-fees` 均 `401`、`/.env` `403`、同机 `/jxc/` `200`，API（`PID 3837315`）重启后 `0` 告警；可用内存 `2.7Gi`、磁盘 `39%`（剩余 `35G`）。
- **下一步**：业务侧实测零星材料采购审批后付款申请、手机端金额输入、暂付款发起与附件内联预览；持续观察生产日志与次日 `07:30` 非 `root` 对账巡检；上一份回执见 [2026-12-14-prod-9a4c7ea68-funds-three-epics-and-unified-todo-receipt.md](docs/progress/2026-12-14-prod-9a4c7ea68-funds-three-epics-and-unified-todo-receipt.md)。
