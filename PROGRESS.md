# 建工智管当前状态

## 2026-12-20 生产上线 `2d5c0ae8e`（PR-E + PR-A）+ Batch 1A 零撞车先行导入完成

- **线上版本**：前后端 `2d5c0ae8ee29cb6b3f7c9a2e0ef204c2a49ae677`（PR `#859`，`main` 全量 CI `#50514968317` 与 Gitleaks `#50514968304` 双绿）；通过本地隔离 Linux x64 脱机不可变发布包（`120,758,604` 字节，SHA256 `e4a65ba5...`，`16,963` 份文件，0 次生产机 `pnpm install`，清单 `0` 差异）于 2026-12-20 01:22–01:23 CST 一次上线（`72s`）；运行时保持 Node `v22.24.0` LTS，数据库迁移基线保持 **`412`**（零新增迁移，5 份运行时最小权限脚本全部通过）。
- **核心交付**：
  1. **修复上线（`#859`）**：`PR-E`（`OperatingImpactEntry.idempotencyKey` 增加行级 `sourceBusinessId` 前缀防同额 `23505` 冲突，写入与重放同源 100% 一致）+ `PR-A`（公司统筹费用总表补聚合已生效历史日常费用与无项目非借款补录，严防 `employee_loan` 误算）。
  2. **Batch 1A 零撞车先行导入（纯合规、原生 COS + 双人复核）**：`JGXM-007` 补配曾颖+梁昆艳、3 家公司 `1,057` 笔历史日常费用 `1,951,727.16`、银行贷款期初 `2,759,822.65`、员工暂支期初 `342,765.90`、资金池零双计入账 `1,245,000.00`、`2` 笔亘旭借出 `57,200.00`（`pending_review`）、`15` 笔手续费 `21.10`、新增 `35` 份 COS 凭证 PDF；Pass 2 幂等 `0` 新建，未触碰任何 `OperatingTakeoverBatch` 或项目级成本/回流。详见回执 [2026-12-20-prod-2d5c0ae8e-batch1a-historical-takeover-receipt.md](docs/progress/2026-12-20-prod-2d5c0ae8e-batch1a-historical-takeover-receipt.md)。
- **备份与回滚点**：上线前全库本地 + 成都 COS 异机加密备 `/srv/jiangkong-backups/db/jiangkong-20261220-012253.dump`（`14M`，SHA256 `bf052246...`）；运行目录快照 `/srv/jiangkong/.deploy-evidence.VeXNcPbK/previous-runtime/{api,web-admin}`（上一版 `2b98ad2b2`）。
- **上线与导入验收**：7 项服务与定时守护 `active`，`runtime health ok`，`API PID 1224333`（`0` 告警）；外网金丝雀全绿；内部银行 `isBalanced = true`、`diff = 0.00`（当前 4 容器 `1,276,702.21`）；公司统筹费用总表实机 **`2,096,141.59`**（`employee_loan` 泄露 `0`）；场景 D 巡检 **`7/7` 项目 `0` 差异、`JGXM-007 missing_finance_actor = 0`、`sql_critical = 0`、`file_orphans = 0`**。
- **下一步**：财务按 UI 操作单完成 2 笔借出确认、4 笔新互转、`ZFK-20261215-002` 撤单与既有在途单核销 → Batch 1B 收口至 4 容器 **`773,620.94`** / 暂支 **`343,744.67`** → 待程全航/杨颖回表后执行 Batch 2 融入；上一份回执见 [2026-12-18-prod-2b98ad2b2-simplify-upward-remittance-receipt.md](docs/progress/2026-12-18-prod-2b98ad2b2-simplify-upward-remittance-receipt.md)。
