# 建工智管当前状态

## 2026-12-11 生产全量上线与白屏死循环根治 `18fa04104`（迁移 386 → 389、Nginx 缓存/并发治理与 `-r2` 自动洗缓存）

- **线上版本**：前后端 `18fa0410404f990cb22b52ae4c33c779d7216fb8`（`main` 全量 CI `48715934166` 全绿）；数据库迁移基线 **389**（`20261211130000_expense_claim_payment_batches`，由 386 经隔离库演练后平滑升级）。
- **核心交付**：
  1. 生产 Nginx 止血（12:34 CST 零停服重载）：站点顶层 `limit_conn` 放宽至 `200`（`429`），`location /api/` 收口 `limit_conn 60`，`/assets/` 去掉 `Cache-Control ... immutable` 末尾 `always` 与冗余 `expires 1y;`（同机 `/jxc/` 不动），彻底杜绝 503 缓存中毒；
  2. 前端防白屏与全站兜底（`#734` + `#735`）：`chunk-reload-guard` 标准化中文路径并加全局熔断、`App.vue` 顶层失败恢复页、失效路由兜底回首页、零星采购死链与业主合同附件预览修复、`SignedContractRecordPage` 按需拆包及 `-r2` 新资源后缀（上线后全员自动绕开旧缓存）；
  3. 同步上线历史收款（`#690`）、期初核销（`#704`）、工作日汇总短信（`#715`/`#716`）、合并采购报销与批量付款（`#707`/`#731`）。详见回执 [2026-12-11-prod-18fa04104-full-release-and-chunk-guard-receipt.md](docs/progress/2026-12-11-prod-18fa04104-full-release-and-chunk-guard-receipt.md)。
- **备份与回滚点**：上线前全库异机备 `jiangkong-20261211-130850.dump`（含 `.sha256` 与成都 COS `.offsite.json`）；Nginx 备份 `/etc/nginx/backups/jiangkong.20261211-123449.bak`；运行目录回滚快照 `/srv/jiangkong/.deploy-evidence.zFKYZlPv/previous-runtime/{api,web-admin}`。
- **上线验收**：6 项核心服务与定时守护 `active`，`runtime health ok`，`GET /api/health`、`GET /api/health/readiness` 与 `https://jgzg.site/`（`assets/index-Ccs7I-a2.js`，`-r2` 资源 841 份）均 `200`，缺失资源 `404` 不再带 `immutable`，未鉴权 `/api/contracts` 返回 `401`，重启后 0 警告日志；可用内存 `2.8Gi`、磁盘占用 `38%`（剩余 `36G`）。
- **下一步**：观察合同部与财务日常使用（尤其「录入业主合同」新标签页、合并采购报销与批量付款）；上一份已归档发版回执见 [2026-12-10-prod-issue665-issue682-operating-ledger-complete-receipt.md](docs/progress/2026-12-10-prod-issue665-issue682-operating-ledger-complete-receipt.md)。
