# 建工智管当前状态

## 2026-12-15 生产全量上线 `06aaae56b`（全站 28 目录清单表格统一重构 + 对外出借全链路 + 外部借款人暂支冲抵与审批修复）

- **线上版本**：前后端 `06aaae56bb2ea7ed3c276965693dd2596cc5b3bd`（涵盖 `#818`–`#834` 共 17 个已合 PR，`main` 全量 CI `#49566625126` 与 Gitleaks `#49566625191` 双绿）；通过本地隔离 Linux x64 脱机不可变发布包 `jiangkong-release-prod-20261215-06aaae56bb2e.tar.gz`（SHA256 `1133d336fc40d9f95bee09d480efdc40ce28d88c802060d58701b8f897c65a91`，0 次生产机 `pnpm install`，10 份清单 `0` 差异）一次上线成功；运行时保持 Node `v22.24.0` LTS（`soffice` 就绪），数据库迁移基线 **`398` → `402`**（4 条向后兼容迁移与 5 份运行时最小权限脚本全部通过）。
- **核心交付**：
  1. **全站 28 目录清单表格 3 批重构（`#826`/`#833`/`#834`）**：统一 `<JgLedgerTable>` 底座（短列不折行、全名不省略、事由 3 行可展开、标准/全部展开切换、拖拽调宽与弹窗式列设置）；首页待办 12 列重构（收款人/相对方、经办人含代填副行、事由、合同分类、提交时间附停留，待办正序/已发起倒序）；审批中心全 4 Tab 表格化并打通原单直达；核心 8 大台账与资金/清分/争议/项目/资料库/委托/搜索/审计/主数据模板全量收口，顺手修复 4 个线上真 Bug。
  2. **对外出借与外部借款人暂支冲抵（`#819`/`#821`/`#824`/`#828`/`#830`/`#831`/`#832`）**：对外出借核心底座、合同实付抵扣、坏账核销、双向互抵、统一借款总台账；支持外部报销人免填手机号与非系统内借款人暂支/线下补录自动冲抵。
  3. **零弹窗内联审批与全站修复（`#820`/`#823`/`#825`/`#827`/`#829`）**：零弹窗内联审批、报销一步传附件、内联 PDF 预览与零采付款附件授权、费用 V7 PDF 与经办人/收款方口径及表外合同主体修复。详见回执 [2026-12-15-prod-06aaae56b-sitewide-tables-and-outbound-loans-receipt.md](docs/progress/2026-12-15-prod-06aaae56b-sitewide-tables-and-outbound-loans-receipt.md)。
- **备份与回滚点**：上线前全库本地 + 成都 COS 异机备 `/srv/jiangkong-backups/db/jiangkong-20261215-232238.dump`；运行目录快照 `/srv/jiangkong/.deploy-evidence.RrRO8U3c/previous-runtime/{api,web-admin}`（上一版 `6e0720324`）。
- **上线验收**：全套 7 项服务与定时守护 `active`，`runtime health ok`，外网金丝雀 `/` 命中 `/assets/index-Dyxpsy4X.js` `200`（带 `HSTS`/`X-Frame-Options`/`CSP-Report-Only`）、`/api/health` 与 `/api/health/readiness` `200`、`/api/contracts` / `/api/spot-procurements` / `/api/expense-claims` / `/api/outbound-loans` / `/api/bank-fees` 均 `401`、`/.env` `403`、同机 `/jxc/` `200`，API（`PID 3964985`）重启后 `0` 告警；可用内存 `2.7Gi`、磁盘 `39%`（剩余 `35G`）。
- **下一步**：业务侧实测首页 12 列待办、审批中心「我参与的」原单直达、全站自定义表头与排序及对外出借业务；持续观察生产日志与次日 `07:30` 非 `root` 对账巡检；上一份回执见 [2026-12-15-prod-6e0720324-spot-procurement-and-inline-preview-receipt.md](docs/progress/2026-12-15-prod-6e0720324-spot-procurement-and-inline-preview-receipt.md)。
