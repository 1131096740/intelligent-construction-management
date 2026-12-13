# 2026-11 进展与上线验收汇总

> 本文件由 `docs/progress/` 历史回执按月压缩归档而成（覆盖 `2026-11-24-issue-424.md`、`2026-11-30-issue-427-cutover-packet.md` 及 `evidence/2026-11-29-issue-427-{logical,pitr}/` 3 份合成演练回执）；完整原始文本可通过归档标签 `archive/pre-docs-consolidation-20261213` 只读还原。演练可执行夹具保留于 [2026-11-24-issue-424](evidence/2026-11-24-issue-424/)。

---

## 一、Issue #424：真实副本无损迁移与恢复切换演练（2026-11-24）

- **关联工单与 CI**：Issue `#424`（开发演练已关闭）；精确候选 `218960714acdc9ef37141402747b3700fa5764de` CI 56 项通过（Run `45428642921`）；配套演练手册见 [`real-copy-migration-restore-cutover-rehearsal.md`](../../runbooks/real-copy-migration-restore-cutover-rehearsal.md)。
- **虚构副本 261 → 277 / 328 迁移基线演练**（分支 `line-am-424` / 基线 `3640ece6e`，迁移总数 328，`postgres:16.16`）：
  - 旧前缀 **261**（终点 `20261111140000_contract_direct_upward_retention_acl_source_v3`），331 张 public 表 / 35,342 行（`AuditLog=20,000`、`OperatingTakeoverRow=12,000`、`Contract=80`、`Settlement=120`、`PaymentExecution=360`）；
  - 前向迁移到达 **277**（新增 18 张表，330 张旧表行数与 21 张关键表 MD5 **0 处不一致**），在第 278 条 `20261118223000_contract_normal_generated_archive_assignment_lock` 因 `NORMAL_ARCHIVE_ASSIGNMENT_INSTALL_SCOPE` 阻断（需生产归档安装链生成闭包，严禁伪造）；
  - 备份/恢复逐字节一致校验：
    - 迁移前（261）`4,712,564 B`（SHA-256 `84da51c2009643c19f281dad2c071052a7df5e383967c31fc38cbfb88263078a`），`metrics-pre` / `metrics-rollback-pre`：`052370aad4d45f32d46a14df54f92b242a057a6b81755b58ee745f04bb421877`；
    - 迁移后（277）`4,972,365 B`（SHA-256 `2838505e287db317fd8ffa1c96e1a44ff73934474992c245259dbb9d574d3156`），`metrics-post` / `metrics-restore-post`：`f8ca85887902a82f95ac9d9f5a80dc65a9711f17d8c5a3e3509f0b817ca3273a`；
    - 切换后（277+增量）`4,972,886 B`（SHA-256 `2654be5b03ace8ccdff03079115de0c24842a0144ae11bedd3b8e177392ded96`），`metrics-postcut-fixed` / `metrics-forwardfix`：`7762f878810c9fbf64d1fe09b9e3f5c60420bfd688a4e8cbfbd8b2523f7b882a`（证明写后只能停写前向修复，不可用旧备份覆盖）。
- **接续与专项隔离复跑关键候选**：
  - `7297a1f24`（PR `#428`）：补齐 base/supersedes 指标、TLS 295 前缀安装、#403 退款与 328 账摘要 `08b255ea515c2c3f04995d8686379ffd1c19b5c35718373802a55f8ecf8c8a6b`；
  - `373c2b1cc09bdbffbbba1e2b963ec73922bc6e6c`：零采付款冻写（503）与解冻后 HTTP 验收；
  - `e3ab0eba86f875b8b75b7503c0e789a6d7c07a6f` & `904b95f3154ae14472f154e4b9e562e31855a810`：在途旧合同与普通合同付款只读盘点（`inspect:issue424-contract-cutover` / `payment-cutover`）；
  - `f7a13c46d3eb6098501ebe3076287a66cc6ba6be` & `9432879b86c8c447d9012d92fbd73f781064513b`：付款退回重提与并联办理/限时委托（877 路由 / 485 动作 / 471 入口 0 阻塞）；
  - `fe3c23035dae86ecb8fbd57190500b65ae5281b5` / `3959d080492467c6fbc51ab6a57bb29dc0964d82`：旧合同在途审批同风险接续（26/26 通过）；
  - `40a313b62ebd430811cc89fe7f2efa411d7dafae`：328 入职签名夹具权限（27/27 通过）。

### 恢复与切换证据索引

| 验收域 | 已核实范围与关键证据 SHA | 后续切换边界 |
|---|---|---|
| **CUT-01 数据与附件** | 11-24 03:00 日备脱敏副本完成 `197 → 329`，数据对账及归档闭包保持；25 条附件核对 COS 版本、长度与摘要。 | 正式冻写后复核新增记录及附件。 |
| **CUT-02 原审批接续** | `110024325a303fe986dcf3019f22fdffe306c503` 两笔脱敏报销接续（回执 `6dacb3ea4e378f521f2dfc9b9115492cb212c0f96fe8d045868789196b94fa08`）；`c6fa65eaa40b3727bbcb1285ce79f8d7f634c1bf` 两笔零星费用接续（回执 `ce33f6d32aa4983588f2cb34284a98fe2492f0c70b571e8145e343bafdaa0809`）；中断重放 `0cf33869...` 与 8 份签名恢复 `a191ecc8...`。 | 最终冻写后按同判据复查在途映射。 |
| **CUT-05 停写与恢复** | 第三实例写后 TLS 物理备份恢复完整保留 7 条签批、2 条切换审计、6 条下载审计，381 表一致（回执 `4cd39bab44520da0b6b8c94e251f7396a71aa6b368f23c2a3b2ecf9a5e84630c`）。`5c679800851f4863f2b990e295b62cfa02313e7c` 补证断点续迁 296→329、审计故障重试与合同清单分账一致。 | 正式窗口按精确候选绑定连接池与通知。 |
| **CUT-06 自动备份及对象恢复** | 日备 dump 与隔离恢复一致；成都非生产 COS 版本桶 86B 对象软删除与版本恢复逐字节一致（SHA-256 `2080fa4d014ea9583998aee303068912e3bdbafe2bb6225a74735467f7132584`，回执 `b461981e...`）。 | 切换后继续核验正式自动备份与恢复。 |

### 普通付款 329 全量安装后的恢复接续

- 精确应用 `7b69da5d576e47cfc7c36312c3283592b0864297` 在无网络 PG16 完成 329 条迁移，按 `pre-data` / `data` / `post-data` 分段恢复（绕过单事务 `RegisteredFundTransfer_consistency` 触发器阻断），标准账本摘要 `3e88a4a2ad3ebb128572fafd29f08a816bada6d61795ce35c6c8a4b73ba08bd2` 与原件逐字节一致，完成连接冻结（503）、切换重放与解除冻结签批验收（绿灯回执 SHA-256 `4c9278c14e151b9c4447e20ec05e177bf9f08887c80789a7707993acbdc6bb07`）。

---

## 二、Issue #427：停服切换包与合成容灾实验（2026-11-29 – 11-30）

### <a id="427-cutover-packet"></a>`#427` 停服切换包（`2026-11-30-issue-427-cutover-packet.md`）

- **定位与授权**：记录 `197 → 354` 正式停服升级包准备状态（最终已于 `2026-12-04 00:49` 完成 197→354 生产迁移并由 `2026-12-07` `5cb42196b` 推进至 356）。
- **核心交付与演练证据**：
  - `2a3733b456bbc651ebac9c1fb0fd1f71ea8bf61c`（PR `#438`）在真实副本从 **197 升至 354** 条迁移，完成 7 项归档安装、4 账号 TLS 鉴权与 62 张表回读，导出恢复 387 项一致；
  - `7c508676ab883801c1c14362a6567e120bcd5085` 撤销应用账号对 7 张清分表的直接增删改并授予两个受控函数执行权；
  - `frozen-migration.py --frozen-migrate` 接入 `postgres` peer 维护安装路径（见 [`production-db-backup-identity.md`](../../runbooks/production-db-backup-identity.md)）；
  - 核定生产日备切换后 `jiangkong-20261202-030001.dump`（`3,121,409` B，SHA-256 `4dbd0ca91450ca35edcc42971e896f67262c071da09d6f15ba2899e1ee5ed19c`，`pg_restore --list` 4,133 条）；
  - 明确 6 步停服切换顺序与写后故障**仅前向修复**原则（严禁旧备份覆盖放写后事实）。

### `#427` 合成逻辑捕获与时间点恢复实验（`2026-11-29`）

1. **原生逻辑变更捕获（`evidence/2026-11-29-issue-427-logical/receipt.md`）**：PG16.15 `wal_level=logical`、`test_decoding.so`（入口 `run.sh` SHA-256 `734a00349e562cb76fd7a0f99ba3d649f83ef093da5f4855910ad7ae06c6078b`），验证同事务 `INSERT/UPDATE/DELETE` 捕获与回滚隔离，两次 `peek` 与 `get` 字节 SHA-256 一致（`a31b6d56c8e6e2196ce6f3f737df51cc753d3e6702840e38b1ba648153a1227e`）。
2. **原生 PITR 时间点恢复（`evidence/2026-11-29-issue-427-pitr/receipt.md`）**：`run-synthetic-sixth.sh`（SHA-256 `26326a2ae1628551660c08fa4cea9e4bf2646f298dd3c278e519091efc9285e4`）完成 `pg_basebackup` + 命名恢复点 `jg427_target`（`0/4000380`）+ WAL 回放，精确恢复目标点前已提交数据并剔除回滚与目标点后变更（`passed.log` SHA-256 `1b0a853a28e60973b44c361ca4cc13f323519395aa69209a9414ee68e27ebf14`；另标注旧 `invalid-false-pass.log` 无效）。
3. **353 core 后 F 物理备份诊断（`evidence/2026-11-29-issue-427-pitr/core353-f-first-failure.md`）**：候选 `fb89d50f89dbe5c0ce609deb94fd2327676dc075` 在 `pg_basebackup -X stream` 等待 checkpoint 完成期间命中 180s 超时后，增加 `--checkpoint=fast` 复验 353 迁移及 26 表摘要全量恢复通过（退出码 0）。
