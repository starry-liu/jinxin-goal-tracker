# 尽心致胜 · LP 领袖行动 v2.7.1 班级独立管理总方案

本版一次上线，内部按 M1 至 M5 验收。本文区分已实现接口和后续契约。当前已实现 M1、M2、M3，不能据此直接升级线上库。基线为 81241aed 的 v6。以用户确认的六项决定为准，团队只保留成长瞬间和团队贡献，不做欣赏、审批或积分。

## 1. 边界与数据模型（M1）

一个班就是一个 terms.id，名称、展示编号都不是主键。账号 ID 稳定，只有一个当前执行班。账号启停、凭据、管理员、品牌、平台设置、备份归全局。学员、教练、总监、排序、规则、群配置、模板、文化和活动归班级。身份从库中实时解析，JWT 不缓存业务权限。

SQLite 的 001～006 不变。007_v271.sql 与 db/classes.ts 在同一事务创建和填充下表，最后写 user_version=7。时间存 UTC ISO 文本，接口为毫秒，北京日期及周一起始月份仍由原日历服务计算。位字段为 0/1，API 返回布尔值。

|表|键、字段与约束|
|---|---|
|term_members|主键 (term_id,user_id)，外键 terms/users。member_status、is_student、is_coach、allow_exited_history、joined_at、ended_at、sort_order、role_source、revision、created_at、updated_at。学员与教练互斥，只有退出者可开历史授权。在班结束时间为空。按用户反查班级、按班状态与序号读取名单。|
|term_member_events|id，成员复合外键、operator_id、action、detail_json、created_at。MIGRATE、JOIN、UPDATE、EXITED、REJOIN、GRADUATED 保留每次变更证据。新操作同时记 audit_logs。|
|term_module_configs|主键 (term_id,module_code)，原 module_configs 继续承担四板块词典及所有旧外键。独立保存名称、排序、启用与置灰方式、执行日 JSON、逐日必填、催填与截止日时、日检核及预警、封周日时、L1/L2 第几周星期时间、L3 日时、L4 常规截止、四通知开关、两群地址、revision、webhook_version、config_source、updated_at。群地址变化另增 webhook_version。|
|term_module_directors|主键 (term_id,module_code,user_id)，成员复合外键及词典外键，created_at。成员和指派两侧均有触发器防止教练兼总监。|
|term_module_prompts|主键 (term_id,module_code)，prompts_enabled、goal_prompt、criteria_prompt、example、revision、updated_at。每班四份独立文案。|
|term_features|term_id 主键。theme_key 限 INDIGO、TEAL、AMBER。partners_enabled、support_enabled、moments_enabled、reflections_enabled、journey_enabled 五项默认开，revision、updated_at。|
|migration_issues|id、term_id、可空 user_id、issue_code、detail、created_at。供部署核对，不产生授权。|
|week_goals|仅追加 no_action_needed，默认 0，M3 接入 L3 写入、快照和展示。|

class_users 只从成员表取班内角色和排序。active_class_directors 联查有效成员与启用账号。current_directors、current_module_configs 用于当前调度，空库可读取候选配置，不产生考核。旧 users.is_student、is_coach、sort_order 和 module_directors 仅作迁移输入，不作班级授权。旧 v4 教练约束留在原表，授予老教练全局管理时清掉遗留全局教练位，班内教练身份仍由成员表提供。

沿用 term_cultures、term_milestones、week_rules、period_lock_rules、lock_overrides、participation_periods、周单、目标、任务、原件与有效修订、愿景、成果及流水、共享授权、伙伴、支持、复盘、反馈、团队分享和通知表。无第二套成绩、参与或计划系统。

## 2. 旧库还原与对账

1. 当前班采用 MIGRATED。取现有全局角色、总监指派、参与区间、周单、封存及上级目标证据的并集。保留最早 starts_at、原排序及原身份，不按升级日期推算入班。无学员身份的旧记录不恢复考核，纯管理员不自动入班。复制真实配置、版本、两群地址与已有提示，未配置提示采用原中性默认值。不调用参与同步、周规则生成或消息补发。
2. 历史班采用 HISTORICAL_INFERRED。只认该班的原快照、参与区间、周单。区间取最早开始、最晚结束及是否仍开放。已归档班以末周各板块最晚 week_lock_at 为界，缺少末周规则时取北京末日 24:00。末周有快照、归档统一闭合或实际闭合时间达到该界限（含相等）时认定 GRADUATED。提前退出、未闭合或结束时间不明且没有其他结业证据时记 EXITED，历史入口默认关闭，并写入 VERIFY_EXIT 供人工核实。切走班保留开放关系，结束不明者不自动恢复参训。缺失的真实起止时间留空。管理员须核实不确定项后再启用。绝不从当前角色推断历史督导。
3. 各历史板块取最后一条已知 week_rules 的实际日期、提醒、常规截止（缺失时使用已知截止）、周目标锁、日检核及封周时间，午夜还原为前一日 24:00。来源 WEEK_RULE，无周规则的板块为 UNKNOWN 且关闭。未记录的默认参数仅作配置占位，历史成绩仍读取原周单与快照。历史机器人留空，推送开关关闭。未执行候选班用空白配置。
4. UNKNOWN_SUPERVISORS、PARTIAL_CONFIG 提示历史授权与规则不完整。OPEN_PERIOD_CONFLICT、MISSING_PERIOD、FORMER_STUDENT、UNKNOWN_JOIN、UNKNOWN_END 标记不一致或缺失的参与证据。核实依据是原记录，不能以问题单直接授予权限。
5. M1 隔离测试先恢复 v6 表和旧角色，再运行正式迁移并重启两次。对照账号、学期、原模块与总监、提示、参与、规则、锁、周单、行动、成果、伙伴、支持、复盘、快照、通知原行及新增成员和事件，检查 integrity_check=ok、foreign_key_check 为空。失败回滚整个事务，v7 重启不重复回填。
6. M5 Gate C 才操作获授权的真实在线热备副本。先隔离网络和发送器，记录版本、文件哈希、按班/周/板块的人数、任务数、完成数、按时/补交、原件与有效修订、成果版本、参与起止、消息状态及配置摘要，升级后逐项核对并人工核准问题单。不得输出密钥。任一权限或成绩差异未解释则停发版。正式切换前停写并再备份，回退须恢复配套旧镜像及完整 v6 备份，禁止仅改版本号或混用 WAL。验收后才开放写入及发送。

## 3. 权限和流转

|身份|业务读取|写入与管理|
|---|---|---|
|停用账号|所有班级拒绝|禁止登录，旧会话失效|
|未入班|仅本人账号、改密、退出|没有班级业务权限|
|在班学员|本人成长记录、班级授权范围的团队与汇总|本班当前启用且参与的板块，依原四级锁、版本和确认机制写本人记录|
|兼任总监的学员|学员范围加负责板块巡检|本人按学员规则，他人按总监规则|
|本班教练|班内授权巡检|可写自己的反馈、处理受邀支持，不能改计划、锁、成绩或打卡|
|本班总监|本班负责且启用板块|授权补交、锁控、带理由修订、反馈，不能代打卡|
|纯系统管理员|全局账号、班级管理及既有授权巡检|可管配置、成员、排序，不自动获得总监纠错、考核或代交权|
|毕业成员|账号启用时只读本人档案|无当前业务写权限|
|退班成员|默认无入口，显式授权后只读本人档案|不恢复参与、伙伴与督导角色|

管理员兼任班内角色时分别判断管理权和业务权。访问他人愿景、复盘、支持正文、成果和伙伴共享仍遵守 v2.7 的逐项边界。历史只读不包含其他成员档案。班级角色不写入全局账号。

首次选入为 ACTIVE。ACTIVE 可变更角色、转 EXITED 或 GRADUATED。退班或毕业关闭该班开放区间，终止伙伴和未决邀请，保留支持、原计划及封存。零长度区间不造假时长，事件仍保留。再次显式选入 ACTIVE 创建新区间，历史授权清零。归档后仅允许为已有退班成员调整本人历史授权。全局停用封锁所有班级，重新启用只同步当前仍在班的学员。

新增参与必须同时满足账号启用、当前未归档班、ACTIVE 成员、学员、该班板块开启。预备班只存名单，开班时才生成参与。单纯切班不重开原有区间，不延长人工许可。旧班已开展周依原周规则静默补封，切回继续原有实际义务和免做规则。

## 4. M1 已实现 REST 契约

统一前缀 /api/v1，Bearer JWT。GET 用 query，写操作用 JSON，路径 termId 与请求体不得冲突。成功沿用 data 包装，400 INVALID_INPUT、401 UNAUTHORIZED、403 ACCOUNT_DISABLED / MUST_CHANGE_PASSWORD / FORBIDDEN、404 NOT_FOUND、409 TERM_READ_ONLY / VERSION_CONFLICT / ROLE_CONFIRMATION_REQUIRED。冲突保留客户端草稿、重读再试算，不自动覆盖。

### 身份、账号和班级

- GET /auth/bootstrap?termId= 返回 account（id、username、displayName、title、avatarBg、status、isAdmin）、activeTermId、activeTerm、selectedTermId、availableTerms、termAccess、features、modules、culture、journey、brand、serverTime。兼容 user/currentUser、currentTerm、terms、systemTitle。termAccess 含 termId、memberStatus、isStudent、isCoach、directorModules、enabledDirectorModules、allowExitedHistory、canAccess、isReadOnly。未选默认当前可访问班，无则 null 和空数组。管理员可见候选班，其他人仅见获准的已确认班。强制改密仍只返回受限身份。
- GET /admin/accounts 返回账号基本信息和 memberships（班级、成员状态、角色、排序、版本）。POST 同路径接受 username、displayName、password、title?、avatarBg?、mobile?、isAdmin?、status?。PATCH /admin/accounts/:id 更新资料与启停，POST 同路径加 /reset-password 接受 newPassword。禁止夹带班内身份。兼容 /admin/users 的旧资料与显式角色操作，创建带角色时必须给 termId，绝不由账号创建隐式入班。
- GET /admin/terms 返回学期及 lifecycle、hasData、日历。POST 新建传 name、startDate、endDate、isConfirmed?、isCurrent?、templateTermId?。PUT 修改或激活传 id 和变更字段，归档用 isArchived。previewOnly=true 返回 readiness、affected、affectedTasks、previewVersion。正式提交移除 previewOnly 并带回 previewVersion，版本绑定来源配置、目标、当前班、名单和影响，旧调用可省略。无效时间和身份冲突阻断，宣言、总监、机器人缺失仅 warnings。readiness 包含 students、studentCount、firstWeekExemptCount、enabledModules（directorIds、firstWeekDates、首周免做人数、双群配置布尔值）、hasManifesto、oldUnsealedWeeks。
- 首周预览与生成周历使用同一保留规则。已封存、已到封周时点、已开放或已有实际计划的周保留原规则。enabledModules 各项提供 firstWeekDates、firstWeekDailyCutoffTime、firstWeekIsAssessed、firstWeekExemptIds 和 firstWeekExemptCount。已过封周点的未执行空周免考封存。切回时保留原有提交和逾期义务。总免考人数按全部启用板块均免考的学员去重。周规则、名单或免考结果变化使旧预览失效，返回 409 VERSION_CONFLICT。
- 已激活或有真实参与区间的班级（含已全部退班、尚无周单）返回 hasData=true，改期预览与写入均返回 409 TERM_READ_ONLY。未归档时可改名。无业务数据、从未激活的候选或预备班可调整日历。
- 归档预览 readiness.graduatingStudents 为本班 ACTIVE 学员的 id、displayName、revision 列表，graduatingCount 为人数。按成员身份结业，含兼任总监及账号暂时停用者。名单绑定 previewVersion。归档事务关闭参与、结束有效配对和未决邀请，将名单转为 GRADUATED，写入 endedAt、递增 revision 并逐人记录 GRADUATED 事件。原 EXITED 的退班时间及授权不变，纯教练和纯总监不标毕业。毕业学员保留本人只读入口和原封存报表记录，不新增考核。
- 归档后功能开关、板块规则及提示（含兼容入口）、班级文化、里程碑和成员角色冻结，修改返回 409 TERM_READ_ONLY。仅允许管理员给已有 EXITED 成员调整 allowExitedHistory。
- 空白班仅默认启用事业。模板复制规则模式、板块开关、提示、功能开关、主题及伙伴称谓，重置版本。专属宣言、里程碑、群地址、名单、总监、精确锁、伙伴、目标、成绩和消息不复制。没有复制私有资料的选项。
- GET /admin/migration-issues 返回班级、账号、问题码、说明、时间。GET /admin/terms/:termId/members 和 /members/:userId/events 分别返回名单与事件（后者在同一班级路径下）。

### 成员、排序、规则

班级前缀为 /admin/terms/:termId。

- POST /members/preview 和 POST 或 PUT /members 接受单条、{members:[...]} 或 {userIds:[...], ...公共字段}。单条含 userId、isStudent?、isCoach?、directorModules?、memberStatus?、sortOrder?、allowExitedHistory?、revision?。新增默认学员，纯总监明确 isStudent=false。预览返回 changes（before/after）、impact（weeks、periods、pairs、support，不含私信正文）及 previewVersion。已有成员必须先预览，同一请求带回版本，单人也可 PATCH /members/:userId。新增允许直接写入。批次原子生效，返回 members 及参与 changes。
- GET /roster?termId= 和 PUT /roster/order（termId、rosterVersion、完整有序 userIds）供管理或获授权总监使用。版本绑定班级与名单，拒绝跨班、漏人、重复或失效版本。仅更新班内 sort_order。
- GET /modules/:moduleCode、POST 同路径加 /preview、PUT 原路径沿用 v2.6 四级锁、syncUnsealedWeeks、统一延期契约，previewVersion 与当前班级配置、受影响计划及名单绑定。规则保存不覆盖其他班。Webhook 只返回配置标志与掩码。PUT 同路径加 /directors 传 userIds 全量替换。兼容 /admin/modules/:moduleCode 默认当前或传 termId。
- GET/PUT /modules/:moduleCode/prompts 接受 promptsEnabled、goalPrompt、criteriaPrompt、example、revision。兼容原公开读取和管理员写入路径，旧请求可省略 revision。GET/PUT /features 返回或保存五开关与 themeKey，保存必须提交 revision。既有 /terms/:termId/culture、/admin/terms/:termId/culture 与 /admin/brand 保留。
- 管理员按班改配置仅触发原 scheduler.reload()，无第二套定时器。切班待发业务消息标失效，保留在途回执。渠道隔离见第 5 节。

## 5. M2 后端接口契约（已通过 Gate A2）

沿用 v27-plan.md 的字段、版本与权限约束，新增以下班级语义。无 termId 的当前操作默认当前班，历史读取必须明确目标班。记录 ID 反查所属班，与路径、请求、板块、目标用户逐个核对。无权访问拒绝，不能静默切到别班。

|路径组|输入和返回约定|
|---|---|
|GET /today、/workbench/:moduleCode 及 /panorama|当前行动仅当前班。工作台接受 termId、userId?、weekStart?，返回班内学生、有效权限与原成绩。本人历史只读时关闭全部编辑。|
|PUT /term-goals、/months/:yearMonth/goals、/week/:weekStart/goals 或 /tasks，POST 周 /submit，PATCH 行动 /toggle|均在工作台板块下，保留原层级版本、清除确认、达成标准、修订原因。通过 taskId 反查周单，过期班级拒绝写入。|
|/locks/:moduleCode、/unlock、快照 /revisions 及预览|仅执行班本板块总监。termId 与锁作用域、周或 snapshotId 一致。返回原锁投射、原件与有效修订。|
|/growth-vision、工作台 /outcomes、/sharing、/reviews、/reflection、/followups|愿景仅本人，成果按本人或授权巡检，反馈仅原作者；正文和授权分别校验版本。|
|/partner-pairs、/support-requests、/terms/:termId/team 和 /moments|每次加载重新校验班级、角色、有效参与、配对和当前授权。候选与公开列表均不得跨班。|
|GET /reports/:moduleCode 的 /panorama、/snapshots、/export.csv、/outcomes、/outcomes/export、/support-queue|termId、focusWeek?、userId?。实时读取有效在班名单。正式历史按每周原封存人口和实际参与还原，含后来退班、停用或跨班转角色者。原件与修订分别标记，返回统计截至日、范围和版本，CSV 同口径，私密内容不导出。|

通知生成、领取、重试与人工核对都核对 termId、moduleCode、channel、webhookVersion、事件和收件人。切走旧班待发转 SKIPPED，SENDING 按实际回执落库，UNKNOWN 保留核对，已失效不可重发。新班从自身群地址读取，物理机器人仍跨班共享滚动 60 秒 20 次限额。旧班已开展周按原日历与原参与区间补封，不发群消息。

### 5.1 班级归属和本人档案

- 学期 ID 以路径、查询参数和正文交叉核对，显式参数互相冲突返回 400。任务、快照、反馈、配对、支持、班级动态和通知记录按主键反查，记录与声明班级不符返回 404。未传班级仍按记录归属解析角色。写业务数据必须是当前未归档班，班级配置和准备班管理另行鉴权。
- /today 始终查执行班，无执行班或未加入该班的学员返回 term、culture、journey、growthVision 为空，modules 和 commitments 为空数组。在班纯督导沿用 403。
- 毕业或获准查历史的退班学员带 termId 访问 /growth-vision、/terms/:termId/culture、/modules/:moduleCode/prompts 和 /workbench/:moduleCode 下的本人计划、全景、reviews、outcomes 与 outcomes/history。不得查询他人、使用督导报表或写入。无历史授权的退班者禁止访问。默认越权返回 403，沿用已归档毕业成员在打卡、复盘写入、成果写入、发布动态、伙伴共享及支持详情上的 409 TERM_READ_ONLY 拒绝契约。
- 授权巡检者用 /workbench/:moduleCode/reviews?termId=&userId= 调阅已封存人员的历史反馈。原单周 review 实时入口继续排除停用账号。调阅资格不会转化为代交、补交、修订、共享、反馈写入权限。

### 5.2 正式人口和实时人口

- /reports/:moduleCode 下 panorama、summary、export.csv、snapshots（含 format=csv）、outcomes、outcomes/export 默认 scope=history。取本班有效学员、归档毕业学员及本板块实际产生过快照的人员并集。scope=active 仅取账号启用且 ACTIVE 的本班学员。快照清单以指定封存周 effective_snapshots 为准，姓名岗位优先取封存值。退班、停用和换岗者不会新增后续参与周，已退出者的历史累计与分母沿用最后有效快照；正常提前归档仍保留原冻结日历。
- 归档关闭参与区间前，自动毕业事件记录当时实际参训的板块 activeModules。既有归档无该字段时按毕业来源与参与区间结束时间核对。提前结束参训者的后续周仍显示未参与，单周明细与 summary 中的 termWeekCount、monthWeekCount 及对应累计值取截至所选周的最后有效快照。月累计不跨月延续，无该月快照时月分母为 0、进度为 null。
- 成果报表、成果 CSV 与伙伴共享只纳入正式提交的未封存周承诺，已封周取有效快照。L1、L2 不依赖周提交。转岗为教练或纯总监后，可凭本班本板块封存记录读取本人成果流水，不恢复学员写入或共享资格。
- 统计返回 scope、asOfDate（北京时间）、notice。全景和汇总的 user 及快照行带 memberStatus、accountStatus，封存周 revisionNo=0 为原件，正数为有效修订版。成果明细按层级分列，周目标可追溯封存修订版。导出附同口径说明，仍需原导出权限。复盘、愿景、证据和支持私信不进入 CSV。
- 工作台切换栏、roster、support-queue、实时催报只按在班名单。拥有封存成绩的历史人员可由授权督导按 ID 调阅。没有封存证据且已失格的人员不因曾有参与区间自动进入正式名单。

### 5.3 按班机器人

- 管理员 POST /admin/terms/:termId/modules/:moduleCode/test-webhook，或 POST /admin/modules/:moduleCode/test-webhook 并在正文给 termId。channel 为 STUDENT_GROUP 或 DIRECTOR_GROUP，可传临时 webhookUrl，省略使用指定班配置。返回 id、termId、batch、status。临时地址只在内存使用，不落日志，失效后需重新测试。
- GET /admin/notifications 支持 termId、moduleCode、status、channel 组合过滤，增加 termName 与 invalidationReason。切班时旧班待发的业务通知和 TEST 均跳过，保留在途真实回执。其他班排队的测试和新发起的测试不受影响。换群仅使变更渠道的旧投递失效，未变渠道保留原 webhookVersion 并记录核准延续的 validatedVersion。队列领取、失败重试及人工补发再次比对版本、机器人地址摘要与业务事件，无法验证版本的旧投递禁止重放。SENDING 保留真实回执，失效 UNKNOWN 可登记核对结论但不会重发。跨班共用物理机器人仍共用同一个 60 秒 20 次配额。
- tests/v271-m2.test.ts 使用隔离 SQLite、注入时钟和模拟发送器验证双班反向角色、本人档案、历史人口、测试群和限流、在途换群、版本不符及重启静默补封。未连接真实企微或生产库。

## 6. M3 后端接口契约（已通过 Gate A3）

|开关|关闭后禁止|保留|
|---|---|---|
|partnersEnabled|邀请、接受、新共享、读取伙伴共享|拒绝、撤回、解除、取消授权|
|supportEnabled|新请求、候选入口|仍合格的双方查看和回应既有在途、撤回、结束|
|momentsEnabled|新发布、编辑、公开展示|本人撤下，保留原记录|
|reflectionsEnabled|新增或修改复盘、新反馈|本人和原授权督导看既有记录、结束在途跟进|
|journeyEnabled|成长历程聚合、总结入口|原业务记录和班级自然日旅程条|

开关不能恢复失效的配对、账号或身份，不能改变考核。功能关闭拒绝新增，历史不删。团队沿用 MOMENT、CONTRIBUTION，不增加第三类。

五项开关按请求所属班级读取。功能关闭时被拦截的操作返回 `403 FEATURE_DISABLED`，候选列表返回空数组。伙伴关闭时，已授权的愿景、目标和成果仍可改正文，禁止从未共享变为共享。本人可以撤权，伙伴共享读取入口包括 `GET /partner-pairs/shared` 和 `GET /partner-pairs/:id/shared`。复盘关闭时只有原作者可把 FOLLOWING 结为 RESOLVED，不能借结项改写内容。团队页返回 features，今日页有当前班级时返回 recentMoments，至多三条，关闭公开分享后为空。

### 6.1 成长历程与总结

- `GET /terms/:termId/growth-timeline?userId=&moduleCode=&yearMonth=&weekStart=&type=&cursor=&limit=` 返回 `{termId,userId,items,nextCursor}`。默认本人，limit 默认 30，上限 100。按 recordedAt、sortKey 倒序，下一页原样回传游标并保持筛选条件，末页 nextCursor 为 null。年月用 YYYY-MM，周次用周一 YYYY-MM-DD。每项含 type、sourceId、moduleCode、periodKey、yearMonth、weekStart、occurredDate、recordedAt、revision、sealPhase 和 summary。
- type 支持 VISION、COMMITMENT、OUTCOME、REFLECTION、FOLLOWUP、SUPPORT、MOMENT。周承诺只展示正式提交或有效封存版本。成果按有效目标保留逐次观察、目标标题、实际发生日期与记录时间，区分 SEAL_TIME 和 POST_SEAL。排除删除成果、未交周草稿及已撤下动态。
- `GET /terms/:termId/growth-summary?userId=&moduleCode=&milestoneId=` 默认全期。指定本班里程碑时，按起止日期含两端选取周一所属的周、复盘与反馈，成果按实际录入日筛选。actionSummary 提供各板块账本与周进度、参与板块周数、行动总数、完成数和按时周数，termProgress 沿用原学期成绩。outcomeSummary 分 L1、L2、L3 列出最新状态分布及封存时和封存后数量，UNRECORDED 表示未记录。reflectionSummary 返回复盘周数、反馈条数及最近五篇，contributionSummary 列出公开分享。
- 在班、毕业或获本人历史授权的退班成员可读本人资料。代查仅限管理员、本班教练或本班已启用板块总监，总监查询自动限定所辖板块，指定越权板块返回 403。代查 vision 为 null。支持私信只在本人是当事方且仍有权读取时返回。按板块批量加载账本、有效快照及成果版本，不按周或目标逐条查库，不另存总结或重算成绩。

### 6.2 周承诺与督导队列

- L3 独立及整周保存、提交、历史修订支持布尔 noActionNeeded，新增默认 false，旧目标省略保留。受 L3 锁及总监修订规则约束，随快照冻结及复制，L1/L2 不接受此字段。
- 工作台 GET 和全景每周 weekGoals、今日 modules[].weekCommitments 返回 effectiveTaskCount、doneTaskCount、needsActionPlan、canArrangeAction、actionLinkState、actionLinkLabel 及成果摘要。仅统计同周单、按外键关联且在个人有效日期内的行动。LINKED 显示有效行动完成数，NEEDS_ACTION_PLAN 提示尚未安排有效行动，NO_ACTION_NEEDED 显示暂无关联行动，INACTIVE 显示未参与。提示不影响提交与成绩。canArrangeAction 取当前人 L4 编辑权及可编辑日期，拆分写入回执不附此人相关字段。
- `GET /reports/:moduleCode/support-queue?termId=&weekStart=` 保持数组结构。actionStatus 表示未交、待补交、逾期、进行中或已完成，coachFollowupStatus 单独表示反馈状态，supportRequestStatus 只统计发给当前督导的在途请求。requests 仅含请求索引和状态，正文由受邀者打开详情查看。本人待回应优先标为 NEEDS_ACTION，已同意协助标为 SUPPORT_ARRANGED，行动完成且无上述请求才显示 COMPLETED。unplannedCommitments 与 unplannedCommitmentCount 单列未安排有效行动的已交承诺，结项不改变行动事实。

### 6.3 管理员审计

`GET /admin/audit-logs?termId=&action=&operatorId=&from=&to=` 可组合筛选。起止均含边界，支持毫秒或北京时间 YYYY-MM-DD 整日。数字班级限定 termId，global 和 unknown 均筛选全局或无法判定班级的记录。按目标班级、明确的班级字段或关联实体确定 termId、termName，缺少证据时两者为空且 termScope 为 GLOBAL_OR_UNKNOWN。仅显示白名单摘要，不返回原始 JSON、口令、令牌、机器人地址或私密正文。

## 7. M4 前端与双班回归（已实现，待独立签收）

- session、路由和 App 共用一次所选班级 bootstrap 结果。切换期间卸载旧页面，按请求序号丢弃迟到响应。班级、身份或板块改变时关闭原复盘弹窗。无可用班级时保留账号操作和管理员建班入口。
- 人员账号库管理全局账号。班级管理负责模板、迁移提示、开班与结业预览。成员与角色处理本班名单、影响预览、变更流水、排序及退班历史授权。规则、提示、文化、功能、企微分别以目标班级为准。审计支持跨班或全局筛选。
- CultureBar 复用自然日旅程。Today 将打卡、欠项与免考引导置前，已完成行动折叠。本周承诺可标免拆，补排按班级、板块、周和目标定位。五项开关限制新增与公开展示，保留在途收尾。关闭公开分享后，团队接口仅向当前执行班有效学员返回本人未撤下的 myMoments 摘要，支持跨设备撤下。历史班级只读。
- 成长复盘内的 GrowthJourney 提供游标筛选、阶段检核和打印。报表及 CSV 使用同一班级与名单范围。待支持页分别呈现行动、跟进、请求与待排提醒。
- 构建后执行 npm run test:e2e:v271。隔离 SQLite、模拟时钟与禁用真实外发的传输器，覆盖 TP117 → TP118、跨班角色切换、历史退班名单、首屏勾选、补排、周五入班免考、历程与教练回应。视口为 1440×1000、375×812、390×844。操作指南见 [管理员](guide-admin-culture.md)、[教练与总监](guide-coach-director.md)、[学员](guide-student-mobile.md)。

M5 经隔离副本对账及 Gate C 批准才统一发布。
