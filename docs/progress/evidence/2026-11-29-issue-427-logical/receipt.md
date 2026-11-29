# #427 原生逻辑变更捕获：合成隔离回执

本轮只验证 PostgreSQL 原生逻辑捕获和重复读取，不是业务数据导出、幂等重放、文件同点恢复或生产验证。未连接生产，未更改产品代码或 Schema。

第三批入口 [run.sh](run.sh)，SHA-256 `734a00349e562cb76fd7a0f99ba3d649f83ef093da5f4855910ad7ae06c6078b`；脚本为一次性无网络容器指定本机 PG16 镜像 `sha256:75adc2a65806c96bc0e59030230bfe3f1c1b0d6d8f8181a8913e2b8b53bdc166`，启动前校验 [test_decoding.so](plugin-check.txt) 存在及 [挂载配置](tmpfs.json)，运行中 `/proc/self/mountinfo` 确认 [父目录及 PGDATA 为 tmpfs](runtime-mountinfo.txt)。服务版本 `160015`、`wal_level=logical`；仅使用隔离 PostgreSQL owner。结果 [result.txt](result.txt) 记录退出 0、容器删除；未保存独立宿主 PostgreSQL 进程复查输出，不能据此证明宿主无 postgres。启动时容器 ID 和镜像 inspect 未单独绑定到该回执；镜像标识为脚本声明和本地材料记录，不能称为运行时独立绑定。镜像仅复用，未清理未知资源。

在逻辑 slot 创建后记录 B=`0/1522EB8`。一笔合成事务跨两表执行 INSERT、UPDATE、DELETE 后 COMMIT；另一笔 INSERT 回滚。输出的 5 条记录为同一 xid `735` 的 BEGIN、INSERT、UPDATE、DELETE、COMMIT，COMMIT 与 F 为 `0/1523000`，回滚行 999 未出现。默认 replica identity 下本例 UPDATE 输出新值，DELETE 输出主键；未验证 FULL 前像或所有表。

两个独立连接 [第一次 peek](peek-1.json)、[再次 peek](peek-reconnect.json) 与 [get 消费](consumed.json) 字节一致，SHA-256 均为 `a31b6d56c8e6e2196ce6f3f737df51cc753d3e6702840e38b1ba648153a1227e`；[第二次 get](consumed-again.json) 为空，`confirmed_flush_lsn` 从 `0/1522EB8` 推进至 `0/15230B0`。这是同一存续实例中的读取与 slot 推进结果；它不证明跨崩溃 exactly-once、接收端持久化、重复应用幂等或通用业务重放。

首批在 SETUP 阶段遇到容器未运行错误，退出 1 并删除容器，保留 [结果](first-failure-result.txt) 与 [首错](first-failure-launch.log)；仅凭留存日志不能确定容器退出的具体原因。第二批留存 [结果](second-result-limited.txt) 仅记录 DONE、退出 0 和容器删除，主体断言输出未归档，不能独立核对，也没有运行中挂载证明；第三批保存捕获输出及运行中挂载检查。

逻辑解码只证明本次选定表与语句；DDL、序列、大对象、对象文件、外部付款及通知等不在本次验证。是否可用于现网仍需核目标环境配置、连续捕获、持久化和独立授权，不由此解除 #427 放写阻断。
