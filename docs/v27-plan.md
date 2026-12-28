# v2.7 技术对照与 M1 对接

基线 8d52e5f，SQLite v5。M1 仅提交服务端、共享类型、测试与本文。Gate A1 后进入 M2，Gate A2 后进入 M3，Gate B 后另行授权部署。

|范围|沿用|修改|新增|
|---|---|---|---|
|数据|users、terms、module_configs、participation_periods、week_rules、week_submissions、daily_tasks、weekly_snapshots 及修订视图、触发器|M1 system_settings 增键，三个目标表增可选字段|M1 文化、阶段、模板、愿景、成果头与流水、快照共享授权。M2 再定伙伴、支持、成长瞬间与反馈字段|
|服务及路由|Fastify 鉴权、事务、补封、北京时间、layers、ledger、copy、review|M1 bootstrap、today、工作台、goals、历史修订读取新字段；复制仍仅复制目标文字|文化设置与读取、愿景、独立成果、撤权和删除确认|
|前端（M3）|App、Today、Workbench、WeekRow、GoalListModal、DailyPlanModal、ReviewModal、Reports、Terms、Admin、PWA|手机四栏、旅程六段首页、承诺与标准编辑、复盘第四问、教练反馈、三视图|文化表单、成果观察、成长伙伴、支持请求、团队成长瞬间、四份操作说明|
|权限|本人、启用模块总监、教练、管理员与组合身份；按请求重新鉴权|总监可协助成果纠错，不能代授权；复盘继续本人及原督导可见|M1 仅记录本人授权，M2 仅有效配对并明确授权才可见，失格即时撤权|
|报表导出|行动矩阵、周明细、图表、成绩、历史及 CSV 原口径|M2 在队列增加待支持|M2 按层级和复合键去重的成果视图和独立 CSV，不导出私人反思|
|企微|渠道、时间、开关、限频、重试、去重、数字、名单和提醒|M2 仅改标题及引导语|不新增发送任务，不传私人内容及成果证据|

## v6 数据设计

006_v27.sql 随原事务按版本 0…5 顺序执行，v6 重启跳过。品牌三键 brand_title、brand_subtitle、brand_slogan 缺失才初始化，system_title 不覆盖。term_cultures 和 term_milestones 按学期隔离，module_prompts 按板块隔离，均无预填记录。growth_visions 主键为学期、用户。三个目标表追加 success_criteria、target_value、target_unit、shared_with_partner，默认空串、NULL、空串、0。L4 继续承载行动。

goal_outcomes 头、goal_outcome_revisions 追加流水和快照目标授权按 (term_id,module_code,user_id,goal_level,period_key,goal_id) 定位。L1 周期为空串，L2 取周一归属月，L3 取周一。流水追加 revision，禁止 UPDATE、DELETE 与替换；无目标级联删除。删除仅标记 goal_deleted_at，保留观测时原文和记录者。历史修订新增 ID 预留自增号，防止后续真实计划复用。旧快照仅在读取时补默认字段。

封存周 L3 只认有效快照。修订移除的目标如已有成果，确认归档后仅从历史接口读取。L1/L2 单周替换时，实时目标或其他有效快照仍引用的成果继续保留。v5 升级时，`legacy_snapshot_goal_map` 为历史修订新增的 L1/L2 目标分配独立编号，按快照、层级、原局部编号和连续修订区间定位。封存原件中的目标沿用原编号。两张上级目标表的自增序列同步预留映射编号。工作台、成果与修订详情按学员批量加载映射，后续修订使用接口返回的编号。原封存与修订 JSON 保持不变。

对外只升级一次。M2 若继续扩展 006，开发验证需从 v5 隔离副本重建，不能假定中间 v6 自动执行第二次。上线前另行在线热备，验证恢复副本完整性、外键和历史成绩。回退须匹配旧镜像与旧库，保留升级后新数据另行核对。

## M1 契约

前缀 `/api/v1`，沿用 Bearer、`{code:0,message:"ok",data}`，失败读 HTTP 状态与 `{code,message,data?}`。时间戳均为毫秒，日期为北京时间 YYYY-MM-DD。具体类型见 `src/shared/types.ts`。配置 PUT 仅更新明确传入的字段，未传保留。未改密的受限会话仍只返回受限信息。

|方法及路径|请求|data|
|---|---|---|
|GET、PUT /admin/brand|PUT 为 Partial<BrandDTO>，title 1–150 字，subtitle、slogan 各至多 500 字|BrandDTO，含 title、subtitle、slogan|
|GET /terms/:termId/culture、PUT /admin/terms/:termId/culture|CultureWriteRequest，详见下文|CultureContext，含 brand、culture、journey|
|GET /modules/:moduleCode/prompts、PUT /admin/modules/:moduleCode/prompts|PromptWriteRequest，可传 promptsEnabled、goalPrompt、criteriaPrompt、example|ModulePromptDTO，另含 moduleCode。无记录时按板块提供中性示例，关闭后前端隐藏提示|
|GET、PUT /growth-vision|GET 可传 termId。PUT 传 revision、content 或 sharedWithPartner，建议明确传 termId|GrowthVisionDTO，含 termId、userId、content、sharedWithPartner、revision、updatedAt。初始空串、false、0、null|
|GET /auth/bootstrap|可传 termId 选择已确认学期的文化，currentTerm 仍指当前|保留原字段，加 CultureContext，品牌独立于 systemTitle|
|GET /today|本人当前学期|保留 TodayDTO 原字段，加 CultureContext、growthVision 与 commitments。每条承诺是含 moduleCode 和 OutcomePair 的本人 L1 GoalDTO。无当前学期时 term、culture、journey、growthVision 为 null，modules、commitments 为空数组，仍有 brand|

CultureDTO 用 termId 关联学期。termCode、teamNickname、partnerLabel 至多 100 字，teamManifesto、sharedVision 至多 5000 字。未配置的文本为空，界面可展示 term.name，partnerLabel 空值展示「成长伙伴」。milestones 不传不变，传数组整体替换，[] 清空。每项需 title（1–200 字）、startDate，可传 endDate（默认同日，不早于起日）、description、整数 sortOrder（默认从 1 排）、本期已有 id。最多 20 项，按 sortOrder、id 排序。里程碑只是展示信息。journey.totalDays 包含首尾两天，currentDay 开始前为 0，期间从 1 起，结束后为 totalDays，status 依次为 UPCOMING、ACTIVE、ENDED。不读取执行日历。

### 承诺与观察

以下路径以 `/workbench/:moduleCode` 为基准。termId 缺省取当前，前端写入应冻结 termId、板块、用户及周期。目标识别必须同时使用 goalLevel、periodKey、goalId。例子为 `{"goalLevel":"L3","periodKey":"2027-01-11","goalId":3}`。

- PUT /term-goals、/months/:yearMonth/goals、/week/:weekStart/goals 的版本、条数、权限与 v2.6 相同。GoalInput 新增 successCriteria（≤5000 字）、targetValue（有限数值或 null）、targetUnit（≤50 字）、sharedWithPartner（布尔）。按 id 部分更新，旧客户端可只发 id 和 content。空串和 null 可显式清除标准与数值，0 是真实数值。兼容 /upper-goals、整周保存、提交及历史修订。无新增必填项，L4 仍仅记录行动。复制只带周目标正文，不带授权或成果。
- GET /panorama 和周详情在各级目标上增补标准及 OutcomePair。完整工作台只给授权对象加载成果，名单与报表不加载私人正文。按人、学期、板块批量取头、封存前最后一版与授权并建索引，不逐目标查询。提交前后都用原有计划版本，成果记录不参与计划版本散列。
- GET /outcomes 可传 termId、userId（督导），返回 GoalOutcomeDTO[]。同时传三级定位字段则返回单条。已归档解绑记录查 GET /outcomes/history，带同一定位与用户，返回定位、goalDeletedAt 和按 revision 升序的 versions。仅凭数字 ID 不能定位。
- PUT /outcomes 用 OutcomeWriteRequest，传定位、revision（初始 0）和至少一个观察字段。总监代录另传 targetUserId、非空 reason。返回定位与 OutcomePair。省略的字段沿用上一版。outcomeStatus 为 UNRECORDED / ACHIEVED / PARTIAL / NOT_YET / PENDING_CONFIRM。actualOutcome、evidenceNote、nextStepNote 各至多 5000 字，actualValue 是有限数值或 null，actualUnit 至多 50 字，occurredDate 和 reflectionWeekStart 为日期或 null。后者必须引用本人同学期同板块的已有复盘，不复制正文。本人可同传 sharedWithPartner。服务端写 recordedBy、recordedAt、authorRole（STUDENT / DIRECTOR）、goalContentSnapshot、revision、timing，头与流水在同一事务提交。
- PATCH /sharing 仅传定位、termId、kind（GOAL 或 OUTCOME）、sharedWithPartner，OUTCOME 可附当前 revision。返回定位、kind、sharedWithPartner。此操作只改变授权、记审计，不制造新成果观察。计划已锁或本周已封也可操作，历史原件保持原值，当前展示优先读取实时授权。M1 任何共享开关均不直接开放伙伴读取。
- OutcomePair 含 sealCutoffAt、currentOutcome、sealedOutcome。周取 week_rules.sealed_at，月/期须所属周全部封存才取其中最晚时点。未封时 sealedOutcome 为 null。记录时间不晚于截止或尚未封存时 timing 为 SEAL_TIME，严格晚于时为 POST_SEAL。按服务端录入时间判断，补录早期发生日期不影响结论。已封时使用最后一条截止内流水；从未记录返回 UNRECORDED、revision=0、actualValue=null、timing=null。打卡、灯色、定稿、统计分母与成果相互独立。
- 删除有关联记录的目标会返回 409 OUTCOME_CHANGE_CONFIRMATION_REQUIRED。data 含 goalIds、details（含层级、周期、原文、版本与结果摘要）、outcomeConfirmationVersion。核对全部影响后原请求加 confirmedGoalIds 和 outcomeConfirmationVersion 重交。合并请求中同号按明细区分层级，ID 列表去重。成果再变化需重新确认。若同时出现 TASK_CHANGE_CONFIRMATION_REQUIRED，保留任务确认参数，两类确认互不替代。总监历史修订预览另返回 outcomeConfirmation，执行时仍需 previewVersion 与 confirmedTaskIds。原周成绩仅由原有历史修订流程产生追加版本。

### 权限与异常

|操作|本人学员|其他学员|本模块总监|教练|纯管理员|
|---|---|---|---|---|---|
|已确认文化、品牌和提示读取|可|可|可|可|可，另可查候选|
|配置写入|否|否|否|否|可|
|个人愿景|读写，非当前只读|否|否|否|否|
|目标结构|按原锁|否|按 canCorrect、对象及原因修订|否|否|
|成果及版本读取|可|否|可|可|可|
|成果写入|可|否|带对象及原因，写 DIRECTOR_CORRECTION|否|否|
|本人授权变更|可|否|否|否|否|

角色可兼任，按具体操作与对象判定，纯教练仍仅有原跟进写权限。成果写入须当前未归档、板块启用、账号仍为启用学员、参与区间有效且对应周期有参与周。停用或移除学员后督导不能通过历史入口绕过。认证、补封和事务沿用原入口。

- 400 INVALID_INPUT / MODULE_DISABLED / PLAN_INCOMPLETE 分别表示格式或字段错误、板块关闭、原提交条件未满足。
- 401 UNAUTHORIZED，403 ACCOUNT_DISABLED / FORBIDDEN / MUST_CHANGE_PASSWORD，404 NOT_FOUND 沿用原口径。
- 409 VERSION_CONFLICT 对愿景及成果返回最新记录供核对，保留本地输入，禁止自动覆盖。TERM_READ_ONLY / NOT_PARTICIPATING / PLAN_LOCKED / WEEK_FINAL_LOCKED 按学期、参与及原计划锁处理。两类删除确认见上文。

### 验证入口

`tests/v27-m1.test.ts` 覆盖隔离旧库、文化与自然日、隐私、授权、独立成果、迟到与封存、删除、复制及查询次数。运行 `npm test` 和 `npm run build`。M1 不变更前端、群推送、导出或原复盘隐私，不代表通过后续独立门禁。
