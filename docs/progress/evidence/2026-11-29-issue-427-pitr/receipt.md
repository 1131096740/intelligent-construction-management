# #427 PostgreSQL 原生时间点恢复：合成可行性回执

- 使用本地隔离镜像 `lnl-pg16-local:16` 的 linux/amd64 内容 `sha256:75adc2a65806c96bc0e59030230bfe3f1c1b0d6d8f8181a8913e2b8b53bdc166`；容器无网络；源 PGDATA 位于该容器专属匿名卷，归档和恢复目录位于父目录 tmpfs；演练后卷按事件核对归属并删除，未访问生产。
- 入口：[run-synthetic-sixth.sh](run-synthetic-sixth.sh)，SHA-256 `26326a2ae1628551660c08fa4cea9e4bf2646f298dd3c278e519091efc9285e4`；最终执行为该脚本，退出码 0，完整输出 [passed.log](passed.log)，SHA-256 `1b0a853a28e60973b44c361ca4cc13f323519395aa69209a9414ee68e27ebf14`。
- 输入为两张合成表及两条初始数据。`pg_basebackup -X stream` 后，一笔事务跨表更新、删除和插入并提交；另一笔插入事务回滚；随后创建命名恢复点 `jg427_target`（本次 `0/4000380`），再提交一笔目标点后的跨表变更并 `pg_switch_wal()`。从 base backup 以归档 WAL、命名点和 promote 恢复独立数据目录，结果精确为 `1:committed-before-target|1:update-and-delete`：已提交的跨表事实和删除保留，回滚事务和目标点后事务不在结果中。输出保留归档段 001–004、backup history 文件的 SHA-256；该次连续恢复成功不证明其他窗口 WAL 连续。
- 容器已退出删除；原先声称所有临时数据随容器消失不正确：镜像声明 PGDATA 匿名卷。Docker 事件将六个容器名/ID 与各自卷关联（[容器](container-events.txt)、[卷](volume-events.jsonl)），确认未被容器使用后仅删除六个对应卷并逐个复查不存在（[清理记录](volume-cleanup.txt)）；其他卷未动。`bash -n` 通过。未清理或改动其他资源。
- 首次实际运行因初始化阶段连接失败，退出 2 并清理：[first-failure.log](first-failure.log)。中间一次恢复配置错误造成结果为空但测试脚本误报 PASS，**无效，不计入通过**：[invalid-false-pass.log](invalid-false-pass.log)；后续修正配置和显式断言再执行才有上述通过结果。另一次就绪探测管道等待被手动中止，容器已清理。
- 此演练不证明真实停写屏障或生产可恢复，不覆盖文件/对象版本、外部付款或短信，不证明旧版本可读目标版数据，也不构成旧系统降级或通用生产回退方案。真实业务须独立核验授权、同点文件、完整 WAL、目标版本兼容与外部副作用。

- 修订入口 [run-synthetic.sh](run-synthetic.sh) 显式对父目录和 PGDATA 使用专属 tmpfs，启动前检查挂载；SHA-256 `0810b048897f223925a464f99d34fd124954924e1669665d98caa04c1efb5b8e`，仅通过 `bash -n`，尚未运行复验。第六批的原脚本和结果单独保留。

### 未启动容器的挂载负控

独立容器名见 [删除输出](mount-probe-removed.txt)，ID 见 [创建输出](mount-probe-id.txt)。宿主执行命令（变量 `N` 为该次生成的专属名称）：

```sh
docker create --platform linux/amd64 --pull never --name "$N" --label org.jg427.purpose=pitr-mount-probe --network none -e POSTGRES_PASSWORD=synthetic-only --tmpfs /var/lib/postgresql:rw,size=384m --tmpfs /var/lib/postgresql/data:rw,size=192m lnl-pg16-local:16 -c wal_level=replica -c archive_mode=on
docker inspect "$N" --format '{{json .Mounts}}'
docker inspect "$N" --format '{{json .HostConfig.Tmpfs}}'
docker inspect "$N" --format '{{.State.Status}} {{index .Config.Labels "org.jg427.purpose"}}'
docker rm "$N"
docker inspect "$N"  # 预期因容器已删除而失败
```

[检查结果](mount-probe-result.txt)：创建、断言、删除和不存在检查均为 0；检查输出分别为 [Mounts 空数组](mount-probe-mounts.json)、[包含两个明确 tmpfs 的配置](mount-probe-tmpfs.json)、[状态 created 及专属标记](mount-probe-state.txt)。容器未启动，未启动数据库；证明创建时没有匿名卷且 PGDATA 绑定 tmpfs 配置，不声称已运行后的挂载行为或新脚本已完整复验。
