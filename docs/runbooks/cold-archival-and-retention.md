# 冷数据归档与长期留存治理手册

> 对应需求：`#663`（Wave 3A：经营投影增量物化、流式导出与长期冷归档治理底座）
> 安全等级：**T1（涉及生产库写入与私有 COS 归档，任何 `--apply` 必须经所有者明确确认）**

## 1. 适用范围与绝对红线

本工具 [archive-cold-records-to-cos.mjs](../../scripts/ops/archive-cold-records-to-cos.mjs) 仅允许处理以下 **3 张运维/历史日志类表**（代码内写死白名单，任何其他表名会立即 fail-closed 拒绝）：

| 白名单表名 | 筛选口径（严格早于截止时间） | 默认保留期（最低红线） | `--apply` 默认动作 | 保护说明 |
| --- | --- | --- | --- | --- |
| `RefreshToken` | `"expiresAt" < now() - 保留期` | 30 天（最低 7 天） | 加密归档 COS 并验真后分批清理 | 绝不触碰任何有效或保留期内的登录令牌 |
| `DutyNotificationOutbox` | `"status" IN ('dispatched', 'dead') AND "updatedAt" < now() - 保留期` | 90 天（最低 30 天） | 加密归档 COS 并验真后分批清理 | 绝不触碰 `pending` / `processing` 队列任务 |
| `AuditLog` | `"createdAt" < now() - 保留期` | 365 天（最低 365 天） | **仅导出加密快照到 COS，默认不删库** | 仅显式附加 `--allow-audit-prune` 时才清理非受保护日志，且永久排除数据库触发器保护的财务不可变审计行 |

> [!CAUTION]
> **绝对禁止归档或清理任何活跃业务与财务表**：
> `OperatingFact`、`OperatingImpactEntry`、`Contract`、`ContractVersion`、`Settlement`、`PaymentRequest`、`PaymentExecution`、`PaymentExecutionRefund`、`PaymentExecutionCorrection`、`ExpenseClaim`、`Project`、`ApprovalInstance`、`FileObject` 等全部业务主表永远保留在线上库与全量备份中，本工具硬编码拒绝任何非白名单表。

## 2. 零丢数安全机制（Fail-Closed）

1. **默认 `--dry-run`**：未显式传入 `--apply` 时只做只读统计并输出 JSON 预检报告，不写数据库、不写 COS、不删任何行。
2. **本地回读核验**：每张表按 `(时间列, id)` 游标分批导出为 `NDJSON.gz` 临时文件（权限 `0600`），落盘后立即本地 `gunzip` 逐行解析回读，核验行数与 `SHA-256` 摘要 100% 一致。
3. **私有 COS 加密与双验真**：复用 [cos-backup-transfer.mjs](../../scripts/ops/cos-backup-transfer.mjs) 的 `uploadAndVerify`：
   - `PUT` 强制 `x-cos-server-side-encryption: AES256`、`content-md5` 与 `x-cos-meta-sha256`；
   - `HEAD` 核验字节数、SHA 元数据与 AES256 加密头；
   - `GET` 完整拉回重算 `SHA-256`，并同步上传与验真配套 `.manifest.json` 回执；
   - **任何一步校验失败立即报错退出，绝不执行任何 `DELETE`。**
4. **精确主键分批清理**：仅按已验真归档文件内的确切 `id` 列表分批执行（默认每批 `1000` 行），并再次叠加原时间与状态条件，防止长锁与误删。

## 3. 操作步骤（生产写入须先获所有者确认）

### 步骤一：只读预检（可随时执行，零写入）

```bash
node scripts/ops/archive-cold-records-to-cos.mjs \
  --dry-run \
  --database-url "$DATABASE_URL"
```

核对输出的 JSON 报告中各表 `candidateCount`、`cutoffIso`、`plannedArchiveObjectKey` 与 `prunePlanned`。

### 步骤二：归档执行（需先确认全量库备份有效并获所有者批准）

```bash
# 默认模式：RefreshToken / DutyNotificationOutbox 归档验真后分批清理；AuditLog 仅做加密冷快照不删库
node scripts/ops/archive-cold-records-to-cos.mjs \
  --apply \
  --env-file /etc/jiangkong/db-backup.env \
  --database-url "$DATABASE_URL" \
  --cos-prefix cold-archives
```

仅当年度合规审计归档已核验完毕且获所有者书面授权时，才可针对非不可变审计行附加 `--allow-audit-prune`。

### 步骤三：归档抽检与恢复核对

使用既有备份传输脚本拉回归档与清单并核对 SHA-256：

```bash
node scripts/ops/cos-backup-transfer.mjs download \
  --env-file /etc/jiangkong/db-backup.env \
  --object-key "<manifestObjectKey>" \
  --sha256 "<manifestSha256>" \
  --file /tmp/cold-manifest.json

node scripts/ops/cos-backup-transfer.mjs download \
  --env-file /etc/jiangkong/db-backup.env \
  --object-key "<archiveObjectKey>" \
  --sha256 "<archiveSha256>" \
  --file /tmp/cold-archive.ndjson.gz

gzip -dc /tmp/cold-archive.ndjson.gz | wc -l
```

## 4. 长期演进规划备注（#663 边界说明）

- **宽表存储参数调优**：Migration `#386` 已为高频更新宽表 `ContractVersion`、`ApprovalInstance`、`PaymentRequest` 启用 `fillfactor = 80` 与更敏感的 `autovacuum` 阈值（`scale_factor = 0.05`、`threshold = 20`），配合 HOT 更新抑制表膨胀。
- **`AuditLog` 按年声明式分区**：当在线 `AuditLog` 行数突破百万级时，基于本工具的年度冷快照基线，另开独立维护窗口执行 `AuditLog` 按年 `RANGE` 分区切换。
- **文件独占绑定二期演进**：`FileBusinessBinding(fileId PK)` + 按 `fileId` 分片锁需同步更新既有 SHA-256 闭包触发器，严格遵守红线不混入 `#663`，保留为独立 T1 子项；一期 41 个部分索引（Migration `#382`）已先消除全表扫描。
