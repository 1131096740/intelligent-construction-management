# 2026-08 进展与上线验收汇总

> 本文件由 `docs/progress/` 历史回执按月压缩归档而成（覆盖 `2026-08-05-go-live-conditional-go.md`）；完整原始回执文本可通过历史归档标签 `archive/pre-docs-consolidation-20261213` 只读还原。

## 2026-08-05 Go-Live Conditional Go 收据

- **决策结论**：`Conditional Go`（负责人同意在同机 `localhost` 隔离槽位范围内认定 RC-09/阶段 F 回滚门通过；未改动正式生产业务数据）。
- **发布候选 SHA**：`733ddb8192b95d11043c67da8b6e3965ec784680`（PR 合并提交：`308c47b51c368a4573c9857411e59a872e1e5062`）。
- **CI 与部署证据**：
  - 精确 SHA CI Run：`30983116060`（`headSha` 绑定候选 SHA，全部通过）；
  - 部署 Workflow Run：`30985013271`（成功）。
- **门禁与测试基线**：
  - PostgreSQL 16 动态总门：118/118 migrations、54/54 tests、28/28 files、9 groups；
  - 四类发布清单：Web API manifest 432 wrappers / 452 bindings、页面动作 241 actions / 0 blockers、route usage 446 routes / 0 unclassified、capability matrix 446 routes / 0 blockers；
  - RC-06 隔离业务链（合同→结算→付款完整链及 20 项治理场景，`productionData=false`）通过；
  - RC-06 浏览器：Chromium `1366x768` 与 WebKit `390x844` 共 6 项通过；
  - 生产写冻结探针：`OPERATIONAL_WRITE_FREEZE_ACTIVE` 返回 HTTP 503 验证通过并恢复；
  - 生产只读核验：API/Nginx `active`、health/readiness 正常、冻结锁不存在、自然异机备份有效。
- **同机隔离回滚演练（`127.0.0.1` 临时槽位）**：
  - 旧版本 `a350a91df71deef5f37fc5782fc99452ff103eb9` → 部署候选 `733ddb8192b95d11043c67da8b6e3965ec784680` → 回滚旧版本 `a350a91df` → 再部署候选 `733ddb819` 均通过 health/readiness；演练后已清理临时目录、数据库、角色与进程。
- **已知残余风险与补偿控制**：
  - 整机故障、跨主机接管、DNS/网络故障转移未演练；隔离 UAT 不等价于真实生产端到端写入；
  - 补偿控制：自然异机备份、校验与隔离恢复、写冻结、同机版本回滚、健康/readiness 门与人工重建流程。
