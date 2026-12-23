# v2.4 阶段一接口与复核清单

本阶段的接口前缀为 `/api/v1`。数据库时刻以 ISO UTC 保存，接口使用毫秒时间戳，日历和星期按北京时间解释。前端应使用周一日期定位，不能将月内显示序号作为主键。

## 阶段二对接

- 从 `GET /auth/bootstrap` 读取 `currentUser.isCoach`、`enabledDirectorModules` 和模块 `isMissingDirector`。转教练先 PATCH `/admin/users/:id`，传 `isCoach:true, previewOnly:true` 核对 removedRoles，再带 roleVersion 和 confirmRoleChange 提交。保留旧角色的混合请求会被拒绝。
- `GET /roster` 和 `PUT /roster/order` 共用 rosterVersion。保存完整 userIds。工作台默认全站顺序，`order=WARNING` 仅临时改变巡检栏。报告 `execution.groups` 为焦点周六个互斥分类的用户 ID。周次使用 weekNo、monthWeekIndex、monthWeekNo 和 weekLabel。
- 模块规则沿用 `/admin/modules/:moduleCode/preview` 和 PUT。传入 RuleLockFields，精确值须带数字 termId，monthLockOverrides 按年月份键传入，null 恢复默认，省略保持不变。试算检查 retained、periodChanges、people[].blockedLevels。统一延期仅传 applyToCurrentWeek、deadlineAt 和对应版本。以前已锁的 L1/L2 不会因调整未来默认值重开。
- 工作台 `weeks[].locks.L1…L4` 的 locked 表示目标学员的结构状态，canEdit 和 canCorrect 按当前操作者授予。正式提交、打卡、授权及修订另读 permissions。提交和上级目标保存需带 termGoalsVersion 与 monthGoalsVersion，调整周单带 revision。草稿默认只保存 L3/L4，显式 saveUpper 也可在同一事务保存上级目标。总监修订指定 targetUserId 和 reason，代交需在 submit 请求显式传 confirmSubmit。任务清除确认按下方协议处理。
- `POST /locks/:moduleCode/preview` 与 `POST /locks/:moduleCode` 使用 LockRequest。范围为 USER 时带 targetUserId，ALL 时省略人员字段且必须有 previewVersion。L2 指定 yearMonth，L3 或 L4 指定 weekStart，允许两者同时选。开放时 durationHours 为 12、24 或 null（持续）。`GET /locks/:moduleCode?termId=…&targetUserId=…` 返回授权记录。学员只能查本人。
- `POST /locks/:moduleCode/unlock/preview` 返回个人截止、封周截断后的到期时间及手动锁冲突。确认后 POST 同一路径去掉 /preview，附 reason、userIds 和 12 或 24 小时。冲突需另行明确 openLockedLevels。补交配套临时开放在该周提交时结束。只有启用板块的对应总监可操作，旧管理员入口同样校验总监资格。
- 历史路径为 `/reports/:moduleCode/snapshots/:snapshotId/revisions`。GET 查 original、current、revisionNo 和 versions。POST 到其 /preview 传 prevRevisionNo、reason 及变更层级，未传层级沿用历史值。展示 resets 和 impacts。POST 原路径带相同请求、previewVersion 和完整 confirmedTaskIds（无清除项传空数组）。原始快照和主单不变，业务读 effective_snapshots。修订回退应追加纠正版本。

## Gate A 接口补充

- 阶段二前端和浏览器脚本需同步处理学员与总监的二次确认，包括宽限期内已过日截止的任务。收到 `409 TASK_CHANGE_CONFIRMATION_REQUIRED` 后，展示 data 中的 details、taskIds 和 requiredDates。核对 revision 后，用同一份修改内容、对应 revision、完整的 confirmedTaskIds 和 confirmationVersion 重试。修改内容、勾选状态或版本变化后必须重新核对最新确认信息，不能自动重试。保存和二次确认均先校验整单基准 revision。遇到 VERSION_CONFLICT 时清除旧确认、保留输入并刷新核对，禁止将新版本号套到旧整单重发。
- 远期预交周在开放前切走后，按恢复时仍适用的应做日计分。保留原始提交时间与任务记录，已无应做日的预交单以空日期集表示免考，接口返回 isExempt，锁控原因为 EXEMPT。已实际开展的周保留原考核义务。
- 已生效的学期、月目标锁不因切换学期或修改默认规则而推迟。学期和月目标临时权限分别按该学期、该月首个参与周判断，切换查看周次不改变权限。
- v3 升级时，已延期周从最早可靠延期审计恢复正常截止。缺少依据时 normalDeadlineAt 为 null，界面应显示原截止未知，extendedDeadlineAt 仍为有效延期截止。未交者沿用延期窗口，已交者按个人结构锁执行。已为 v4 的数据库不会自动重跑 004。
- 修订详情的 original 与 current 分别按原快照和有效版本返回 submission.submissionFinalStatus。读取旧数据时补齐状态，不回写原始快照。

## 自动化复核

| 用例 | 检查点 |
| --- | --- |
| V24-01、02，A13、14 | 全站排序、预警顺序、版本冲突、恢复追加、已入队名单 |
| V24-03、04，A01～03 | 草稿和正式提交、未来打卡、空周单、远期归档、回切受影响项、周规则保护 |
| V24-05、06、12，A05、15 | 四级边界前后 1 毫秒、月内周序、跨年和周日 24 点、打卡独立 |
| V24-07，A06、07 | 手动锁、全员试算、个人例外、许可恢复、锁后原样提交 |
| V24-08，A08、09 | 关联变更、打卡清除确认、并发版本、代为提交 |
| V24-09，A10、11 | 原件保护、两次修订、未交补录、跨月累计、事务故障、重复提交及归档 |
| V24-10、11，A12、13 | 角色转换、旧会话、停用和关闭板块、教练巡检与导出、纯管理员边界 |
| V24-13，A04、05、18 | 新入学、转学员、模块首次启用、四人延期、提醒出队再校验和在途回执 |
| V24-14，A16 | v0～v3、重复启动、回滚、带数据 v3 热备升级、v4 隔离恢复 |

旧回归变更如下。

1. B03 改为允许远期提交，仍检查空库、封周和假期。
2. B07、B09、B13、旧 A08/A13、T4、两组 R5 改用对应总监授权并提供理由。R5 旧 2 小时改为 12 小时，11 点授权到 23 点，仍校验重启与切换不续期。
3. 旧 A10 的首月实时月目标在默认 L2 时间后只读，版本仍须存在。B15 和 R4 在改动已锁上级目标前显式取得个人开放。截止后首次预览断言先验证延期仍有 L1/L2 阻断，再验证开放后可交。
4. R4 的截止与日报摘要、全学期 CSV 从学期序号改为周一所属年月和月内周序。事件键不变。
5. v2 回归在测试库中剥离 v4 新增结构后复原 v2，最终版本改为 4。恢复对账增加周期规则、手动覆盖和历史修订。原始快照防改删触发器始终保留。

阶段一仅验收后端。阶段二的 V24-02 键盘交互、V24-15、A17、授权与周次定位由 `npm run test:e2e` 覆盖，见 [浏览器场景](../scripts/v24-e2e.mjs) 和 [原有全流程](../scripts/e2e.mjs)。

## 升级和配对回退

1. 发布前停写，保存 v3 程序版本、配置和在线热备。在隔离目录禁用真实企微和调度，核对完整性、外键、用户、参与区间、主单、任务、快照和通知回执。旧当前期可编辑范围通过 isTransition 保留至对应范围末次封周，管理员先核对试算再确认新期限。
2. 仅在副本试升级。验证 user_version=4、逐表对账、原快照只读、重复启动、热备恢复及在途回执核对。正式切换前保留 v3 配对副本。
3. 回退时先停写和外发，另存最新 v4 在线热备、审计、修订、通知及升级后新增写入并验证可恢复性。用独立目录恢复配对的 v3 程序与 v3 库，不能将旧程序直接指向 v4 库。逐笔核对新增写入和投递状态，涉及新结构的数据留存 v4 副本，制定补录与去重清单后再恢复写入和调度。
