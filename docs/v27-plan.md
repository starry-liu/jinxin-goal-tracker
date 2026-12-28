# v2.7 技术对照与 M1、M2 对接

基线 8d52e5f，SQLite v5。M1 仅提交服务端、共享类型、测试与本文。Gate A1 后进入 M2，Gate A2 后进入 M3，Gate B 后另行授权部署。

|范围|沿用|修改|新增|
|---|---|---|---|
|数据|users、terms、module_configs、participation_periods、week_rules、week_submissions、daily_tasks、weekly_snapshots 及修订视图、触发器|M1 system_settings 增键，三个目标表增可选字段|M1 文化、阶段、模板、愿景、成果头与流水、快照共享授权。M2 配对、支持、成长瞬间与反馈字段|
|服务及路由|Fastify 鉴权、事务、补封、北京时间、layers、ledger、copy、review|M1 bootstrap、today、工作台、goals、历史修订读取新字段；复制仍仅复制目标文字|文化设置与读取、愿景、独立成果、撤权和删除确认|
|前端（M3）|App、Today、Workbench、WeekRow、GoalListModal、DailyPlanModal、ReviewModal、Reports、Terms、Admin、PWA|手机四栏、旅程六段首页、承诺与标准编辑、复盘第四问、教练反馈、三视图|文化表单、成果观察、成长伙伴、支持请求、团队成长瞬间、技术对照与三份角色指南|
|权限|本人、启用模块总监、教练、管理员与组合身份；按请求重新鉴权|总监可协助成果纠错，不能代授权；复盘继续本人及原督导可见|M1 仅记录本人授权，M2 仅有效配对并明确授权才可见，失格即时撤权|
|报表导出|行动矩阵、周明细、图表、成绩、历史及 CSV 原口径|M2 在队列增加待支持|M2 按层级和复合键去重的成果视图和独立 CSV，不导出私人反思|
|企微|渠道、时间、开关、限频、重试、去重、数字、名单和提醒|M2 仅改标题及引导语|不新增发送任务，不传私人内容及成果证据|

## v6 数据设计

006_v27.sql 随原事务按版本 0…5 顺序执行，v6 重启跳过。品牌三键 brand_title、brand_subtitle、brand_slogan 缺失才初始化，system_title 不覆盖。term_cultures 和 term_milestones 按学期隔离，module_prompts 按板块隔离，均无预填记录。growth_visions 主键为学期、用户。三个目标表追加 success_criteria、target_value、target_unit、shared_with_partner，默认空串、NULL、空串、0。L4 继续承载行动。

goal_outcomes 头、goal_outcome_revisions 追加流水和快照目标授权按 (term_id,module_code,user_id,goal_level,period_key,goal_id) 定位。L1 周期为空串，L2 取周一归属月，L3 取周一。流水追加 revision，禁止 UPDATE、DELETE 与替换；无目标级联删除。删除仅标记 goal_deleted_at，保留观测时原文和记录者。历史修订新增 ID 预留自增号，防止后续真实计划复用。旧快照仅在读取时补默认字段。

封存周 L3 只认有效快照。修订移除的目标如已有成果，确认归档后仅从历史接口读取。L1/L2 单周替换时，实时目标或其他有效快照仍引用的成果继续保留。v5 升级时，`legacy_snapshot_goal_map` 为历史修订新增的 L1/L2 目标分配独立编号，按快照、层级、原局部编号和连续修订区间定位。封存原件中的目标沿用原编号。两张上级目标表的自增序列同步预留映射编号。工作台、成果与修订详情按学员批量加载映射，后续修订使用接口返回的编号。原封存与修订 JSON 保持不变。

对外只升级一次。M2 已扩展 006，开发验证需从 v5 隔离副本重建，不能假定中间 v6 自动执行第二次。上线前另行在线热备，验证恢复副本完整性、外键和历史成绩。回退须匹配旧镜像与旧库，保留升级后新数据另行核对。

## M1 契约

前缀 `/api/v1`，沿用 Bearer、`{code:0,message:"ok",data}`，失败读 HTTP 状态与 `{code,message,data?}`。时间戳均为毫秒，日期为北京时间 YYYY-MM-DD。具体类型见 `src/shared/types.ts`。配置 PUT 仅更新明确传入的字段，未传保留。未改密的受限会话仍只返回受限信息。

|方法及路径|请求|data|
|---|---|---|
|GET、PUT /admin/brand|PUT 为 Partial<BrandDTO>，title 1–150 字，subtitle、slogan 各至多 500 字|BrandDTO，含 title、subtitle、slogan|
|GET /terms/:termId/culture、PUT /admin/terms/:termId/culture|CultureWriteRequest，详见下文|CultureContext，含 brand、culture、journey|
|GET /modules/:moduleCode/prompts、PUT /admin/modules/:moduleCode/prompts|PromptWriteRequest，可传 promptsEnabled、goalPrompt、criteriaPrompt、example|ModulePromptDTO，另含 moduleCode。无记录时按板块提供中性示例，关闭后前端隐藏提示|
|GET、PUT /growth-vision|GET 可传 termId。PUT 修改正文传 content 和 revision，切换共享传 sharedWithPartner 和 shareRevision，可合并提交|GrowthVisionDTO 含 termId、userId、content、sharedWithPartner、revision、shareRevision、updatedAt。两个版本初始均为 0。正文实际变化才校验并递增 revision，授权实际变化才校验并递增 shareRevision。|
|GET /auth/bootstrap|可传 termId 选择已确认学期的文化，currentTerm 仍指当前|保留原字段，加 CultureContext，品牌独立于 systemTitle|
|GET /today|本人当前学期|保留 TodayDTO 原字段，加 CultureContext、growthVision 与 commitments。每条承诺是含 moduleCode 和 OutcomePair 的本人 L1 GoalDTO。无当前学期时 term、culture、journey、growthVision 为 null，modules、commitments 为空数组，仍有 brand|

CultureDTO 用 termId 关联学期。termCode、teamNickname、partnerLabel 至多 100 字，teamManifesto、sharedVision 至多 5000 字。未配置的文本为空，界面可展示 term.name，partnerLabel 空值展示「成长伙伴」。milestones 不传不变，传数组整体替换，[] 清空。每项需 title（1–200 字）、startDate，可传 endDate（默认同日，不早于起日）、description、整数 sortOrder（默认从 1 排）、本期已有 id。最多 20 项，按 sortOrder、id 排序。里程碑只是展示信息。journey.totalDays 包含首尾两天，currentDay 开始前为 0，期间从 1 起，结束后为 totalDays，status 依次为 UPCOMING、ACTIVE、ENDED。不读取执行日历。

### 承诺与观察

以下路径以 `/workbench/:moduleCode` 为基准。termId 缺省取当前，前端写入应冻结 termId、板块、用户及周期。目标识别必须同时使用 goalLevel、periodKey、goalId。例子为 `{"goalLevel":"L3","periodKey":"2027-01-11","goalId":3}`。

- PUT /term-goals、/months/:yearMonth/goals、/week/:weekStart/goals 的版本、条数、权限与 v2.6 相同。GoalInput 新增 successCriteria（≤5000 字）、targetValue（有限数值或 null）、targetUnit（≤50 字）、sharedWithPartner（布尔）。按 id 部分更新，旧客户端可只发 id 和 content。空串和 null 可显式清除标准与数值，0 是真实数值。兼容 /upper-goals、整周保存、提交及历史修订。无新增必填项，L4 仍仅记录行动。复制只带周目标正文，不带授权或成果。
- GET /panorama 和周详情在各级目标上增补标准及 OutcomePair。完整工作台只给授权对象加载成果，名单与报表不加载私人正文。按人、学期、板块批量取头、封存前最后一版与授权并建索引，不逐目标查询。提交前后都用原有计划版本，成果记录不参与计划版本散列。
- GET /outcomes 可传 termId、userId（督导），返回 GoalOutcomeDTO[]。同时传三级定位字段则返回单条。已归档解绑记录查 GET /outcomes/history，带同一定位与用户，返回定位、goalDeletedAt 和按 revision 升序的 versions。仅凭数字 ID 不能定位。
- PUT /outcomes 用 OutcomeWriteRequest，传定位、revision（初始 0）和至少一个观察字段。总监代录另传 targetUserId、非空 reason。返回定位与 OutcomePair。省略的字段沿用上一版。outcomeStatus 为 UNRECORDED / ACHIEVED / PARTIAL / NOT_YET / PENDING_CONFIRM。actualOutcome、evidenceNote、nextStepNote 各至多 5000 字，actualValue 是有限数值或 null，actualUnit 至多 50 字，occurredDate 和 reflectionWeekStart 为日期或 null。后者必须引用本人同学期同板块的已有复盘，不复制正文。本人可同传 sharedWithPartner。服务端写 recordedBy、recordedAt、authorRole（STUDENT / DIRECTOR）、goalContentSnapshot、revision、timing，头与流水在同一事务提交。
- PATCH /sharing 传定位、termId、kind（GOAL 或 OUTCOME）、sharedWithPartner，建议同时传 shareRevision，OUTCOME 可另附当前 revision。返回定位、kind、sharedWithPartner 与递增后的 shareRevision。计划已锁或本周已封也可操作。只更新授权并记审计，不改变计划版本、成果业务 revision、历史原件或成果流水。
- OutcomePair 含 sealCutoffAt、currentOutcome、sealedOutcome。周取 week_rules.sealed_at，月/期须所属周全部封存才取其中最晚时点。未封时 sealedOutcome 为 null。记录时间不晚于截止或尚未封存时 timing 为 SEAL_TIME，严格晚于时为 POST_SEAL。按服务端录入时间判断，补录早期发生日期不影响结论。已封时使用最后一条截止内流水；从未记录返回 UNRECORDED、revision=0、actualValue=null、timing=null。打卡、灯色、定稿、统计分母与成果相互独立。
- 删除有关联记录的目标会返回 409 OUTCOME_CHANGE_CONFIRMATION_REQUIRED。data 含 goalIds、details（含层级、周期、原文、版本与结果摘要）、outcomeConfirmationVersion。核对全部影响后原请求加 confirmedGoalIds 和 outcomeConfirmationVersion 重交。合并请求中同号按明细区分层级，ID 列表去重。成果再变化需重新确认。若同时出现 TASK_CHANGE_CONFIRMATION_REQUIRED，保留任务确认参数，两类确认互不替代。总监历史修订预览另返回 outcomeConfirmation，执行时仍需 previewVersion 与 confirmedTaskIds。原周成绩仅由原有历史修订流程产生追加版本。

### 伙伴授权并发约定

- 成长愿景支持先授权后填写，空正文初始版本为 0。只切换共享时可以省略正文版本，附带未变化的正文也不会推进正文版本。只更新正文时省略共享字段，保留最新授权。两项都变更时必须同时通过校验，否则返回 409 VERSION_CONFLICT 和最新愿景，两项都不写入。旧客户端仅带 revision 可首次授权或撤权，撤权后重新开启必须带最新 shareRevision。

- 目标与成果各有独立的 `shareRevision`，初始为 0。工作台及 GET /outcomes 的目标用外层版本，成果用 `currentOutcome.shareRevision`。请勿混用两个版本，也不要从封存结果或历史流水读取当前授权。仅存于历史修订的目标同样有独立版本。
- 只改正文时省略 `sharedWithPartner`，服务端保留当下授权和授权版本。L1/L2 正文版本不含授权字段。拆分及合并保存时，若要同时改变共享，在对应目标行内传 `sharedWithPartner` 与读取时的 `shareRevision`。PUT /outcomes 在请求顶层传这两项。实际改变授权时版本加一。只切换开关请用 PATCH /sharing。
- PATCH 校验传入的授权版本。正文保存仅在请求改变授权时校验。冲突返回 409 VERSION_CONFLICT，data 含当前记录与最新授权。保留草稿并请本人核对，禁止自动用新版本重试旧开关。旧版 PATCH 不带版本仍按明确授权操作处理。
- SQLite 006 在三个目标表、快照授权、成长愿景及成果头和流水中保存 share_revision。三个目标表和成果头另存 content_share_revision，记录上次保存该条正文时的授权版本。独立 PATCH 不更新该基线。旧版正文请求未带授权版本却要改变授权时，只有基线等于当前授权版本才可写入。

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

## M2 数据与接口（Gate A2）

从已签收 M1 的 6a372b7 继续开发。仍用 SQLite v6，001～005 不变。上线前以 v5 热备隔离副本验证，禁止把 M1 试验库当成生产升级起点。006 在同一事务中追加以下数据结构。

|存储|约束和用途|
|---|---|
|weekly_reflections|新增 discoveries，旧行默认空串。无额外分享开关。|
|weekly_followups|新增 observation、appreciation、question、suggested_next_step，默认空串。next_checkin_date 可空。作者和原不可删除规则不变。|
|partner_pairs|按学期与两人 ID 关联。无序用户对的部分唯一索引防止未决或有效邀请重复，插入和更新触发器检查两端已有配对。保存协调人、双方确认时间、生效及结束时间、状态、版本。|
|support_requests|按学期、申请人和受邀人建收发索引。保存可选模块、邀请渠道、配对 ID、需求、沟通时间、回应及首读、回应、结束时间。|
|team_moments|按学期和发布者存储正文、帮助说明、可选板块与自愿公开的目标摘要。withdrawn_at 非空即从公开列表移除。|

路径均以 `/api/v1` 为前缀。新建记录 revision 从 1 开始。PATCH 带上读取时的 revision，冲突返回 409 VERSION_CONFLICT，保留输入并重读。配对及支持接口可传 termId，缺省取当前，建议 M3 显式传入。历史或已归档学期无当前伙伴访问，错误为 409 TERM_READ_ONLY。失格或越权为 403 FORBIDDEN 或 404 NOT_FOUND。时间戳为毫秒。授权、变更与审计均在同一请求事务内执行。共享类型见 src/shared/types.ts。

### 复盘与教练反馈

- PUT /workbench/:moduleCode/week/:weekStart/reflection 沿用原请求。四问依次为 summary、blockers、discoveries、nextAdjustments。新增 discoveries 可选，最多 1000 字，省略保留旧值，传空串清除。
- POST /workbench/:moduleCode/week/:weekStart/followups 仍传 userId。可传 content（最多 2000 字），可分别传 observation、appreciation、question、suggestedNextStep（各最多 1000 字），至少有一项非空。没有正文时按顺序拼接为兼容摘要，完整结构字段单独保留。nextCheckinDate 为 YYYY-MM-DD 或 null，followupStatus 为 COMMENT、FOLLOWING 或 RESOLVED。PATCH /workbench/:moduleCode/followups/:id 仅作者可修订，带 revision。标为已完成本次跟进不变更欠项。
- GET /workbench/:moduleCode/week/:weekStart/review 仍仅本人和有巡检权限的督导可读。GET /workbench/:moduleCode/reviews?termId= 返回本人 WeeklyReviewDTO[]，仅已开始且参与的周，带 reflection、followups、当周 L3 与主动引用该周复盘的成果摘要。不存在未来复盘待办。

### 成长伙伴

1. GET /partner-pairs/candidates 返回可邀请学员的 id、displayName、avatarBg。POST /partner-pairs 传 inviteeId，学员发起时本人已确认。POST /admin/partner-pairs 传 inviterId、inviteeId，双方初始均未确认。反向或同向重复请求返回同一 PENDING 记录。已有有效伙伴返回 409 PARTNER_CONFLICT。
2. GET /partner-pairs 返回本人的配对记录，GET /admin/partner-pairs 供管理员协调。列表仅含 PartnerPairDTO 及 inviterName、inviteeName，不包含任何共享内容。PATCH /partner-pairs/:id 传 revision、action。受邀人可 ACCEPT 或 DECLINE，学员发起人可 WITHDRAW。协调邀请由双方各自 ACCEPT，第一人确认后仍为 PENDING。第二人确认后 ACTIVE，同事务拒绝冲突未决邀请。任一方 END 解除。状态变更记审计。
3. GET /partner-pairs/shared 返回 PartnerSharedDTO。后端从当前登录人定位另一方，每次校验配对、双方启用学员身份和有效参与区间。可传 userId 作为预期对象，不匹配则拒绝。按对方当前参与的启用板块加载。growthVision 为空或共享文字，goals 与 outcomes 分开授权。成果不附目标原文、证据、下一步和复盘。requests 只含本次配对下双方可见的请求。共享仅取实时目标授权或当前快照授权，冻结 JSON 不能恢复已撤销的授权。
4. 沿用 M1 的 PUT /growth-vision 和 PATCH /workbench/:moduleCode/sharing。共享面向当前有效伙伴。切换授权、邀请、确认、拒绝、撤回及解除均留审计。停用、退出学员身份、无有效参与板块、解除或学期归档立即拒绝伙伴数据访问。

### 支持请求

- GET /support-requests/candidates 可传 moduleCode，返回基础成员与 roleLabel。POST /support-requests 传 supporterId、needText（1～1000 字），可传 moduleCode、preferredTime（最多 200 字）。角色重合时优先按当前伙伴发起，其次为教练、板块总监。未选板块时总监至少管辖申请人参与的一个启用板块。每次读写复核原渠道，伙伴请求绑定原 pairId，重配不恢复旧交流。
- GET /support-requests 仅返回本人收发状态和 ID，省略 needText、preferredTime、responseText。GET /support-requests/:id 返回 SupportRequestDTO。受邀人首次打开正文或伙伴共享页展示正文时记录 viewedAt，不增加业务版本。界面应提示已查看内容无法保证外部撤回。
- PATCH /support-requests/:id 传 revision 与 action。受邀人在 PENDING、RESPONDED 状态可 RESPOND，传 responseKind 为 ASSIST、REPLY、DECLINE，responseText 最多 1000 字，REPLY 必填。申请人可 WITHDRAW 待回应请求，撤回后受邀人不可再读取。申请人也可 CLOSE 待回应或已回应请求。终态不再修改。教练写权限仅扩展到回应本人收到的请求。
- GET /today 存在当前学期时新增 supportSummary，含 pendingIncoming、pendingOutgoing、latestPartnerResponse。支持请求不触发企微，不计入考核。

### 团队

GET /terms/:termId/team 仅限本班有参与记录的启用学员、教练、启用模块总监、管理员。返回 TeamDTO，含班级文化、里程碑、旅程、当前伙伴基础信息、公开 moments 和 actions。集体 total、done 合计启用板块内有效参与周的正式行动，progress 为加权百分比，无行动为 null，封存周沿用有效成绩。无个人排行。

POST /terms/:termId/moments 传 kind（MOMENT、CONTRIBUTION）和 outcomeSummary（1～1000 字）。可传 helpToOthers（最多 1000 字）、moduleCode 和 goal（GoalLocator）。关联时仅从本人该板块有效目标中读取发布时的标题，须在界面预告其将公开。PATCH /terms/:termId/moments/:id 仅作者可用，传 revision 与变更字段，goal 传 null 解除关联。单独传 revision 和 withdraw=true 撤下，历史学期也可撤下。

### 督导三视图与通知

- 行动执行沿用 /reports/:moduleCode/panorama、/export.csv，数字、字段、编码不变。
- GET /reports/:moduleCode/outcomes?termId= 返回 OutcomeProgressDTO。groups 中 L1 空周期、L2 周一归属月、L3 周一起日分别统计，空周期保留零值。当前启用学员按学期、板块、学员、层级、周期与规范目标编号去重，封存周读有效修订，已解绑成果排除。可选 userId 仅限本人或板块巡检者，返回该学员分组与 goals 明细。无此参数只返回统计。未录入归 UNRECORDED，不视作失败。recordedCount 为其余四种状态合计，sealTimeCount 与 postSealCount 按当前头最后录入时点互斥统计，封存时原值仍查 M1 sealedOutcome。
- GET /reports/:moduleCode/outcomes/export?termId= 仅管理员、教练、当前板块总监可导出全部当前可见学员，UTF-8 BOM。列明统计日期、名单范围、周期、标准、实际成果、未记录或封存时点。无证据备注、复盘、愿景、支持交流或伙伴信息。
- GET /reports/:moduleCode/support-queue?termId=&focusWeek= 仅上述督导可见。返回 SupportQueueDTO[]，含当前周预警、未交与欠项、本人受邀且仍可见的未结束请求摘要。已正式提交且全周非零行动全部完成为 COMPLETED。有 FOLLOWING 评语或本人已同意协助为 SUPPORT_ARRANGED，其他需处理项为 NEEDS_ACTION。查看请求正文仍需单独核验权限。
- 企微仅更新四类标题与引导语，沿用原计划时点、开关、双渠道、真实数字、名单、提醒、限频、分片与重试。没有新增通知任务。测试使用模拟传输，见 tests/v27-m2.test.ts。

## M3 前端页面、组件与交付清单

本阶段沿用 v6 数据库和已有角色。无新增数据库版本、无新增前端依赖。界面文案中的“承诺”仍使用原目标主键与周一归属月，旅程天数、行动完成率、真实成果状态分别展示。

| 页面 | 组件与数据流 | 保留与变化 |
| --- | --- | --- |
| 登录与全站 | main.ts、session.ts、App.vue、Auth.vue | 保留安全回跳、跨标签会话、PWA 离线壳、前台和联网校准。学员默认 /today，纯督导默认 /reports。复合身份可切换本人和督导视角。手机本人视角固定四栏并预留安全区。 |
| /today | Today、Journey、Vision | 品牌旅程、本期成果承诺与愿景、今日有效行动、本周进度、支持摘要、成长复盘。打卡等候服务器确认，沿用原倒计时和往日欠项。 |
| /workbench | Workbench、WeekRow、GoalListModal、Criteria、PlanModal、HistoryEditor | 独立编辑 L1/L2/L3，按板块加载可折叠提示和选填标准。保留 L4 按日编排、复制上周、铺满、四级锁、原位纠错、历史修订与纯净提交。封存周可展开该周的上级承诺。 |
| 成果与授权 | OutcomeButton、OutcomeModal、OutcomeImpact、ArchivedOutcomes | 按学期、板块、学员、层级、周期与目标 ID 定位。正文保存不夹带授权，独立切换传 shareRevision。冲突保留本地输入供核对。按需显示封存结果、晚到更新和历史流水。删除确认冻结原请求，保留任务和成果两种确认凭据。 |
| /reviews | Reviews、ReviewModal、Feedback、reviews.ts | 本人已开始的参与周按时间倒序，展示承诺与引用成果。四问复盘、结构化反馈及沟通日期兼容旧记录，反馈与复盘各自校验版本。 |
| 支持与配对 | SupportModal、Team、MomentModal | 首页、复盘、团队和待支持共用请求面板。候选、收发、首读和回应由服务端裁定。团队展示文化、里程碑、集体行动、邀请、授权摘要与公开分享。服务端逐次验权，前台团队页每 10 秒复查，也可点刷新团队，已读内容无法远程收回。 |
| /reports | Reports、GrowthReport | 保留行动矩阵、图表和原 CSV。按层级独立汇总成果并支持授权下钻与独立 CSV。待支持只向授权督导显示，处理请求及反馈不改变行动判定。 |
| /admin | Admin、Terms、CultureAdmin | 原学期排期和规则保持独立，新增品牌、分学期文化与里程碑、分板块模板、管理员协调邀请。协调不等于配对成功。 |

### M3 读取契约补充

沿用 /api/v1 前缀。以下字段在原权限检查后返回，不扩大写权限。

- GET /terms/:termId/team 的有效 partner 增加 title。配对共享仍以 /partner-pairs/shared 单独验权。
- GET /support-requests 列表增加 requesterName 与 supporterName，供收发列表识别双方。请求长文在打开详情时读取。
- GET /reports/:moduleCode/support-queue 增加 following，表示对应周是否有待继续支持的跟进。
- GET /workbench/:moduleCode/outcomes/history?archived=1&termId=…&userId=… 按原本人或板块巡检权限返回已归档目标索引，每项含 goalLevel、periodKey、goalId、goalContentSnapshot、goalDeletedAt。选择一项后按原完整定位参数读取 versions，不会复活已删除目标。

### 验收与操作说明

- Node 22 依次执行 `npm test`、`npm run build`、`npm run test:e2e`。沿用 e2e.mjs（含 v24）、v25-e2e.mjs、v26-e2e.mjs 的业务校验。
- v27-e2e.mjs 使用临时空库、固定北京时间与独立浏览器上下文，在 1440×1000、375×812、390×844 验证管理员、本人、兼任总监与教练。校验导航、横向溢出、锁后录入、删除确认与归档、授权收回、配对解除、公开分享、支持闭环、成果导出与 API 零缓存。删除确认按真实 409 及业务码单独断言。
- [学员手机端简明使用说明](guide-student-mobile.md) · [教练与总监操作说明](guide-coach-director.md) · [管理员文化配置说明](guide-admin-culture.md)
- 本地测试与提交不代表生产切换。上线仍需独立 Gate B 签收和热备。
