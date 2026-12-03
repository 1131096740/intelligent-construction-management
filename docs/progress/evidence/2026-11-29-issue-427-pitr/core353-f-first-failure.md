# 353 core 后 F 物理备份：首批失败回执

- 应用候选 `fb89d50f89dbe5c0ce609deb94fd2327676dc075`，原 353 installer SHA-256 `af76866f5f357431e87c306efa7ddc5914e1b6e7dabd691467e8e7f17fdea0fb`；单用途 entry `799f1a91665aab5a71065001246ad312e697316e25adde903149ec1e86bc8ce4`、helper `7c5af09b0bc6d78fa758fa54fac0d6283a9a16c43da91103b6af31b4bc510ceb`、launcher `7f0f1a2ffa692bdeccd85bd7a61bbdd3287d20589ddb02b9a83774e177c9345b`。
- 运行镜像 `sha256:bd3b83cb7f3beb13a152c1dfe5e1b91a6d66e612a6bec2ffc790cf18de6270`，构建上下文 `e9a44e2ff623ffc05bf8f306b3fcf4c7aeb67d5e603a50f46374cbaf47823be8`；宿主原入口装配通过。原始回执 `/private/tmp/jg427-f353-run.log` SHA-256 `1e19681ecb0f2e9b2f386527a73fe071534fb54d9b3a545500983cab63b523bb`，退出码 `/private/tmp/jg427-f353-exit-code` 为 1。
- 原合成 core 两组分别 1 通过 / 7 跳过、1 通过 / 0 跳过；接续 F 备份首败 `F_BACKUP_PG_BASEBACKUP_FAILED`，未达到恢复与 26 表对账。原 353 `grants`、`guards`、`revoke`、`revoked`、`role_cleanup` 均通过；helper 清理失败列表为空；容器退出及 tmpfs 清理由运行回执记录，现场复核该容器和宿主 postgres 均不存在。
- helper 对 `pg_basebackup` 的 `spawnSync` 固定 180 秒并把所有异常归一化为同一错误；运行时采样显示进程约 3 分钟后结束，**不能仅凭此断定超时或 checkpoint 原因**。该调用使用 `-X stream`，未显式指定 checkpoint；镜像内 `pg_basebackup --help` 证实支持 `-c fast|spread`，但本批未留安全分类日志，实际等待原因未知。
- 诊断改动仅新增固定白名单分类（超时、缺客户端、信号、HBA、认证、权限、连接或其他），不保存原始 stderr、不改超时或备份参数。其宿主测试已验证不会回显原始信息；该改动未运行数据库，也不证明假设。
- 本批仅隔离合成业务，不覆盖对象文件、外发或旧版本降级；失败不构成 F 恢复通过，更不能解除 #427 放写阻断。镜像为本批 `jg427-f353` 标签材料，暂保留用于定位，未清理任何未知资源。

## 一次白名单分类诊断

复用同一 fb89 材料和本任务镜像，备份参数及 180 秒超时不变；诊断 helper `0102be6f9d385dbcdea14059b2c99a27467e955575524cca24012d5ef0fe8a31`、entry `0c608ff96bf6058410c8ab274bee1f36577ad7658fa2f8e309c5be7256435b09`、launcher `51138a32aa967e1c72ec2dfc25e987feea5e12f3af3194300a07de2ceee95996`。原业务两组 1/1，跳过 7/0；F 备份失败的固定类别为 **`TIMEOUT`**，退出 1，未执行恢复。回执 `/private/tmp/jg427-f353-diag.log` SHA-256 `fe720be9084730d339daff4ea0692ea408da5d18b6e0824d147e7351cd371659`；退出码 `/private/tmp/jg427-f353-diag-exit`。

原 353 `grants`、`guards`、`revoke`、`revoked`、`role_cleanup` 通过，helper 清理失败列表为空，容器退出及 tmpfs 清理由回执记录；现场核实对应容器与宿主 postgres 均不存在。超时类别不证明具体等待点或 checkpoint 原因；不得把该诊断当作 F 恢复通过。

## 一次备份阶段采样诊断

复用相同 fb89 镜像和原 180 秒上限，进度 helper `c745a51219c5fbef7855bbe7490f7bb10ea000a986f37b937c14a65624c9e07c`，entry `4ebd75a70c976974494b3c748467370c42ac2ea08ae1ed5a63969692b8600c2c`，launcher `045c8f336a3eeb2ae0a90a7f649909ee3d10da0ce96f79e68f55bc4fc62eb05a`。35 次服务端白名单采样均成功，全部为 `waiting for checkpoint to finish` / `IPC`，最后一次单调时间 175.357 秒；随后 `TIMEOUT`、退出 1。该结果证明当次观测期间服务端等待 checkpoint 完成，不证明 checkpoint 深层原因，也不代表恢复通过。

原业务两组各 1 通过（跳过 7 / 0），353 的 grants、guards、revoke、revoked、role_cleanup 均通过，helper 清理失败列表为空。回执 `/private/tmp/jg427-f353-progress.log` SHA-256 `1174470cbc14059982ea50e7bf54fae83111a1de1135fc71e2143fa09b77b21f`，退出码 `/private/tmp/jg427-f353-progress-exit`；容器退出/tmpfs 清理由回执记录，现场复核该容器及宿主 PostgreSQL 不存在。

## 隔离快速 checkpoint 复验

基于前述采样证据，隔离备份仅增加 `--checkpoint=fast`，保留 `-X stream`、180 秒上限、进度采样和原守卫。fb89 同一镜像、原 installer `af76866f5f357431e87c306efa7ddc5914e1b6e7dabd691467e8e7f17fdea0fb`，helper `9b010959bdb2fe5f423608d1a387adfa6021b5c4a4e2bca24d09c090a77bee3e`，entry `4ebd75a70c976974494b3c748467370c42ac2ea08ae1ed5a63969692b8600c2c`，launcher `39f0f96df451f137e8ab019c68b0691fbc59ba5dfc82889d1ee1d7aa2fe53f99`。

原 core 两组各 1 通过（跳过 7 / 0）；F 物理备份与同版本独立数据目录恢复完成，成功迁移数 353，限定 26 张表摘要一致。该批备份进度采样为 0，不能据此报告 checkpoint 实际阶段或备份耗时。原 353 grants、guards、revoke、revoked、role_cleanup 均通过；helper 清理失败列表为空，回执记载外层 postmaster 停止及 tmpfs 清理，现场核实本容器与宿主 PostgreSQL 不存在。退出码 0。

原始运行回执 [core353-f-fast-original.log](core353-f-fast-original.log)（亦保留于 `/private/tmp/jg427-f353-fast.log`）SHA-256 `e1700c64bb8c627a865c9d1026dff350cc8c0d02e91293b4262cff92282ecbfb`，退出码 `/private/tmp/jg427-f353-fast-exit`。本次是同版本合成 F 全量终态恢复，owner 仍能连接 postgres 管理库；仅覆盖所选表，不证明全域数据、文件、外发、旧系统降级或生产性能，也不能解除 #427 写后回退及放写阻断。

原运行回执绑定应用 `sourceSha=fb89`，但**未在回执中绑定 helper 字节摘要**；上述 helper SHA 来自启动前独立宿主校验，不应表述为运行时自证绑定。原 core 业务连接使用 owner；受限角色用于原退款 guard / 授权资格核验，26 张表由专用只读角色对照。第一组原业务保留 7 项跳过，不能记作全量通过。

## 实际隔离材料归档

以下三份为运行前留存 staged 文件的逐字节副本，归档后 SHA-256 与上文记录一致：

| 材料 | 归档文件 | SHA-256 |
| --- | --- | --- |
| F 备份 helper | [core353-f-fast-helper.original.cjs](core353-f-fast-helper.original.cjs) | `9b010959bdb2fe5f423608d1a387adfa6021b5c4a4e2bca24d09c090a77bee3e` |
| 业务入口 | [core353-f-fast-entry.original.cjs](core353-f-fast-entry.original.cjs) | `4ebd75a70c976974494b3c748467370c42ac2ea08ae1ed5a63969692b8600c2c` |
| 宿主 launcher | [core353-f-fast-launcher.original.sh](core353-f-fast-launcher.original.sh) | `39f0f96df451f137e8ab019c68b0691fbc59ba5dfc82889d1ee1d7aa2fe53f99` |

launcher 保留当时 `/private/tmp` 绝对路径，仅作原始材料查阅，不是可直接执行的发布脚本。其依赖 fb89 的原 `run-core-payment.sh` 和 333→353 staged installer（原 installer 摘要 `af76866f5f357431e87c306efa7ddc5914e1b6e7dabd691467e8e7f17fdea0fb`）、完整备料和上述同源镜像；不是独立可运行包。launcher 保留原 installer 与镜像/上下文检查，entry 和 helper 使用运行前核对的只读挂载。运行回执没有自行记录 entry/helper 文件摘要，归档文件与启动前校验一致不等于运行时哈希绑定证明。材料仅限合成隔离演练，不构成生产操作授权或通过结论。
