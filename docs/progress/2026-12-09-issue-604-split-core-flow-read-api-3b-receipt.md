# #604（第 9 批第 3b 步）`core-flow-read.api.ts` 剩余核心接口彻底拆解回执

- **日期**：2026-12-09
- **关联母单**：`#510`（四维只读体检整改总览，第 9 批第 3b 步）
- **关联子单**：`#604`
- **分支**：`refactor/604-split-core-flow-read-api-3b`
- **验证分档**：`T2`（前端 API 模块化拆解与清单同步，100% 向后兼容导出，零接口契约/权限/数据库迁移改动）

## 1. 拆解结果（`7,443 行 -> 23 行`，累计瘦身 99.7%）

继 `3a`（`#595`）拆出 5 个域模块及类型文件后，本步将 `core-flow-read.api.ts` 剩余 2,519 行（95 个导出函数）彻底拆入 4 个高内聚核心域模块：

| 目标模块 | 行数 | 承载核心域 |
| --- | --- | --- |
| `apps/web-admin/src/api/contract-core.api.ts` | 1,276 | 合同详情、台账与导出、审批复核/撤回/转交/委托、签署实质变更、V2 盖章与双人复核归档、已签变更、涉税事实修订、履约节点 |
| `apps/web-admin/src/api/payment-core.api.ts` | 829 | 付款详情、能力探测、台账与导出、发起/修订/撤回/放弃、审批、实付执行（含上传编排）、入账与归档 |
| `apps/web-admin/src/api/settlement-core.api.ts` | 412 | 结算详情、能力探测、台账与导出、归档上传/确认、签章重制、草稿 Excel 与最新审批 PDF 导出 |
| `apps/web-admin/src/api/private-file.api.ts` | 261 | 通用私有文件上传、下载票据能力与下载、资料打包、审批单 PDF 下载、手写签字与扫码接力 |
| `apps/web-admin/src/api/core-flow-read.api.ts` | **23** | 纯向后兼容统一汇总出口（re-export 全量 9 个域模块 + 类型 + `CoreFlowApiError` + 10 行 `saveBlob` 纯前端辅助） |

- 所有页面与业务组件零导入改动；
- 同步 `docs/product/manifests/{web-api-wrappers,retired-web-api-wrappers,web-page-actions.registry,web-page-actions,route-usage.registry}.json`、`scripts/inspect-contract-workbench-capabilities.mjs`（`contract-workbench-capability-matrix.md` 0 漂移）、2 份前端结构测试及 4 组 B2b 脚本安全测试。

## 2. 本地验证证据

- `pnpm --filter @jiangkong/web-admin check:ui`：PASS
- `pnpm --filter @jiangkong/web-admin typecheck`：PASS（0 errors）
- `pnpm --filter @jiangkong/web-admin lint`：PASS（0 errors）
- `pnpm --filter @jiangkong/web-admin test`：**237/237 文件，1,945/1,945 用例 PASS**
- `pnpm --filter @jiangkong/web-admin build`：PASS
- `pnpm check:business-language`：PASS
- 4 组 B2b 合同脚本安全测试：**20/20 PASS**
- `pnpm test:ci-orchestration`：**266/266 PASS**
- `pnpm inspect:release-manifests --skip-build`：**10/10 READY，0 blockers，0 drift**（838 条路由、736 封装、820 绑定、424 动作、15/15 跨领域主线全部就绪）
