# 合同正文及清单价税本地验收

候选为 `codex/443-ui-plus-v2` 的 `5b2b92765202ef5411e10cfc7b9a07e5d94dfe82`，变更分档为 T1。业务代码见 `1aa226684`，发布清单行号刷新见 `5b2b92765`。

## 规格门禁

以下命令均退出 0。

| 范围 | 命令 | 结果 |
| --- | --- | --- |
| 共享计算 | `pnpm --filter @jiangkong/shared-domain build` | 通过 |
| API | `pnpm --filter @jiangkong/api build`、`typecheck`、`lint`、`check:business-errors` | 通过 |
| API 回归 | `pnpm --filter @jiangkong/api test -- --runTestsByPath src/contract-html-document/contract-simple-workbench.service.spec.ts src/contract-html-document/contract-html-template.renderer.spec.ts src/contract-html-document/contract-html-document.service.spec.ts src/contract/contract-rich-lifecycle.spec.ts` | 4 套 31 项通过 |
| Web | `pnpm --filter @jiangkong/web-admin typecheck`、`typecheck:e2e`、`lint`、`build`、`check:ui` | 通过 |
| 业务文案 | `node scripts/check-business-language.mjs` | 通过 |
| Web 回归 | `pnpm --filter @jiangkong/web-admin test` | 232 套 2,059 项通过 |
| 浏览器 | `pnpm --filter @jiangkong/web-admin exec playwright test -c playwright.contract-rich-lifecycle.config.ts` | 6 项通过，覆盖税率快速选取、手输和混合税率提示 |
| 发布清单 | `pnpm inspect:release-manifests` | 刷新 API 包装器、页面动作和站点能力矩阵后通过 |

## 文书和隔离 PostgreSQL

- `pnpm --filter @jiangkong/api test -- --runTestsByPath src/contract-html-document/contract-html-pdf.service.spec.ts` 通过。在真实 Chromium 生成样本后，用 PDFKit 核对 A4 纵向尺寸、清单 11 列、同一合计行的三项金额及末列均在页边距内。
- 一次性 PostgreSQL 16.16 用当前 Prisma Schema 建空库。持受限角色调用合同草稿服务，新建 13% 清单后改为 9%，独立读取数据库确认草稿存有 1,090,000 分、9% 税率和三项价税合计。同项目另一名经办保存被拒绝。另以旧版字段读回并核对价税，测试容器及匿名卷已清理。
- 原合同分类入口 `pnpm --filter @jiangkong/api verify:contract-classification:local` 在第 205 条之后因 `LOCAL_MIGRATION_TAIL_QUALIFICATION` 停止。当前分支继承的 355 条迁移超出该入口的许可；资源清理完成。定向真库证据覆盖草稿保存与读回。完整迁移账本及合同分类场景尚未通过该入口。
- 本轮在指定工作树本地执行，使用合成资料。CI、生产部署和真实数据验收不在本地回执范围内。
