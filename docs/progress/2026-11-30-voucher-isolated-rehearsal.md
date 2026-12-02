# 付款凭证隔离演练记录

这是未提交工作树的探索性证据，不是生产验收或原始 37da 标准部署通过的证明。数据库副本、角色和 ACL 材料为分时采样；测试使用无网络容器、非超级用户数据库 owner 和实际 runtime 角色，经营账测试密钥仅在隔离副本替换为虚构值。

以包含必要探索性安装调整的 197→353 路径恢复后，应用本地 354 候选；合成付款 HTTP 测试的 Jest 退出码为 0。测试完成三笔付款、上传凭证，同一付款的两个不同文件并发绑定返回 201 和 409 且只有一条绑定；非上传者的已授权财务人员成功下载，未授权用户被拒绝。测试后的容器已删除。为定位凭证行为，恢复副本测试未断言聚合待办视图；数据库、文件和角色材料也未证明同一生产快照。

通过时的 SHA-256：

- 测试文件 services/api/src/database/task16-shared-standard.http.pg.spec.ts：c0c15a4dec6c6ca397e89d62ffff046a56b81e782d4c1d8f2d4f310d8f5339ca。随后清除了诊断日志和异常包装，清理后文件摘要为 4421ac88083e654a313c13fd4c6988c941d4dcbf4b43ea074bbf9a168bb540de；清理后未重跑。
- services/api/prisma/run-restored-voucher-rehearsal.py：676886ed7edf3a345607b44b52cc67d3a36452b04006d9937bc1c30e1a5ccb47。它是依赖固定本地临时材料的探索脚本，不是生产入口。
- services/api/prisma/migrations/20261130010000_registered_payment_voucher_runtime_v2/migration.sql：59a49599e7ea4b6c22379df9352e7522891a0f129d4a90bffe0f6b3d3e266ec4。
- services/api/prisma/registered-voucher-tls-admin.sql：7e853594bcc8c7afe0bd17e484cd1da05cb3ffd73947831f2f423ee7e708e8f0。
- services/api/src/file/file-business-binding.ts：4279241b05b1a623b24105f83333c55d5e21961ab53882249e292778cd6588e4。

354 为 Prisma 显式写入 createdAt 增加该列 INSERT 权限，使用已确认的可信后端作为办理人权威。管理员 TLS helper 与 354 分开提交，调用方必须先固定目标集群；现有 197→353 安装阻断不能依靠 353 后迁移解决。正式链需要完成受控阶段安装、角色及授权适配、固定最终依赖、独立审查和最终验证。

独立审查后，354 增加对管理员 TLS helper 的 owner、源码、函数属性和 ACL 自证明；新文件 SHA-256 为 5901407d08295dff020bdedd8ed4cb4e64fc1a03eab3f5ae294c4cecc8eddffb。在无网络虚构 PostgreSQL 中，从新迁移提取实际谓词验证合法 helper 可通过、owner/源码/ACL 漂移分别被拒绝。新 354 尚未重新完成上述真实副本和业务正控。读取函数已撤销 PUBLIC EXECUTE，但 CREATE OR REPLACE 保留的其他命名角色现有授权仍需核实；并发测试仅覆盖同一付款争用两个文件，未覆盖同一文件争用不同付款。

随后在现有测试中增加同一文件同时绑定两个不同付款执行的断言，要求一个成功、一个冲突且数据库仅留一条绑定。当前测试 SHA-256 为 72e00a1f8dacede7206337759df459b895e2b416824dd17575178e9baa3035e4；仅执行测试文件加载和无关的单项 smoke，新增竞态尚未在 PostgreSQL 执行。上次恢复副本检查点位于已清理容器的 tmpfs，未发现可复用的 353 数据库；须等待可用的隔离中间节点及最终候选实测。
