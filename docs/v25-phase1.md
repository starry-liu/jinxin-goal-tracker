# v2.5 阶段一接口对接

沿用 v2.4，以下路径均相对 `/api/v1`，需 Bearer 登录。读取成功响应的 `data`，共享类型在 `src/shared/types.ts`。日期按北京时间，时间戳为 Unix 毫秒，进度为 0～100 的数值，保留一位小数。周锚点始终用周一 `weekStart`（YYYY-MM-DD）。下文用 `W` 表示 `/workbench/:moduleCode/week/:weekStart`。周接口可传 `termId`，GET 用查询串，写入用 JSON，不传取当前学期。弹窗打开时固定学期、板块、周、目标人及版本，切换后不要复用旧内容。

## 今日行动

`GET /today` 返回 `TodayDTO`，仅登录考核学员本人可用。无当前学期返回 `{today, term:null, modules:[]}`。有学期但当前无参与周时保留学期，列表为空。按板块顺序展示。

- `todayStats` 含 doneCount、totalCount、isRequired、status。MISSING 为未交，EXEMPT 为免做，NO_TASKS 为已交但当天未安排。数字不包括草稿或非应做日任务。
- `todayTasks` 仅今日有效任务，`overdueTasks` 仅本周往日已过检核仍未完成的有效任务。两者含 weekGoalTitle、canCheck、lockReason。封周仍可查看欠项，不能补勾。
- 用 `PATCH /workbench/:moduleCode/daily-tasks/:taskId/toggle` 提交 `{termId,revision,completed}`。revision 取该板块周单值，同一周打卡串行处理。成功后使用新版本刷新今日行动，冲突回滚并重新读取。
- `nextDeadline` 含 type、at、remainingMs、missingLevels（L1～L4）、missingDates。未交区分 SUBMIT、ONBOARDING 和 MAKEUP，已交后按个人 requiredDates 查找严格晚于当前时刻的最近日检核，返回 DAILY。到点即切换至下一有效日，跳过免做日和非执行日。全周检核结束后返回 WEEK_LOCK，已封周为 null。剩余时间最小为 0，打卡权限看 canCheck。
- `reflectionSummary` 与周单使用同一份摘要。仅通过复盘详情接口读取正文。

## 上周复制

1. `GET W/copy-preview` 返回 `CopyPreviewDTO`。同学期、同板块、本人、紧邻前七天。允许显式传相同的 sourceWeekStart。已修订封周用生效版本，原封周未提交且留有草稿时可沿用本人草稿。
2. `CopyPreviewDTO` 中的 `revision` 是目标周版本，`previewVersion` 是服务端生成的确定性指纹。指纹绑定学期、板块、学员、来源周及实时版本、快照与历史修订版本、周目标和行动内容、日期、关联、目标周版本、有效可编辑日、规则及锁状态。两个字段必须来自同一次预览。
3. 用 `goalsToAdd[].sourceKey` 和 `tasksToAdd[].sourceKey` 做列表键与勾选值。两类键分别以 goal: 和 task: 开头，仅在本次预览内有效，按不透明字符串原样传回。行动的 `sourceGoalKey` 指向原目标，未关联时为 null。兼容字段 id 和 weekGoalId 是来源范围内的数字，历史修订可能从 1 重新编号，不能用来定位目标周数据库记录。taskDate 已映射到新周，duplicate 表示目标草稿同日同文。skippedTasks 标记 EXEMPT 或 NON_EXECUTION_DAY，不能勾选。goalOverflow 按全选计算，保存时按实选再校验。
4. `POST W/copy-apply` 使用 `CopyApplyRequest`。下面示例中的 p 为本次预览，勾选数组只包含本次选中的可复制项。

```ts
const body: CopyApplyRequest = {
  termId,
  sourceWeekStart: p.sourceWeekStart,
  revision: p.revision,
  previewVersion: p.previewVersion,
  goalIds: selectedGoals.map(g => g.sourceKey),
  taskIds: selectedTasks.map(t => t.sourceKey),
  skipDuplicates: true,
}
```

goalIds、taskIds 也兼容本次预览的来源数字编号，至少选一项，同一项不能重复传。默认跳过重复项。仅选中被跳过的重复项时原样返回。选行动但未选关联目标时，新行动不关联目标。只追加新记录，原有草稿保留，复制的行动未完成，不自动提交。成功后以返回的目标周详情刷新周卡，真实业务 id 以返回值为准。

预览要求本人可编辑 L3 与 L4。无来源、已交、未参与、已封周及锁定分别提示 NO_SOURCE_PLAN、ALREADY_SUBMITTED、NOT_PARTICIPATING、WEEK_FINAL_LOCKED、PLAN_LOCKED。超过 10 条目标返回 GOAL_OVERFLOW。执行时在写入事务内重算指纹，缺少或不匹配 previewVersion、来源被修改、目标版本或可编辑日期变化均返回 409 VERSION_CONFLICT，不新增行动、不递增草稿版本、不写复制成功审计。丢弃旧勾选并重新预览，请学员重新确认，禁止自动替换版本重放。

## 督导与运维

工作台和报表每个周单均带 `dueDone / dueTotal / dueProgress`。仅计算已交的有效任务，达到日截止即计入，封周按整周统计。分母为 0 时 dueProgress 为 null，显示“暂无到期任务”。不替换正式进度、按时率、快照或已发日报。

- `GET /workbench/:moduleCode/panorama?termId=&userId=&focusWeek=` 的 switcher 已直接提供 weekProgress、monthProgress、hasReflection、followupCount、latestFollowupStatus。月份按焦点周的周一归属，取与报表月份相同的完整月进度。首次进入不传 userId 和 targetUserId 时，考核学员默认本人，纯巡检人按全站排序打开首位可见学员。无学员时返回 404 NOT_FOUND，可显示空态。校准时目标失效需保留输入并阻止提交，不能自动切到另一人。
- `GET /reports/:moduleCode/panorama` 在当前学期、当前未封执行周且有巡检权时才带 `followupsQueue`。字段缺失时隐藏入口，空数组表示无待跟进。按全站顺序，每人一张卡，独立于表格筛选。primaryReason 取 reasons 首项，suggestedAction 对应首项建议。followupStatus 取最后新增评语的当前状态，评语状态不改变考核及预警。

|原因|显示依据|
|---|---|
|OVERDUE_UNSUBMITTED|个人截止后未交且无有效宽限或补交许可，overdueMs 为逾期毫秒|
|MAKEUP_EXPIRING|宽限或补交剩余不超过 4 小时，remainingMs 为剩余毫秒|
|CONSECUTIVE_OVERDUE|本周仍有连续至少两次有效执行日欠项，consecutiveDays 为最长连续天数，跳过免做日|
|PAST_TASK_OVERDUE|overdueCount 为往日未完成欠项数|
|TODAY_CUTOFF_SOON|黄灯窗口内今日有未完成任务，remainingMinutes 向上取整|

`GET /admin/health` 仅管理员可读。dbStatus 表示数据库查询正常。latestVerifiedBackupAt 取仍通过校验的最新备份创建时间，null 时显示“尚未验证”。pendingSealWeeksCount 读取调度器实际应补封范围，查询本身不执行补封。failedNotificationsCount 统计 FAILED，reviewNotificationsCount 统计尚无核对结论的 UNKNOWN / REVIEW。missingDirectorModules 按模块顺序列出已启用但缺少在任总监的板块。

## 心得复盘和跟进评语

下列接口均返回 `ReviewDTO`，即 `{reflection, followups}`。无复盘为 null，评语按 id 升序。周单摘要为 hasReflection、followupCount 和 latestFollowupStatus，无评语时状态为 null。

|方法与路径|请求和权限|
|---|---|
|GET W/review|本人默认读取自己，巡检人传 userId。仅本人、该板块总监、教练或管理员能读。历史学期显式传 termId|
|PUT W/reflection|仅学员本人。summary 必填 1～2000 字，blockers、nextAdjustments 各最多 1000 字，省略按空串保存。首次可省略 revision 或传 0，更新必须带原复盘 revision|
|POST W/followups|传 userId、content（1～2000 字）、可选 followupStatus。仅该板块总监或教练可写，作者与角色取自服务端|
|PATCH /workbench/:moduleCode/followups/:id|仅仍有资格的原作者。传评语 revision，content、followupStatus 至少传一个，未传字段保持原值。不可换人、换周、换板块或删除|

状态为 COMMENT（默认）、FOLLOWING 或 RESOLVED。用 canEdit 控制修订按钮。免考或不再参与后，原评语仍可读取，canEdit 为 false，修订返回 409 NOT_PARTICIPATING。板块关闭后，失去有效总监身份的非教练新增或修订评语优先返回 403 FORBIDDEN，教练返回 400 MODULE_DISABLED。当前活跃、未归档学期中，本人参与且已经开始的周可以留档，允许封周后写入。计划四级锁不影响复盘。停用或取消学员资格后目标不可访问。旧会话失效须重新认证。409 VERSION_CONFLICT 时保留输入并重新加载评语时间线，禁止自动覆盖。心得、评语与周单各自版本独立，审计只记录操作元数据，不向企微推送正文。纯管理员仅可查看，教练对其他业务写入仍无权限。

## 数据升级与验证

启动按 user_version 逐版事务升级，005_v25.sql 仅新增复盘与跟进表、约束、索引及留档保护触发器。001～004、原始周快照和历史修订不改写。备份校验兼容 v1～v5。上线前保留升级前热备，在隔离目录启动副本并核对 integrity_check、foreign_key_check 和业务数据。回退旧应用须配套恢复升级前备份，不能手动降低 user_version。

Node 22 下运行 `npm test` 和 `npm run build`。专项用例见 `tests/v25.test.ts` 与 `tests/restoregate.test.ts`。
