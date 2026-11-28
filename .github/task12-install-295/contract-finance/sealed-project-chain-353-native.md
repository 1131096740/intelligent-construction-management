# 353 同项目链原生入口

`run-sealed-project-chain-353-native.sh` 是 Darwin arm64 隔离验收入口。传入：`verify|run`、完整候选 SHA、PostgreSQL 16.15 材料清单绝对路径及 SHA-256、文档运行时清单绝对路径及 SHA-256、LibreOffice 包装器绝对路径及 SHA-256、历史归档准入文件绝对路径及 SHA-256。所有输入必须是调用者已准备并审阅的独立材料；不能用生产数据库或真实业务数据。

入口要求干净的准确候选工作树，生成与该候选绑定的 353 安装材料和 text-direct Task398 暂存脚本，从源码构建 API，然后交给原有 `run-seal-retirement-329-native.cjs` 执行 `--approval-archive-a08-chain-353`。后者校验暂存脚本及其依赖、原始业务规格、所有运行材料、前序迁移和历史归档的哈希。`verify` 只校验宿主材料，`run` 才运行隔离 PostgreSQL 业务与清理；运行前须按既定计划独占数据库资源。

同项目链中的临时表读取权限和其他限定性资格按原生驱动所记录的范围及撤销检查执行，不能称为生产角色权限。此入口依赖 macOS arm64、固定 PostgreSQL 和文档运行时及本机显式输入，目前不是托管 CI 自动验收。动态门清单中该规格保持未编排，直到相应 CI 编排和真实验收可证明；旧候选回执不证明新 SHA 已通过。
