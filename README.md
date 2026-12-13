# 建工智管

建工智管是企业级建筑项目经营管理系统。

系统当前处于稳定生产运行与持续优化阶段（最新线上版本、迁移基线与发布回执见 [`PROGRESS.md`](PROGRESS.md)）。已接受的回滚范围为同机隔离部署、回滚与再部署；整机故障与跨主机接管仍是已知残余风险。

## 默认入口与权威文档

1. [`PROGRESS.md`](PROGRESS.md) — 当前线上版本、迁移基线与下一步
2. [`AGENTS.md`](AGENTS.md) — 单人极简维护模式、业务红线、审批与岗位规则、验证分档
3. [`CONTEXT-MAP.md`](CONTEXT-MAP.md) — API、Web Admin、shared-domain、产品清单与运维导航
4. [`docs/runbooks/solo-maintenance.md`](docs/runbooks/solo-maintenance.md) — 日常只读巡检、发版强确认与应急回滚入口
5. [`docs/README.md`](docs/README.md) — 全部保留规格、ADR、运维手册与归档标签索引

## 技术与前端治理基线

- **统一响应式 Web**：桌面与手机共用一套 `Vue 3 + TypeScript + TDesign Vue Next + Vite` 应用，不引入第二套 UI 组件库、低代码运行时或通用工作流引擎。全站设计、UI 与 UX 规范以 [`docs/specs/platform-architecture-and-unified-entry.md`](docs/specs/platform-architecture-and-unified-entry.md) 和 `apps/web-admin/src/app/design-tokens.css` 为准。
- **业务中心后端**：`Node.js + NestJS + PostgreSQL 16 + Prisma`，私有附件存于腾讯云 COS 私有桶，经后端鉴权与短时效下载链接访问。
- **状态判断原则**：任何现状结论必须与源码、Prisma 迁移、自动化测试和生产只读证据交叉核验，不以过时文档或摘要替代实测事实。
