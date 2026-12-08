# Issue #593 T3 验证回执（第 9 批-B1：共享全站清单扫描、停存 4 份派生大快照并支持 API 转发解析）

- **关联单据**：#593（父单 #510，接续 #591 全站清单体系精简评估方案 B 第一阶段）
- **验证分档**：`T3`（仅改动 `scripts/`、`docs/`、`.github/`，不涉及业务实现、数据库 Schema/迁移或资金/权限逻辑）
- **改动规模**：
  - 删除 4 份纯派生大快照（净删 **91,967 行** / 约 **3.67 MB**）：
    - `docs/product/manifests/whole-site-capability-matrix.json`（-49,606 行）
    - `docs/product/whole-site-capability-matrix.md`（-901 行）
    - `docs/product/manifests/route-usage.json`（-34,417 行）
    - `docs/product/manifests/user-fill-entry-inventory.json`（-7,043 行）
  - 改造 16 个脚本与测试文件 + 1 处 CI 配置（`.github/workflows/ci-full-matrix.yml`），及因补齐真实 API 转发引用自动同步的 2 处 1 行清单更新（`docs/product/manifests/web-api-wrappers.json` 与 `docs/product/contract-workbench-capability-matrix.md`，均仅补回 `ContractDetailPage.vue` 通过 `fetchContractRichBodyPdfBlob` 复用 `readRichBodyPdf` 的真实引用）。
- **核心提速实测**：`pnpm inspect:release-manifests --skip-build` 端到端耗时从 **`126,473 ms`（约 126.5 秒）降至 `49,217 ms`（约 49.2 秒），耗时减少 61.1%（提速 2.57 倍）**。

## 改造内容与安全不变量保持

1. **共享全站清单单进程流水线（`scripts/inspect-release-manifests.mjs`）**：
   - 将原本串行拉起 10 个子进程、重复启动 Nest 应用 7 次、重复扫全站 Web API 6 次、重复扫全站页面动作/路由使用各 2 次的检查链，重构为单进程共享内存快照流水线。
   - 全流程中 `inspectBuiltNestRouteManifest`、`inspectWholeSiteWebApiManifest`、`inspectWholeSitePageActionManifest`、`inspectWholeSiteRouteUsageManifest`、`inspectUserFillEntryInventory`、`runPol21CrossDomainAcceptanceCli` 均**只执行 1 次**，逐项保持原有 `fail-closed` 阻断语义与全部 10 项门禁校验。
   - 同步修复 `.github/workflows/ci-full-matrix.yml` 第 214 行，避免在刚构建完 API 后再重复构建一次（改为 `pnpm inspect:release-manifests --skip-build`）。
2. **停存 4 份纯派生大快照并保持内存动态强校验**：
   - 为 `whole-site-route-usage-manifest`、`user-fill-entry-inventory`、`whole-site-capability-matrix` 的 `--check` 路径支持 `allowMissing: true`（文件不存在时在内存中动态算完并校验 0 阻塞；若本地残留同名文件仍严格检测漂移，避免陈旧快照误导）。
   - 为 `inspect-user-fill-entry-inventory.mjs`、`inspect-pol23-release-candidate.mjs`、`inspect-contract-mutation-authority-manifest.mjs`、`inspect-contract-workbench-capabilities.mjs`、`whole-site-capability-matrix.mjs` 增加 `ENOENT` 动态回退与内存复用入参，确保独立调用每个 `pnpm inspect:*` CLI 在 4 份派生快照不存在时依然 100% 绿灯。
3. **API 转发解析支持（为下一步拆分 `core-flow-read.api.ts` 铺路）**：
   - 在 `scripts/lib/whole-site-web-api-manifest.mjs` 中新增 `collectApiReExports()` / `resolveWrapperIdentity()`，支持具名转发（`export { a, b as c } from`）、通配转发（`export * from`）、本地二次导出（`import { a } from ...; export { a }`）与多跳转发链；遇到循环引用或同名通配冲突时 `fail-closed`。
   - 在 `scripts/lib/whole-site-page-action-manifest.mjs` 中新增 `buildApiReExportResolver(...)`，自动将页面经由 `.api.ts` 汇总转发层导入的读能力/写接口归一到规范定义文件与导出名，不破坏现有 25+ 处内部证明调用签名。
   - **额外收益**：新转发解析器立即发现了既有仓库中一处此前被漏扫的真实转发调用——`apps/web-admin/src/api/contract-workbench.api.ts:2370` 的 `export { readRichBodyPdf as fetchContractRichBodyPdfBlob } from "./simple-contract-workbench.api"` 被 `ContractDetailPage.vue` 使用，已同步补全至 `web-api-wrappers.json` 与 `contract-workbench-capability-matrix.md`。

## 执行命令与结果

| 检查项 | 命令 | 结果 |
| --- | --- | --- |
| 改造前基准耗时 | `pnpm inspect:release-manifests --skip-build`（改造前 `d40736c02`） | `126,473 ms`（退出码 `0`） |
| 改造后共享流水线实测 | `pnpm inspect:release-manifests --skip-build` | **PASS**（**`49,217 ms`**，提速 61.1%；838 routes，736 wrappers / 820 bindings，424 actions，15/15 POL-21 mainlines，POL-23 ready，67/19 contract authority，0 blockers） |
| CI 编排与门禁单测 | `pnpm test:ci-orchestration` | **PASS**（**266/266** 通过，含重构后的 `inspect-release-manifests.test.mjs` 单次执行计数与 fail-closed 单测） |
| API 转发与页面动作转发单测 | `node --test --test-name-pattern="re-exports" scripts/inspect-whole-site-web-api-manifest.test.mjs scripts/inspect-whole-site-page-action-manifest.test.mjs` | **PASS**（新增 3 项具名/别名/通配/多跳/循环冲突/页面动作转发单测全部通过） |
| 独立清单 CLI 回归（无 4 份派生快照） | 逐项执行 `inspect:contract-workbench-capabilities`、`inspect:whole-site-capabilities`、`inspect:whole-site-web-api:ready`、`inspect:whole-site-route-usage:ready`、`inspect:user-fill-entry-inventory`、`inspect-pol21`、`inspect-pol23`、`inspect:contract-mutation-authority`、`inspect:whole-site-capability-matrix:ready` | **PASS**（全部独立通过，0 阻塞） |
| 中文业务语言检查 | `pnpm check:business-language` | **PASS** |
| Web 端清单结构单测 | `pnpm --filter @jiangkong/web-admin exec vitest run src/pages/business-parties/business-party-p22-governance.structure.test.ts` | **PASS**（4/4 通过） |
| 变更分档检查 | `pnpm verify:verification-tier:local` | **PASS**（自动计算为 **`T3`**） |

## 保留边界与未触碰范围

- **五大核心安全不变量零削弱**：Nest 运行时路由与守卫 1:1 校验、Web API / 410 退场检查、写操作服务端能力支配检验、合同变更权限矩阵、POL-21 / POL-23 跨领域验收全部保持原有严格门禁。
- **未触碰目录**：`services/api/prisma/*.json`（数据库迁移与 ACL 基线）、`services/api/src/`、`apps/web-admin/src/`、`packages/shared-domain/src/` 零改动。
- **未触碰生产环境**：全程未接触腾讯云生产服务器（`jgzg-prod`）、生产数据库与腾讯云 COS。
