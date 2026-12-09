# 历史合同接管期初结算确认依据 PDF 中文字体修复（T1 验收回执）

- **日期**：2026-12-09
- **变更分档**：`T1`（触碰 `services/api/src/contract-takeover/` 合同归档与期初结算依据生成）
- **分支 / 候选 SHA**：`fix/takeover-opening-evidence-pdf-cjk`（代码提交 `35debc847d60a3760c22a9519b598e46c5e0ff2b`，基于主干 `5f42765e1`，**零数据库迁移、零前端改动**）

## 1. 生产只读日志确认与根因

- 2026-12-09 `10:15:07` 与 `10:16:39`，生产服务器 `jgzg-prod` 的 `jiangkong-api` 日志记录两次完全一致的未捕获异常：
  `Error: WinAnsi cannot encode "新" (0x65b0)`，栈帧指向 `buildOpeningSettlementEvidencePdf` → `ContractSimpleTakeoverService.approveReview`。
- **根因**：结算型历史合同（如专业分包/劳务分包/材料/机械）在历史已结金额 `> 0` 且合同编号含中文或中文标点（如 `YNTT1（新运粮河分洪）-2025(分)-001`）时，合同部主管点击「复核通过并归档」前，后端使用 `pdf-lib` 默认 WinAnsi 字体（Helvetica）直接绘制 `contractCode`，触发编码异常并返回 HTTP 500。

## 2. 修复范围

1. `services/api/src/contract-takeover/contract-simple-takeover.service.ts`：
   - 将 `buildOpeningSettlementEvidencePdf` 改为与系统其余正式 PDF 一致的 `pdfkit` + 仓库内置思源黑体（`services/api/assets/fonts/NotoSansSC-Regular.otf`，内存缓存 Buffer，零额外外部依赖），完整支持中文、全角/半角标点与自动换行；
   - `approveReview` 读取期初已付金额时同步计入 `historicalAdvancePaidCents`（复用 `totalHistoricalPaidYuanFromTakeover`），确保超付历史合同的期初确认依据金额口径一致。
2. 回归测试：
   - `services/api/src/contract-takeover/contract-simple-takeover.service.spec.ts`：新增含中文与全角括号编号 `YNTT1（新运粮河分洪）-2025(分)-001` 的复核回归测试（修复前红灯复现 `WinAnsi cannot encode`，修复后绿灯并通过 `pdf-lib` 加载校验有效 PDF）；
   - `services/api/src/contract-takeover/contract-simple-takeover.e2e.pg.spec.ts`：将专业分包历史合同接管 PG16 端到端用例覆盖中文与全角括号合同编号，并断言正式合同编号与 `ContractTakeoverSettlementEvidence` 落库。

## 3. 本地验证结果（绑定候选 SHA `35debc847d60a3760c22a9519b598e46c5e0ff2b`）

| 检查项 | 命令 | 结果 |
| --- | --- | --- |
| 合同接管定向及模块全量单测 | `pnpm --filter @jiangkong/api exec jest src/contract-takeover/ --testPathIgnorePatterns='\.pg\.spec\.ts$'` | **16/16 套件，430/430 用例通过（2.5s）** |
| 后端类型、代码规范与编译产物 | `pnpm --filter @jiangkong/api typecheck && pnpm --filter @jiangkong/api lint && pnpm --filter @jiangkong/api build` | **0 错误通过**；已核验 `dist/contract-takeover/contract-simple-takeover.service.js` 解析字体路径指向 `NotoSansSC-Regular.otf`（8,331,336 字节） |
| 隔离 PostgreSQL 16 端到端贯通 | `node services/api/prisma/run-contract-simple-takeover-local.cjs` | **PASSED（4/4 用例，9.1s，`worktreeClean: true`，一次性容器与匿名卷自动清理）** |
| 变更分档校验 | `node scripts/verify-verification-tier.mjs --explain --declare T1` | **自动分档 T1 ✓** |

## 4. 未覆盖边界与上线提示

- 本次仅做本地功能分支修复与验证，**未推送远端、未合并 PR、未对生产服务器 `jgzg-prod` 执行任何写入或重启**。
- 全量 GitHub Actions CI 门禁需在获业务所有者确认推送并提 PR 后于云端执行。
- 生产发版需留意：当前 `jgzg-prod` 运行版本为 `a7b7f247f`（370 迁移基线），而 `origin/main` 已包含 `#611`（公共现金实付工作台）与 `#612`（第 371 条数据库迁移）。正式发布前由业务所有者拍板选择「合并 `main` 后连同 `#611`/`#612` 一起发版」还是「仅将本修复热修发布到当前线上基线」。
