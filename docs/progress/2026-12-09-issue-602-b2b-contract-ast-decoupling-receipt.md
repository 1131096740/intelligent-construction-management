# #602（第 9 批 B2b）6 组合同字面 AST 证明语义化替换与 `core-flow-read.api.ts` 解耦回执

- **日期**：2026-12-09
- **关联母单**：`#510`（四维只读体检整改总览，第 9 批 B2b）
- **关联子单**：`#602`
- **分支**：`refactor/602-b2b-decouple-contract-ast-proofs`
- **验证分档**：`T3`（仅改动清单校验脚本与脚本测试，零前后端运行时代码与数据库迁移改动）

## 1. 改动摘要（11 个文件，净删 3,814 行）

1. **三份合同独立证明模块解除 `core-flow-read.api.ts` 路径绑定并替换为语义证明**：
   - `scripts/lib/contract-seal-page-action-proof.mjs`（653 → 212 行）：按导出名在 `wrapperIndex` 解析 `confirmContractSealV2` 与 `fetchContractDetail`，保留触发器绑定、`useContractSignedArchive` 调用链、实时 Nest 路由鉴权校验、父页完成回调无隐式写与 `readSeal` 只读校验。
   - `scripts/lib/contract-generated-archive-page-action-proof.mjs`（524 → 107 行）：按导出名解析 `archiveSignedContractV2`、`uploadPrivateFile`、`fetchContractDetail`、`fetchSignedContractArchiveV2Result`，保留触发器、composable 调用链与鉴权路由校验。
   - `scripts/lib/contract-signed-pages-action-proof.mjs`（590 → 269 行）：保留全部 17 项已签合同生命周期与已签结算页面动作，按导出名解析读写封装，保留触发器、服务端布尔能力门控/守卫、处理器 1× 写调用与单 GET 鉴权读取校验。
2. **`scripts/lib/whole-site-page-action-manifest.mjs` 精简 2,135 行并全面解除路径硬编码**：
   - `finalContractWriteCausalProof`（808 → 69 行）：移除 4 份字面源码片段函数，保留处理器终结写调用、1× 直接调用、早退守卫及 `sameDocumentContent` 反局部遮蔽校验；
   - `contractApprovalPageCausalProof` / `signingMaterialChangeCausalProof`（778 → 120 行）：按导出名解析 `fetchContractDetail`，保留 `GET /contracts/:param` 与写路由非公开鉴权、角色权限兼容门禁（`capabilitySourceAuthorizationIsCompatible`）及无局部遮蔽调用校验；
   - 清理已废弃且源码已删除的 `directRegistrationCausalProof` 及失效脚本测试 `scripts/inspect-direct-registration-page-action.test.mjs`；
   - `PAIRED_WRITE_COVERAGE` 支持按 `(wrapperName, consumer)` 匹配，确保后续 `3b` 将 `confirmContractSealV2`、`archiveSignedContractV2`、`uploadPrivateFile` 迁出 `core-flow-read.api.ts` 后，多动作消费覆盖检查依然严格生效。
3. **语义安全测试升级（4 组共 20 条用例 + 2 条最终归档回归用例）**：
   - 更新 `inspect-contract-approval-page-action.test.mjs`、`inspect-contract-signing-material-change-page-action.test.mjs`、`inspect-contract-seal-page-action.test.mjs`、`inspect-generated-archive-page-action.test.mjs` 及 `inspect-whole-site-page-action-manifest.test.mjs`，覆盖公开 GET 拒收、角色不兼容拒收、局部遮蔽拒收、只读查询藏写拒收、成对覆盖防缺漏，以及**封装拆出 `core-flow-read.api.ts` 后零回归**。

## 2. 本地验证证据

- 4 组 B2b 语义安全测试：**20/20 PASS**
- 合同最终归档与反遮蔽回归测试：**2/2 PASS**
- `pnpm test:ci-orchestration`：**266/266 PASS**
- `pnpm inspect:release-manifests --skip-build`：**10/10 READY，0 blockers，0 drift**（424 项页面动作、838 条路由、15/15 跨领域主线全部就绪）
- 对应业务行为已有前端可执行单测兜底：`apps/web-admin/src/pages/{contracts,settlements,payments}/` **42/42 文件、415/415 用例 PASS**
