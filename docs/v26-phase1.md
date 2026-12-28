# v2.6 阶段一后端对接

SQLite 保持 user_version 5，沿用 001～005。接口路径相对 `/api/v1`，登录以外均需 Bearer。成功读取 `data`。周一日期作 weekStart，月份按周一归属，时间戳用 Unix 毫秒，日历按北京时间。

## 分层保存与提交

下表路径相对 `/workbench/:moduleCode`。请求类型见 `src/shared/types.ts`。四个 PUT 均为单层全量替换，可省略 termId 使用当前学期。先从工作台 panorama 读取实时上级目标、对应版本和周详情。历史快照不作为编辑基线。

| 操作 | 路径 | 必填字段 | 成功结果 |
|---|---|---|---|
| L1 PUT | `/term-goals` | termGoalsVersion、termGoals | TermGoalWriteDTO，含新列表与版本 |
| L2 PUT | `/months/:yearMonth/goals` | monthGoalsVersion、monthGoals | MonthGoalWriteDTO，另含 yearMonth |
| L3 PUT | `/week/:weekStart/goals` | revision、weekGoals | 更新后的周详情 |
| L4 PUT | `/week/:weekStart/tasks` | revision、dailyTasks | 更新后的周详情 |
| 正式提交 POST | `/week/:weekStart/submit` | revision | 按库内四级内容校验，返回周详情 |

- 仅提交本层字段，跨层夹带和完成态字段返回 400 INVALID_INPUT。目标项用 `{id?, clientId?, content}`，已有项保留 id，按数组顺序排序，去除首尾空白和空行。学期、月各最多 5 条，周最多 10 条。范围内有已交周单时至少保留 1 条。
- L1、L2 各自独立版本。yearMonth 使用学期内 YYYY-MM，路径决定月份。须有未封存参与周。全部封存返回 409 TERM_READ_ONLY，无参与资格返回 409 NOT_PARTICIPATING。锁定时仅对应板块总监可按 canCorrect 传 targetUserId 和非空 reason 修订并留痕。
- L3、L4 **共享周单 revision**，同一周串行保存，成功后替换详情。行动项使用 `{id?, clientId?, content, taskDate, weekGoalId?}`，仅关联本周已落库目标 ID，可用 null 解除。铺满其余执行日时按 participation.editableDates 生成多项，与保留项合并后一次提交。打卡仍走原 toggle。
- 修改周目标文字或顺序只要求 L3。删除被引用目标会解除行动关联，另需 L4 权限。已完成行动变更返回 409 TASK_CHANGE_CONFIRMATION_REQUIRED。展示 data.details，用户确认后在原请求中增加 confirmedTaskIds（data.taskIds）和 confirmationVersion，保持原 revision。宽限期跨日清理也遵循原确认流程。
- 409 VERSION_CONFLICT 时保留输入。上级目标冲突返回该层最新列表和版本，周单冲突返回最新 revision，重新读取并核对后再提交，禁止自动套用新版本。
- 学员正式提交示例为 `{"termId":1,"revision":3}`。总监代交另传 targetUserId、reason、confirmSubmit=true。400 PLAN_INCOMPLETE 返回 data.missing（termGoals、monthGoals、weekGoals、dailyTasks 中缺失的键）及 missingDates。严格模式需覆盖每个有效日期。旧 upper-goals、整周 PUT 和携带任一目标、上级版本或行动字段的旧提交契约保留。

## 规则试算与应用

管理员 POST `/admin/modules/:moduleCode/preview`，核对后 PUT `/admin/modules/:moduleCode`，传原请求及 previewVersion。冲突重新试算。两个可选布尔字段默认 false，均不用于 applyToCurrentWeek 周中延期。

- 改动 termLock 或 monthLock 的 WeekNo、Day、Time 时，分别清除对应旧版过渡锁。clearTransitionLocks=true 可同时清理两层。periodChanges 逐项含 termId、periodKey、before、after、pinned、clearedTransition。空键为学期。已生效且需固定时原锁时刻保留，过渡标记退场。手工精确覆盖保留，显式设置 termLockAt、monthLockOverrides 需传 termId，null 表示清除，仍受既有已锁保护。
- 默认保留 SEALED、WINDOW_OPEN、HAS_PLAN。启用板块显式传 syncUnsealedWeeks=true 后，按原适用学期范围同步已有未封周，包括已开放、有草稿或已交周。syncedWeeks 是纳入同步的周一列表，结合 affected 的 termId 定位。retained 原因含 SEALED（已封或到点）、LOCK_PAST（新封周时间已到）、HAS_PLAN（任一草稿或已交行动超出新执行日、已交时间晚于新封周、有效任务归零或严格模式下缺少应做日任务）。**任一学员触发护栏则整周保留**，预览和保存共用校验。
- 当前周实际同步时，people 展示同步后的 personalDeadlineAt、status、submitted、isLate、requiredDates、locks 和 blockedLevels。previewVersion 绑定这些结果。跨过新截止等情况引起投射结果变化时，保存返回 409 VERSION_CONFLICT，需重新试算并确认。currentWeek 仍为原排期。
- 已交单保留提交时确认的参与及免做日期。执行日变化时仅保留仍适用的原应做日，并纳入首次应做日之后新增的执行日。重新启用账号、调整日截止或预警时间均不重算已交单的历史参与起点。同步递增周单版本，四级正文、打卡和封存快照不变。
- 实时和同步均以 `submittedAt < personalDeadlineAt` 为按时。入学宽限取个人原截止与新常规截止中较晚者，提交即定稿。人工或恢复许可与常规窗口重叠时，常规截止前提交按时并清除补交标记，结构锁落在常规截止。到点后仍在许可内提交算补交。重判补交的计划按原提交时刻立即定稿，独立手动开放仍有效。个人截止、结构锁、宽限、补交及对应手动开放均不越过新封周。
- 保存后调度热重载，重新读取工作台和报表。旧待发催填及截止通知跳过。执行日被移除、日截止变化或尚未到新截止时，待发旧日报失效。出队和重试复核日期与截止。同学期、板块、周、业务日、渠道已有 SUCCESS、SENDING、UNKNOWN 或 REVIEW 的日报时不再生成第二批，同批分片及提醒仍按原顺序处理。

## 登录限流

POST `/auth/login` 使用单进程内存计数，重启清空。每个桶从首次失败起固定 300 秒，400、401、403 计失败。IP 与去空白、转小写、截取前 100 字符的用户名组合允许 15 次失败，单 IP 允许 120 次。成功清空该账号组合计数，不增加或清空 IP 累计。每张表最多 5000 项。

仅直连回环、10/8、172.16/12、192.168/16 及对应 IPv4 映射地址信任转发头，优先 X-Forwarded-For 首个非空 IP，回退 X-Real-IP，再回退直连地址。生产反代应覆盖外部传入的转发头，并限制客户端直接访问后端端口。

HTTP 429 返回 `Retry-After` 与 `data.retryAfterSeconds`（向上取整秒数）及中文提示。前端按剩余秒数倒计时，重复点击不延长窗口，两个桶同时触发时按较晚解除时间提示。
