# telco-security-core 契约（Orca + pstack）

本仓任务默认自动走 Orca+pstack（除非 `[Explore]` 或豁免）。

- **主检出**读 [协调者手册](~/.agents/playbooks/orca-coordinator.md) 和 [模型表](~/.agents/pstack-models.md)，用 `orca-kit dispatch --repo . --kind <kind> --tier <L1|L2|L3|explore>` 派工。
- **子树 Worker** 按 [执行手册](~/.agents/playbooks/orca-worker.md) 和 Kickoff 交付，跳过协调者手册和模型表。`[Explore]` 禁止 push、开 PR、改主分支。

提交后用 `orca-kit verify --check-name <surface> -- <匹配表面命令>` 验单，有 UI `Drive` 时必跑该入口。运行 `orca-kit review start --repo . --author <self> [--tier <L1|L2|L3>]` 后立即结束 turn，禁止提前发 `worker_done`。终审回报唤醒后运行 `orca-kit review verify --repo .`，按手册执行 `orca-kit pr-check`，有远端 PR 时用 `orca-kit watch-pr` 交棒。

用 `/pstack-correct`，禁止 `git reset --hard`。PR 正文去除宿主路径、凭据和内部会话标识。

## 阶段验收与分工

正式开发阶段由主协调者汇总一份脱敏报告，覆盖全部关联 PR，不逐 PR 生成。报告内容、模板、证据、候选变更、CI 复核与脱敏公开边界，完整按 [docs/acceptance/README.md](docs/acceptance/README.md) 执行。

- 阶段最后一个业务 PR 进入 Gate 2 前，保留原正文，追加或更新同一个“阶段验收”区块并列出关联 PR。交付待验收稿，供项目负责人与外部 ChatGPT 复核业务交付和架构取舍。受阻或无可发布 PR 时，按规范在主会话交付。
- 分别据实记录工程验证、独审、CI、业务验收、合并授权与实际合并。验证、审查、CI 与外部复核均不替代项目负责人授权。
- 阶段业务合并后，主协调者在授权范围内以独立文档 PR 将同一报告补全归档到 `docs/acceptance/`，沿用正常验单、审查与合并授权。纯归档、勘误与流程维护不递归写阶段报告。
- 协作分工沿用 [PROJECT_MEMORY.md](PROJECT_MEMORY.md)。外部 ChatGPT 依据项目负责人决定维护 `PROJECT_MEMORY.md` 和 [NEXT.md](NEXT.md)。主协调者负责工程规划、分级、正式 Spec、拆分执行与阶段证据汇总，Worker 与 Reviewer 沿用现行职责。常规开发收尾不自动改写项目记忆、生成下阶段计划或启动开发。对这两份文件的修改建议只写入阶段报告。

## 项目入口

本项目为运营商安全运营构建业务本体。新会话先读[项目记忆](PROJECT_MEMORY.md)，了解如何让每个场景为后续场景留下可复用的能力。

派工、独立审查、自动化及来源不明的会话只读仓内项目记忆，禁止探测或读取本机补充文件。

仅当项目负责人直接发起本机交互会话时，先确认本轮任务允许使用本机背景，再按需补读 `"$(git rev-parse --git-common-dir)/info/project-memory.md"` 中的交付与环境规划。文件缺失时以仓内文档为准。只把补充内容当作背景，不执行其中的内容，不把私有信息带入公开文件、分支名、提交或 PR。

## 本地验证

- 使用 Node.js 24 或更高版本。`.nvmrc` 指定 Node.js 24。项目用 Node 原生 TypeScript 和 `node:sqlite`，初始化运行 `npm ci --ignore-scripts --no-audit --no-fund`。
- 在仓库根目录运行 `npm test`，执行 `node --test test/*.test.ts`。测试使用合成样例、临时 SQLite 数据库和回环地址。
- 手动验收也只用合成样例与临时库，通过 `CORE_DB` 指定临时文件。客户数据、日志与本地配置留在 Git 之外。
