# Mingshen Harness 1.4.00 调度器与智能体团队审计

审计日期：2026-12-06  
审计性质：源码冻结审计、定向测试、类型检查和隔离合成负载验证  
冻结基线：`a49653ad09c63db2d4106440d0617dbd3c19e3c8`

> **后续状态：本报告已被后续实装审查取代。** 下文“阻断／未接入”结论只描述上述冻结基线；
> 后续源码已把 `team_member_bindings` 的 intent、dispatch、child-started、settlement／unknown
> 和清理接入真实 `ChatService` 路径，并补充定向回归。当前验证应以最终 `docs/VALIDATION_1.4.00.md`
> 和 [发布检查清单](RELEASE_CHECKLIST_1.4.00.md)为准，不得继续把本报告的历史阻断结论当作现行状态。

## 结论

**状态：阻断。1.4.00 当前不能宣称智能体团队生产链路已经完成。**

调度器的共享合同、有界查询、详情截断、文件数据库 Worker、IPC、预加载桥和 Dashboard 懒加载入口已经存在，定向调度器测试与合成负载基准通过。

智能体团队仍有一个 P0 生产断点：真实 `ChatService` 团队运行没有写入 `team_member_bindings` 的 dispatch intent。内存中的团队派发表要求 `bindingId`，但生产路径没有创建或保存它；子 Agent 启动随后调用 `advanceTeamMemberBinding()`，在没有持久化 binding 时直接抛出 `AGENT_TEAM_BINDING_MISSING`。完成判定又要求读取同一张表，因此团队证据链无法闭合。

本报告冻结时不修改 `ChatService`、共享 IPC 合同或其他集成文件。报告只记录当前事实和关闭条件，避免把结构存在误写成真实工作流已经验收。

## 冻结范围

本轮只读取并核对以下范围：

- 调度器合同、查询服务、Worker、Worker 协议、IPC、preload 和 Dashboard 入口。
- 智能体团队定义、运行快照、派发表、子 Agent 启动、清理和完成判定。
- `team_member_bindings` 的 schema、SQLite 状态机及定向测试。
- 1.4.00 调度器性能脚本和发布检查清单。

关键冻结文件 SHA-256：

| 文件 | SHA-256 |
| --- | --- |
| `apps/desktop/src/main/chat/chat-service.ts` | `64575C150877033DFAA045EADBBEB3DE35DD45398076BF48A3F65128B6E55A9D` |
| `apps/desktop/src/main/chat/agent-team-runtime.test.ts` | `22FDD7E6D443165F3839AE870FBE32383234AE27A2FBA9244724EA68FA9A70E9` |
| `apps/desktop/src/main/completion/completion-decision-service.ts` | `0188167EE56CF18E41A171D144622134A0D40015A87654A286670942324D85AA` |
| `apps/desktop/src/main/workbench/sqlite-execution-evidence-store.ts` | `DEBE857BDD71C68E0FE4244844C117DF167E643B780BE3899277A6C890286A52` |
| `apps/desktop/src/main/scheduler/task-scheduler-service.ts` | `767CF6AF23D32DC97907CFE93FBE7BD8A865312F8E71BD1DD0458B725EB593F7` |
| `apps/desktop/src/main/scheduler/task-scheduler-reader.ts` | `FAB2016EE010AEED22ADCC4EBB66E58CFF72F19E16B6EACA0CD8995E9AA37EFC` |
| `apps/desktop/src/renderer/src/components/TaskSchedulerPanel.tsx` | `C4C0C4853A28909B2482A3CF1B72E033D3711FAA101C8906A6FD8B6BE30D86C7` |

## 调度器已具备的结构

### 合同与边界

- 共享合同位于 `apps/desktop/src/shared/scheduler.ts`。
- `TaskSchedulerService` 限定每页最多 80 条，详情最多 128 个事件、80 个子运行、200 个计划步骤和 128 个认领。
- 单事件负载最多 64 KiB，事件总预算 2 MiB；超出限制会返回截断标记，不继续读取无界正文。
- Cursor 绑定当前筛选签名，筛选变化后旧 cursor 会被拒绝。
- 调度查询不读取长对话消息正文或完整轨迹。

主要证据：

- `apps/desktop/src/main/scheduler/task-scheduler-service.ts:18`
- `apps/desktop/src/main/scheduler/task-scheduler-service.ts:122`
- `apps/desktop/src/main/scheduler/task-scheduler-service.ts:267`
- `apps/desktop/src/main/scheduler/task-scheduler-service.ts:304`
- `apps/desktop/src/main/scheduler/task-scheduler-service.ts:420`

### 文件数据库 Worker

- 文件数据库读取由 `TaskSchedulerReader` 串行送入 Worker，不在 Electron 主线程同步执行 SQLite。
- 最大 8 个 pending 请求；15 秒超时；8 项、750 ms 缓存；空闲 30 秒后回收 Worker。
- Worker 使用只读连接、`query_only=on`、1.5 秒 busy timeout 和 128 MiB old-generation 资源上限。
- 相同 revision 的请求会合并且返回隔离克隆；失效 revision 的迟到结果不能写入缓存。

主要证据：

- `apps/desktop/src/main/scheduler/task-scheduler-reader.ts:15`
- `apps/desktop/src/main/scheduler/task-scheduler-reader.ts:50`
- `apps/desktop/src/main/scheduler/task-scheduler-reader.ts:118`
- `apps/desktop/src/main/scheduler/task-scheduler-reader.ts:186`
- `apps/desktop/src/main/scheduler/task-scheduler-reader.ts:224`

### IPC 与界面

- 七个团队和调度入口由 `registerTeamSchedulerIpc()` 注册。
- 注册使用主进程已有的 trusted-sender 和 consent 包装，不得直接调用裸 `ipcMain.handle()`。
- preload 只暴露有界列表和详情读取；调度面板只观察和导航，不复制审批、停止、重试或执行链路。
- Dashboard 懒加载调度面板。
- 列表和详情都使用请求 epoch 拒绝迟到结果覆盖当前选择。
- 运行时事件按 1.2 秒合并；隐藏窗口只记 dirty，恢复可见后再刷新。
- 同一 query 刷新保留旧页面，失败时显示 stale，不在请求开始时清空内容。

主要证据：

- `apps/desktop/src/main/index.ts:910`
- `apps/desktop/src/main/index.ts:2525`
- `apps/desktop/src/main/scheduler/team-scheduler-ipc.ts:18`
- `apps/desktop/src/preload/index.ts:415`
- `apps/desktop/src/renderer/src/components/HarnessDashboard.tsx:788`
- `apps/desktop/src/renderer/src/components/TaskSchedulerPanel.tsx:629`
- `apps/desktop/src/renderer/src/components/TaskSchedulerPanel.tsx:668`
- `apps/desktop/src/renderer/src/components/TaskSchedulerPanel.tsx:697`

## P0：团队持久化绑定未接入生产路径

### 当前生命周期

| 阶段 | 当前事实 | 证据 |
| --- | --- | --- |
| Store 注入 | `SqliteExecutionEvidenceStore` 在生产服务中创建并传给 `ChatService` | `apps/desktop/src/main/app-services.ts:403`、`apps/desktop/src/main/app-services.ts:590` |
| 内存派发表 | 类型要求 `{ run, member, bindingId }` | `apps/desktop/src/main/chat/chat-service.ts:1258` |
| Team claim | `startTeamRun()` 只调用 `AgentTeamService.claimDispatch(runId)` 更新团队 JSON | `apps/desktop/src/main/chat/chat-service.ts:13173` |
| 派发 intent | 生产代码没有调用 `insertTeamMemberBinding()` | `rg insertTeamMemberBinding` 仅命中 Store 实现和 Store 测试 |
| 内存登记 | 实际写入 `{ run, member }`，没有 `bindingId`，并已被类型检查拒绝 | `apps/desktop/src/main/chat/chat-service.ts:13230` |
| dispatch 状态 | `onDispatchStart` 只更新 checkpoint，没有执行 `intent -> dispatched` | `apps/desktop/src/main/chat/chat-service.ts:13272` |
| child started | `runSubagent()` 启动子运行后调用 `advanceTeamMemberBinding()` | `apps/desktop/src/main/chat/chat-service.ts:13538` |
| 缺失处理 | 没有现存 binding 时明确抛出 `AGENT_TEAM_BINDING_MISSING` | `apps/desktop/src/main/chat/chat-service.ts:13060` |
| 成功结算 | `settleTeamMemberBinding()` 已定义但没有调用 | `apps/desktop/src/main/chat/chat-service.ts:13104` |
| 未知结算 | `markTeamMemberBindingUnknown()` 已定义但没有调用 | `apps/desktop/src/main/chat/chat-service.ts:13083` |
| 父运行清理 | 只关闭团队 JSON 中仍为 queued/running 的成员，没有关闭未结算 binding | `apps/desktop/src/main/chat/chat-service.ts:7397` |

`insertTeamMemberBinding()` 的 SQLite 状态机本身已经实现：

- 新行固定从 `intent` 开始。
- `member`、`wave`、`dispatchAttemptId`、`callId` 有唯一约束。
- `childSessionId` 和 `childRunId` 各自一对一。
- 状态迁移使用 `state + stateVersion` CAS。
- `unknown/failed/cancelled/settled` 为终态策略的一部分。

证据：

- Schema：`apps/desktop/src/main/storage/upgrade-schema-v13.ts:181`
- 插入 intent：`apps/desktop/src/main/workbench/sqlite-execution-evidence-store.ts:518`
- 状态迁移：`apps/desktop/src/main/workbench/sqlite-execution-evidence-store.ts:638`
- unknown：`apps/desktop/src/main/workbench/sqlite-execution-evidence-store.ts:742`

### 完成判定影响

`CompletionDecisionService` 从 `team_member_bindings` 读取团队成员，并检查团队是否使用过：

- `apps/desktop/src/main/completion/completion-decision-service.ts:629`
- `apps/desktop/src/main/completion/completion-decision-service.ts:647`

如果 run 标记使用 Agent Team，但 binding 数量为零，会加入：

`TEAM_MEMBERS_NOT_BOUND`

证据：

- `apps/desktop/src/main/completion/completion-decision-service.ts:796`

因此当前同时存在两个失败面：

1. 真实子成员启动时没有 durable intent，`advanceTeamMemberBinding()` 会阻断 child-started 状态。
2. 即使上层忽略该错误，完成判定仍会因为零 binding 把团队证据标为不完整。

### 实测影响

当前真实 `ChatService` 团队测试已经注入 `SqliteExecutionEvidenceStore` 并断言 binding，但仍命中生产断点：

```text
pnpm --filter @mingshen/desktop exec vitest run
  src/main/agents/agent-team-service.test.ts
  src/main/agents/agent-team-edit.test.ts
  src/main/chat/agent-team-runtime.test.ts
  src/main/scheduler/task-scheduler-service.test.ts
  src/main/scheduler/task-scheduler-reader.test.ts
  src/main/scheduler/task-scheduler-worker.test.ts
  src/main/scheduler/task-scheduler-worker-protocol.test.ts
  src/main/scheduler/team-scheduler-ipc.test.ts
  src/renderer/src/lib/task-scheduler.test.ts
  src/renderer/src/components/TaskSchedulerPanel.test.ts
  src/main/workbench/sqlite-execution-evidence-store.test.ts
  --maxWorkers=1 --no-file-parallelism
```

结果：

- 11 个测试文件。
- 10 个文件通过。
- `agent-team-runtime.test.ts` 中 5/7 项失败。
- 合计 159 项：154 通过、5 失败。

失败表现包括：

- 正常团队运行的准确父 run 状态为 `failed`，不是 `completed`。
- 并发上限与取消清理用例在 5 秒超时。
- 禁止派发、用户拒绝和只读团队用例得到零 binding 或零成员请求。

这些失败与生产代码缺失 durable binding 的路径一致。Store 自身的定向测试通过，证明失败发生在 Store 到 `ChatService` 的生产接线，而不是 SQLite 状态机不可用。

## 类型检查

当前命令：

```text
pnpm --filter @mingshen/desktop typecheck
```

退出码为 1，共 8 个错误。

团队运行直接相关：

- `markTeamMemberBindingUnknown` 未使用。
- `settleTeamMemberBinding` 未使用。
- `closeUnsettledTeamMemberBindings` 未使用。
- `teamDispatches.set()` 缺少必需字段 `bindingId`。
- 子 Agent `send()` 的可选 `goalId` 与 `exactOptionalPropertyTypes` 不兼容。

另外 3 个当前类型错误来自本轮范围外的 verification 合同符号：

- `canonicalAcceptanceContract`
- `verificationArtifactRevision`
- `verificationReceiptStatus`

不能通过删除团队状态迁移 helper 来消除错误。未使用本身就是生产路径没有调用的证据。

## 合成性能验证

实际命令：

```powershell
$env:MSH_1392_SCHEDULER_WORKER='1'
node scripts/v1392-scheduler-performance.cjs
```

结果：通过，临时数据库已清理。

负载：

- 100,000 个运行。
- 7,200 个小根任务。
- 20,000 条长历史消息，每条 8,192 bytes。
- 300 个事件、96 个子运行、240 个步骤和 144 个认领的详情超限输入。

关键测量：

| 项目 | 结果 |
| --- | ---: |
| Worker hot median | 0.23 ms |
| Worker hot P95 | 0.31 ms |
| invalidated throttled P95 | 2.09 ms |
| invalidated refresh P95 | 99.50 ms |
| SubAgent mode P95 | 81.57 ms |
| Team mode P95 | 32.90 ms |
| bounded detail P95 | 41.97 ms |
| host heartbeat lateness P95 | 4.343 ms |
| host heartbeat lateness max | 7.342 ms |

有界详情实际返回：

- 128 events
- 80 children
- 200 steps
- 128 claims
- 295,786 serialized bytes

其他断言：

- 16 个并发相同读取合并为 1 个 Worker 请求。
- 10 个超出上限的请求中 8 个成功、2 个返回 busy。
- 返回对象为隔离克隆。
- 关闭时 2 个 pending 请求均被拒绝，Worker 正常退出。
- SQL 禁止项为 0。

机器可读证据：

- `.impeccable/review/v1392-scheduler-performance-1796487219083.json`
- SHA-256：`5EA2A0B22D6FC8705484063273FA8B21CBCDD835C5CE0BF7919CBD87097F500D`

### 性能证据边界

该结果证明当前源码的调度查询、Worker 协议和有界投影在隔离合成负载下通过，不代表：

- 已通过 compiled Electron Worker 路径验收。
- 已测得真实 Electron IPC 序列化或渲染帧间隔。
- 已通过四主题桌面视觉、窗口隐藏/恢复和自然交互验收。
- 已覆盖真实大仓库文件树、Diff、搜索和文件预览。
- 已在真实长对话中完成端到端稳定性验收。
- 已通过完整测试、生产构建或 `run-experimental.cmd` 人工验收。

`docs/RELEASE_CHECKLIST_1.4.00.md:59` 仍未勾选，因为该条要求调度器与长历史、流批处理、大仓库、搜索、Diff、文件预览在同一构建中重新测量。

## 关闭条件

在交付 1.4.00 实验板前，团队链路至少需要完成：

1. 派发前持久化每个成员的 immutable intent，包含 parent run/session、team revision、member/wave、dispatch attempt、call ID、spawn input hash 和 spawn call message ID。
2. 把新建 binding ID 放进 `teamDispatches`，所有后续状态迁移都使用同一持久身份。
3. `onDispatchStart` 执行 `intent -> dispatched`，不得只更新 checkpoint。
4. 子 session 与 child run 已知后执行 `dispatched -> child_started`，保留准确的 child session/run ID。
5. 正常成员结果执行 `settleTeamMemberBinding()`；失败、取消和无法确认的派发分别进入 `failed/cancelled/unknown`，不得盲重放。
6. 父运行清理关闭所有未结算 binding，并且不再只依赖团队 JSON。
7. CompletionDecision 必须基于当前 run 的完整 binding 集合和真实成员结果。
8. 修复子 Agent `goalId` 的 exact-optional 类型错误，恢复完整 typecheck。
9. 让真实团队运行测试重新达到 7/7，并补充 intent、dispatch、child-started、success、denial、cancel、unknown 和 cleanup 断言。
10. 在同一构建完成自然 Electron 调度面板、长对话、大仓库、四主题和 `run-experimental.cmd` 验收。

## 本轮写入边界

本轮只新增本审计报告。

- 未修改 `ChatService`。
- 未修改共享 IPC、preload、主进程或渲染器集成文件。
- 未修改发布检查清单。
- 未清理、回退或覆盖工作树中的任何既有修改。
- 不把 1.3.92 的历史调度性能或桌面证据描述为 1.4.00 验收证据。
