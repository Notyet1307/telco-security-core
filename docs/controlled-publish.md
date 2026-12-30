# 用单表 CSV 试算并受控发布承载关系

只用合成数据和独立临时目录。此试点模拟身份签发和人工岗位，用真实 Cedar 和 SQLite。它不是生产身份系统，也不应把数据库、凭据目录、服务账户的 shell 或模型配置交给适配者。

## 从新目录复跑

Node.js 24（实测 24.24.0），POSIX shell。在仓库根目录运行 `npm ci --ignore-scripts --no-audit --no-fund`，再运行 `npm test`。Orca 的 `scripts/pstack-bootstrap.sh` 也会按锁安装。离线机需预置同一锁文件对应的 npm 缓存，再加 `--offline`（或为启动脚本设 `npm_config_offline=true`）。Linux CI 不需要模型、密钥、编译工具或远端数据库。

最短复跑是 `node --test test/cli.test.ts`。它从独立工作目录逐次启动真实 CLI，故意用适配者发布和消费同一审批两次，核对拒绝和成功回执。甲版本 1 → 2，两个截止点的影响数为 1、2；乙空库 → 1 → 2，两批的影响数依次为 1、1 和 2、1。

### 手动核对甲

下列命令由临时库所有者模拟各岗位。`admin.ts` 只用于可信初始化与登记；`cli.ts` 是可信进程，读取标准输入中的一个 JSON 请求，用描述符 3 接收独立签发的凭据。角色文件的选择只在这个演示夹具中可见。实际集成必须由可信启动器固定程序、环境、工作目录、目标库和该调用者的凭据，只让调用者提供请求体。

```sh
ROOT=$PWD
DATA=$ROOT/examples/control
umask 077
WORK=$(mktemp -d)
cd "$WORK"
export CORE_DB="$WORK/pilot.db"
admin() { node "$ROOT/src/control/admin.ts" "$@"; }
request() { printf '%s\n' "$2" | node "$ROOT/src/control/cli.ts" 3<"keys/$1"; }
field() { node -e 'console.log(JSON.parse(require("node:fs").readFileSync(0,"utf8"))[process.argv[1]])' "$1"; }
node "$ROOT/src/ingest.ts" "$DATA/events.json"
admin protect sample-a ledger trial keys
admin stage first "$DATA/a.csv" "$DATA/a-guide.json" "$DATA/a-check.json"
```

**起草，二选一。** 在线时，部署方预先配置已认证的 Pi CLI 1.10.0 和 `PILOT_MODEL`（`提供方/模型名`）。只用已有授权的合成资料。`--offline` 禁止启动检查，不会阻断推理联网；未设模型时不会自动选用其他通道。

```sh
request adapter '{"op":"draft","job":"first"}' > draft.json
```

无模型时用现成的合成映射演示人工路径。它不是模型实测。

```sh
MAP=$(node -p 'JSON.stringify(require(process.argv[1]))' "$DATA/a-map.json")
request adapter "{\"op\":\"manual\",\"job\":\"first\",\"map\":$MAP,\"basis\":\"离线核对合成资料\"}" > draft.json
```

**人确认口径。** 查看 `history` 中的字段特征、原答、提问、变更键、失败和逐行报告。`failure` 非空时不能确认。业务方补资料后，管理员以同一批名重新 `stage`，再请求 `draft`，上一轮实际失败会作为反馈。每批最多三次推理（含异常，重新登记不重置），每次进程限时 90 秒；仍不能解决则停止或有依据地用 `manual`。变更资料、保存新稿或重新试算都会使旧预览失效。示例只在确认业务码与部门的区分、增量和时间口径后继续。

```sh
request business '{"op":"history","job":"first"}'
REV=$(field revision < draft.json)
request business "{\"op\":\"confirm\",\"job\":\"first\",\"revision\":$REV,\"basis\":\"核对流水号、关系、字典、登记与时区，部门待核\"}"
request adapter '{"op":"preview","job":"first"}' > preview.json
TICKET=$(field ticket < preview.json)
request reviewer "{\"op\":\"inspect\",\"job\":\"first\",\"ticket\":\"$TICKET\"}"
```

**独立审核。** 检查 `candidate.report` 和 `comparison`。第 2、3 行 G831、G846 接受，G853 是调用，G865 不是已确认业务。审核人能看到确切批次、隔离原因、查询前后证据与缺口；适配者的试算响应没有原库判断。甲的 `subset:true` 是明确批准已披露的有效子集，不能替换名单。无待核和错误时可用 `false`。仅当核实后才执行下列命令。

```sh
EXP=$(node -p 'new Date(Date.now()+3600000).toISOString()')
request reviewer "{\"op\":\"approve\",\"job\":\"first\",\"ticket\":\"$TICKET\",\"basis\":\"独立核对两条承载、调用排除和部门待核，影响符合\",\"subset\":true,\"expires\":\"$EXP\"}" > approval.json
ID=$(field approval < approval.json)
request publisher "{\"op\":\"publish\",\"job\":\"first\",\"approval\":$ID}"
request reviewer '{"op":"trace","job":"first"}'
node "$ROOT/src/query.ts" alert 2027-01-10T02:15:00+08:00
```

提交前原审核人可改发 `{"op":"revoke","job":"first","approval":1}`（编号取实际返回）。过期、撤销、基线漂移后需重新试算、审核。提交结果不明时先 `trace`，重发同一批准不会再次写入。回执中的 `revision` 是候选修订，`result.revision` 才是实际数据版本。告警 02:03 只有网厅、无值守，返回 `duty_missing`。第 3 行 G846 在 02:10 生效、02:12 登记，对 02:20 变更，按 02:11 所知只有网厅，按 02:15 所知多出充值，两次均为“范围待核”。

### 换表与离线增量

每个域、来源、任务组合使用单独目标文件。乙另建空目录，跳过事件导入，`protect sample-b ledger trial keys`，换用 `b.csv`、`b-guide.json`、`b-check.json`，按上面流程确认、预览、审核和发布（人工路径用 `b-map.json`）。保留 `confirm` 返回的 `version`。第二批不用模型：

```sh
unset PILOT_MODEL
admin stage second "$DATA/b-delta.csv" "$DATA/b-guide.json" "$DATA/b-check.json"
request adapter '{"op":"reuse","job":"second","version":1}'
```

这里假定首次确认的版本为 1。若 `failure:null`，从 `preview` 开始换成 `second` 重新走完，不能复用批准。北京时间 02:15 所知，02:20 有网厅和充值，04:00 仅网厅。增量缺行不删除。完成后停止进程、撤销访问、清理自己创建的临时目录与环境变量。

陌生表只需新建三份输入，不需要预写 `*-map.json`：

1. UTF-8 CSV，允许 BOM、引号与跨行字段。分隔符为逗号、分号、制表符或竖线。列名唯一，稳定 ID 是域内唯一关系编号，字符串保留前导零，`来源/编号` 与物理起始行可回查。原表由管理员按摘要归档；预览和发布使用已保存的转换结果，不会重新读取可变文件。
2. 按 [资料](../examples/control/b-guide.json) 提供 `notes`、`sampleColumns` 和 `rules`。只准送出已审阅的列名、说明、关系定义、必要口径和白名单样例列（最多 8 列，各前两个不同值、各 48 字符），不把标识、完整字典、预期、历史事实或凭据写入说明或样例。模型只能提议 [映射键](../examples/control/b-map.json)，不得改规则。`hosts` 为 `same` 或源主机到 SOC 标识的字典，`services` 映射到稳定业务 ID，`relations` 只认 `direct` 和 `exclude`。其他值待核。固定时间格式见 [formats](../src/control/mapping.ts)，`zone` 用 `Z` 或固定偏移，`ISO` 用 `embedded`，`open` 为精确哨兵字符串。只接受 `incremental`，`corrections` 为 `none` 或 `supersedes`；后者要求 `corrects` 指向更正列，空值表示新记录。无资料时停下核实。结构、口径与映射版本须一致；同列同码暗改含义无法自动探知，需资料责任人主动更新。
3. 独立填写 [对照](../examples/control/a-check.json)：`expected` 为接受行的 `[来源记录号,业务ID]` 列表，包含重复行；或 `null` 交审核人逐项核对。`queries` 指定主机、拟变更 `at`、信息截止 `asOf`、可选告警 `event`，覆盖所有接受主机。不能仅比条数。原有告警与排班按独立标准输入在保护前导入。查询时点、冲突原因与业务差异是否合理由审核人判定。

## 写入与恢复边界

- **逻辑。** 管理员显式 `protect` 才将 v1 变为 v2，固定目标真实路径与范围。凭据随机、库中只存摘要。适配和业务确认需 `ReadSourceSample` 与 `CreateCandidate`，审核另需 `ApproveCandidate`，禁止创建者自批。试算在持锁的一致基线上只复制业务表到内存，复用 `ingest`、`assignment`、`impact`。票据摘要覆盖候选、确认、确切批次、逐行去向和前后对照。审批另存审核人、依据、子集和有效期。
- **提交。** `BEGIN IMMEDIATE` 内重读当前策略、身份、审核权和 `PublishFacts`，复核审批、内容及版本。`allow` 同时有诊断错误也拒绝。事务内开启临时写入标记，走唯一追加路径，消费审批、写回执与成功审计；失败回滚后单独记拒绝。完全重复的批次可获已核对的零新增回执，不产生空版本。审计在本库，介质不可写、锁超时或进程被终止时不保证有失败记录。不是防篡改日志。
- **文件和进程。** 原 `ingest.ts` → `importFile` 及 `ingest` 在提交事务内拒绝受保护目标；最终追加函数和 INSERT 触发器要求事务内写入标记。副本不能作为原指定目标提交。HTTP 仍是本机只读查询，没有身份管理，不向适配者开放。逻辑限制挡不住可任意执行 SQL 或持有文件权限的人。必须独占数据库及日志目录、管理入口、策略和密钥，隔离低权进程。macOS 受限子进程实测见[试验记录](model-trial.md)，不是完整 OS 部署。Linux 另需配置并验证账户或容器文件隔离。
- **停用和恢复。** 启用前停写，备份完整一致的 v1 库；停用时关入口、收回凭据，保留 v2 供本版本只读回查。旧程序拒绝 v2，不改版本号强退。恢复同一 v2 在原私有路径离线进行，连同控制表和审计一起恢复，先核对备份后提交、凭据与未消费批准，失效批准须撤销。退回 v1 只能恢复独立备份，之后发布须另行对账。映射回退只用于后续批次，历史错误用新 ID、较晚登记时间和 `supersedes` 走新审批。

## 实现选择

借鉴 Foundry [按元数据生成](https://www.palantir.com/docs/foundry/pipeline-builder/pipeline-builder-aip)、[动作提交条件](https://www.palantir.com/docs/foundry/action-types/submission-criteria/)和[隔离验证](https://www.palantir.com/docs/foundry/action-types/branching-action-types)。[OSDK](https://github.com/palantir/osdk-ts) 需要 Foundry 环境、Ontology 和认证，不替代本地库。[Cedar WASM](https://github.com/cedar-policy/cedar) 4.16.0（Apache-2.0）与 [csv-parse](https://github.com/adaltas/node-csv) 7.0.3（MIT）均无传递运行依赖。升级需重验[策略诊断](https://docs.cedarpolicy.com/auth/authorization.html)、CSV 边界、模型协议和离线制品。同步全表读入、内存复制与串行写锁只针对小样本；没有验证大表吞吐、在线迁移、灾备切换或生产 IAM。
