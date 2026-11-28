# 353 跨公司退款隔离角色：权限核对草案

状态：未形成完整可执行授权清单；不能以此启动真实 353。用途仅为一次性合成数据库中的受限验收，不描述或修改生产权限。

## 已验证的现状

- `cb01fb4155705e2897b1904faa6912980672eebd` 的真实 353 诊断中，`jg_task01_runtime` 对 `PaymentRequest.id`、`PaymentRequest.projectId`、`PaymentExecution.id`、`PaymentExecution.paymentRequestId`、`PaymentExecutionRefund.amountCents` 的 SELECT 均为 false。授权函数返回 `PAYMENT_RUNTIME_READ_REQUIRED`。该结果仅描述该临时数据库。
- 现有 `services/api/prisma/task16-baseline-access.json` 的 runtime 列清单包含前四项，没有 `PaymentExecutionRefund`。该清单是 Task16 的既有受控验收基线；它不是本案完整授权，也不能据此声称生产角色当前拥有这些权限。
- `issue426-company-refund-projection.pg.spec.ts` 的 application 客户端执行 `PaymentRefundService.recordRefund`，随后读取项目、公司和明细并导出；它既执行资金/退款写入，也执行只读投影。将写入替换为 owner 会改变本案验收范围。

## 已从调用链核对的必要动作

| 事实/对象 | 本案直接动作 | 现有依据或缺口 |
| --- | --- | --- |
| `PaymentRequest` | 读取；更新 `paidAmountCents`、`status`、`updatedAt` | Task16 runtime 列清单已有读取及这三个更新列；实际 Prisma 默认返回列还须对照当前 schema |
| `PaymentExecution` | 按付款关联读取并锁定原实付 | Task16 runtime 列清单已有部分读取；行锁需要核对 PostgreSQL 权限及新增 schema 列 |
| `PaymentExecutionRefund` | 查幂等、读取退款、插入实际退款事实 | Task16 清单未覆盖；必须逐列核定 SELECT/INSERT，不授 UPDATE/DELETE |
| `RegisteredFundAccount` | 读取收款账户；按 `writeRevision` 更新并发版本 | Task16 有部分读取，无该更新列；需要单独确认列权限和触发器 |
| `FundAccountBalanceRegistration`、`FundAccountSourceBatch` | 读取当前登记和来源；追加退款登记与来源 | Task16 有逐列 SELECT/INSERT；当前 schema 新列与 Prisma 返回列须补全对照 |
| `RegisteredPaymentFunding` | 根据原付款读取账户关联 | 本案调用仅需 `executionId`、`accountId`，仍须验证受控函数与列 ACL |
| `AuditLog` | 追加退款/导出审计 | Task16 有逐列 SELECT/INSERT；不得授 UPDATE/DELETE |
| `User`、`UserPosition`、`Position`、项目可见性及公司角色关系 | 验证财务身份、项目/公司授权、导出口令 | 逐个服务读取和 Prisma 选择集仍待核对；密码列不得因宽表读取被顺带扩权 |
| `OperatingFact`、`OperatingImpactEntry`、项目/公司关系及资金投影相关表 | 项目/公司汇总、退款明细、导出 | 逐条查询与选择列仍待核对；Task16 清单不能覆盖所有新增表 |
| 三个 `jg_read_payment_*_v1` | 受限角色执行额度和更正投影读取 | 使用 `payment-financial-runtime-grants.sql`，先满足五项列权限检查，不授 PUBLIC 或 grant option |
| `PaymentExecutionCorrection` 三段冻结快照 | 不直接读取 | `originalSnapshot`、`reversalSnapshot`、`correctionSnapshot` 对受限角色必须保持不可读；使用受控函数 |

## 装配和撤销约束

1. 使用本批一次性数据库内的受限登录角色；先记录相关表、列和函数 ACL 的精确基线、角色属性及 PUBLIC/grant option。不能修改生产角色，也不能把验证角色结果标为生产授权。
2. 以 Task16 已有逐列白名单为上限选取本案需要的部分；将退款新增、账户版本更新和投影新增表逐列列出依据后显式加入。禁止把 `businessReadGrantSql` 的测试限定宽表读取作为本案清单或生产配置。
3. 原用例同时保留受限客户端身份、项目/公司视图、实际退款、2000 分回流、明细/导出和无权访问断言。必须显式验证隐藏快照直接读取失败，且无 PUBLIC 或 grant option。
4. 在失败、超时和成功路径均按本批 ACL 差集撤销，仅撤销本批新增权限；验证精确恢复到原始 ACL。保留原生 353 安装后的账本、身份、#435 分支、守卫、角色和 postmaster/容器卷清理回执。
5. 完成逐列清单后，先做可证伪宿主测试及独立最小角色测试，包括缺一项权限的拒绝、不可读快照、无 grant option 和清理恢复；再单批运行原生 353。权限不足应记录固定对象/操作分类，不输出用户数据、SQL 参数或凭据。

## 拆分后的候选范围（待逐列核验）

本轮已批准以 owner 客户端调用真实 `PaymentRefundService.recordRefund`，在同库建立实际退款与资金事实；受限客户端执行原有项目/公司视图、退款明细、导出和无权访问断言。该证据不覆盖受限客户端登记退款。PAY-15 / A15 的受限 HTTP 退款写路径继续作为独立最终验收，须按最终候选的服务、授权和迁移差异核对旧 #425 证据或重验。

- #425 的 `task398-text-direct-330.patch` 是真实受控验收材料：对 `PaymentExecutionRefund` 逐列 SELECT/INSERT、仅对 correction 的 `paymentRequestId/status/amountDeltaCents` 授 SELECT，并检验不得 UPDATE/DELETE 或写入其他付款类型。拆分后本案不需要 #425 的退款 INSERT，也不应复制 #425 的写入授权。原 17 个退款读取列尚不含 #435 的 `companyTransferIncomingEventId/companyTransferReturnEventId/companyTransferDebtCorrectionId`；是否需要该三列取决于本案真实 Prisma 读取形态，不能直接照搬旧清单。
- `task398-competition-runner-331.patch` 的 `PaymentExecution.id` UPDATE 是服务执行 `FOR UPDATE` 所需的限定锁列，既有原付款守卫禁止更改 id；拆分后 owner 执行退款写入，必须先核对 runtime 的投影链实际是否需要行锁，再决定是否授予此列。该补丁另有为更正业务读取三段快照的资格，本案严禁照搬。
- 导出调用 `AuthService.confirmPassword` 的 `User.findUnique` 没有 `select`，因此不是只读 `passwordHash` 一列；当前 Prisma 实际返回的全标量和 `AuditLog` 的有限 INSERT 列必须纳入验证。敏感列只在隔离角色内按真实调用需要授予，不写入回执。

### 已能逐列确定的只读下界

拆分后，本案 runtime 的 `PaymentExecutionRefund` 使用以下 8 列进行原生 SQL 发现、汇总、公司归属及明细排序：`id`、`executionType`、`paymentExecutionId`、`projectId`、`accountId`、`amountCents`、`receivedAt`、`createdAt`。这些查询不需要 `PaymentExecutionRefund` 的 INSERT、UPDATE、DELETE，也不需要全部退款标量列；不能把 #425 原写侧的宽于此的字段列表直接当成读侧最小权限。

数据库函数授予脚本另外要求 `PaymentRequest.id/projectId`、`PaymentExecution.id/paymentRequestId` 和 `PaymentExecutionRefund.amountCents` 已有 SELECT。以上是明确下界，其他项目、经营事实、资金视图、身份和审计列仍需补齐；因此它不是可直接执行的完整 ACL。

### 已核对的身份与审计部分

`CompanyRoleResolverService` 需要 `User.id/isActive`、`UserPosition.userId/projectId/positionId` 和 `Position.id/key`；`ProjectVisibilityService` 对 `UserPosition`、`Position`、`ProjectMember` 使用未指定 select 的 Prisma 查询，因此还需要它们的当前全部标量：

- `UserPosition`: `id,userId,positionId,projectId,createdAt`。
- `Position`: `id,key,name,createdAt,updatedAt`。
- `ProjectMember`: `id,projectId,userId,positionKey,createdAt`。
- `ProjectRosterMember`: `userId,projectId`（本案 groupBy/where）。
- 导出口令的 `User.findUnique` 未指定 select，需要当前所有标量：`id,phone,name,departmentId,wxOpenid,passwordHash,mustChangePassword,sessionVersion,temporaryPasswordExpiresAt,recoveryCodeHash,requiresChairmanManagement,lastLoginAt,isActive,signatureFileId,createdAt,updatedAt`。这是实际 Prisma 返回边界，在一次性合成角色内须单独列出，不可泛化为生产权限。
- `AuditService.record` 的 create 需要 `id,actorUserId,action,businessType,businessId,metadata` 的 INSERT；未指定 select 的返回需要当前 `AuditLog` 全标量 SELECT：`id,actorUserId,action,businessType,businessId,ipAddress,userAgent,metadata,createdAt`。禁止 UPDATE/DELETE。

项目/公司投影的其余表及关联 where/join 列尚未全部核对。为避免以部分清单发放宽权限，本草案不附执行授权脚本。
