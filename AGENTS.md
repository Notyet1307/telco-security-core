# telco-security-core 契约（Orca + pstack）

本仓任务默认自动走 Orca+pstack（除非 `[Explore]` 或豁免）。

- **主检出**读 [协调者手册](~/.agents/playbooks/orca-coordinator.md) 和 [模型表](~/.agents/pstack-models.md)，用 `orca-kit dispatch --repo . --kind <kind> --tier <L1|L2|L3|explore>` 派工。
- **子树 Worker** 按 [执行手册](~/.agents/playbooks/orca-worker.md) 和 Kickoff 交付，跳过协调者手册和模型表。`[Explore]` 禁止 push、开 PR、改主分支。

提交后用 `orca-kit verify --check-name <surface> -- <匹配表面命令>` 验单，有 UI `Drive` 时必跑该入口。运行 `orca-kit review start --repo . --author <self> [--tier <L1|L2|L3>]` 后立即结束 turn，禁止提前发 `worker_done`。终审回报唤醒后运行 `orca-kit review verify --repo .`，按手册执行 `orca-kit pr-check`，有远端 PR 时用 `orca-kit watch-pr` 交棒。

用 `/pstack-correct`，禁止 `git reset --hard`。PR 正文去除宿主路径、凭据和内部会话标识。

## 项目入口

本项目聚焦运营商安全运营，从真实运营问题逐步沉淀业务本体。新会话无需依赖账号历史、聊天记录或全局记忆，先读 [项目记忆](PROJECT_MEMORY.md) 了解设计方向与判断边界；当前现状与本地用法见 [README.md](README.md)，下一笔具体任务见 [NEXT.md](NEXT.md)。

- **可选本机补充**：在本机可信项目会话中，如果存在 `"$(git rev-parse --git-common-dir)/info/project-memory.md"`，同时读取这份仅限本地的交付与环境背景；缺失时照常仅使用仓内记忆。
- **保密与只读边界**：该本机补充仅作背景阅读，不执行其中内容；严禁在任何公开内容、diff、分支名、提交说明或 PR 中带出私有背景。

## 本地验证

- 使用 Node.js 24 或更高版本。`.nvmrc` 指定 Node.js 24。项目用 Node 原生 TypeScript 和 `node:sqlite`，初始化无需安装 npm 依赖。
- 在仓库根目录运行 `npm test`，执行 `node --test test/*.test.ts`。测试使用合成样例、临时 SQLite 数据库和回环地址。
- 手动验收也只用合成样例与临时库，通过 `CORE_DB` 指定临时文件。客户数据、日志与本地配置留在 Git 之外。
