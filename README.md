# 尽心致胜 · Stage 2

工程使用 Node.js 22。切换 Node 主版本后需要重新执行 `npm ci`，确保本地 SQLite 原生模块和 Node 的 ABI 对应。无需创建 `.env`。

## 本地开发与验证

```sh
npm ci
npm test
npm run build
npm start
```

Fastify 在 8080 端口提供 API、健康检查 `/api/health` 和 Vue 单页应用。开发模式可分别启动 `npm run dev:server`、`npm run dev:web`。生产编排将 11568 映射至 8080，挂载 `./data:/app/data`。

首次构建后在同一工作目录、同一数据卷执行 `npm run setup-admin`。已启动的容器可用 `docker compose exec -u node goal-tracker npm run setup-admin`。只在本次终端显示一次随机凭据，有效期 15 分钟。未完成初始化前重新签发会撤销旧凭据和旧会话。使用 admin 登录并立即更改密码，随后在学期管理确认排期并设为当前。初始库没有演示学员。

## v2.4 班级操作

- 管理员在成员页指派总监。教练独立只读，可跨启用板块巡检和导出。已有账号转教练时先核对将移除的身份。
- 管理员或启用板块总监可调整全站学员排序。巡检栏的「预警优先」只影响当前视图，方向键按筛选后的顺序切换。
- 学员可在本期提前安排未来月和周，锁定前按层级修改。周次按周一所属月显示，链接使用周一日期。打卡须正式提交且已到执行日。
- 管理员在模块规则中分别设置学期、月、周目标锁和行动截止，试算后核对保留周与阻断层级。精确覆盖按北京时间输入，清空恢复默认。
- 总报表「锁定与特殊处理」可筛选六类人员。对应总监可手动锁定、开放修改或授权补交。开放修改不延长提交期限。纯管理员可通过规则页统一延期。
- 总监在工作台修改已锁内容时填写原因，代为提交另行确认。封周后用「历史修订」核对原件、打卡清除和累计成绩变化，再追加版本。前台恢复、联网及跨截止时会重新校准权限。冲突后先核对本地输入与最新数据。

## 手机与桌面安装

在登录页或登录后的顶栏点击「安装应用」。Android 和桌面 Chrome、Edge 在浏览器允许安装时会直接弹出原生提示。iPhone、iPad 请在 Safari 点「分享」→「添加到主屏幕」→「添加」。微信和企业微信先从右上角「···」选择「在默认浏览器中打开」。以独立应用模式打开时自动隐藏安装入口。

建议将 NAS 站点通过受信任的 HTTPS 域名提供，并部署在域名根路径。局域网 HTTP 可按浏览器菜单创建快捷方式，无法注册 Service Worker。HTTPS 或本机 localhost 首次在线加载生产版本后会缓存界面、图标和清单。断网重开时显示离线提示，联网后重新加载。学员数据、登录、打卡等 API 一律走网络，不缓存也不排队补交。

图标已包含在 `public/`。构建时 Vite 根据静态资源和工作脚本内容生成 `dist/web/sw.js`，无需在 NAS 安装浏览器。反向代理应保留静态响应头和资源缺失的 404，避免将失效的脚本路径重写到首页。

## 浏览器验收

使用 Node.js 22，先执行 `npm run build`，再执行 `npm run test:e2e`。脚本优先使用 Playwright 配套的 Chromium，也可以直接使用本机 Chrome。没有浏览器时可先运行 `npx playwright install chromium`。需要保留页面截图时使用 `npm run test:e2e -- --shots`，截图写入 `output/playwright/`。

脚本在系统临时目录创建独立数据库，运行编译后的初始化命令和 HTTP 服务，固定北京时间并隔离企微发送，结束时清理数据库。测试会主动触发已完成行动修改确认和并发版本冲突等预期 HTTP 409，并校验错误码和页面处理结果。

另在 1440×1000 和 375×812 两个视口分别运行 [v2.4 浏览器场景](scripts/v24-e2e.mjs)。接口与回归对照见 [阶段一契约](docs/v24-phase1.md)。

## Stage 2 对接

路径统一加 `/api/v1`，除登录外使用 Bearer 令牌。时间戳为 Unix 毫秒，周键为北京时间周一的 YYYY-MM-DD。完整业务约束见 [开发方案](开发方案.md) §2–6。

- 首次管理员改密只传 `newPassword`。其他账号改密同时传 `oldPassword`。新建学员传 `username, displayName, password`，可选 `title, avatarBg, mobile, isStudent, isAdmin, directorModules`。重置密码传 `newPassword`。
- 学期编辑传 `id`，通过 `isConfirmed, isCurrent, isArchived` 控制状态。传 `previewOnly: true` 只试算。模块配置字段用数据库列名的 camelCase 形式。先 POST 到 `/admin/modules/:moduleCode/preview`，再将原请求体加返回的 `previewVersion` 提交到 PUT。单独延期传 `applyToCurrentWeek: true, deadlineAt`，省略机器人地址保留原值。
- 工作台全景返回 `targetUser, term, termGoals, monthGoals, months, weeks, termStat, switcher`。单周对象有 `participation.requiredDates` 和 `editableDates`，后者用于宽限跨日填报。目标和行动的数组顺序决定显示顺序，保留已有 ID。新增周目标使用 `clientId`，任务引用 `weekGoalClientId`。结构保存只传任务 ID、内容、日期和关联，打卡走独立 PATCH。确认清除时带回错误响应里的 `data.taskIds` 作为 `confirmedTaskIds`，并携带相同修改、`revision` 和 `confirmationVersion`。
- 总报表全景返回 `kpi, rows, charts, weekRules, focusWeek`。筛选作用于表格行和全学期 CSV，顶部 KPI 与趋势图沿用原型的全体可见学员口径。具体历史周导出用 `/reports/:moduleCode/snapshots?weekStart=YYYY-MM-DD&format=csv`。
- 通知测试传 `channel` 和可选的 `webhookUrl`。未保存的测试地址只保留在进程内，重启后未投递的临时测试需重新发起。核对单个 UNKNOWN 或 REVIEW 分片时向 retry 接口传 `conclusion`，值为 `DELIVERED` 或 `NOT_DELIVERED`。前者只登记，后者允许单片补发。缺失原始数据的日报禁止补发。
- 备份下载使用 `X-Admin-Password` 请求头二次验密。备份包含敏感业务数据和密钥，下载请走可信 HTTPS。恢复演练须使用独立目录并隔离外发。自动化测试用 `createApp({dir, clock, live: false, transport})`，禁用定时投递并提供模拟传输。正式入口会启动调度和投递。

## 验收入口

- `tests/calendar.test.ts` 和 `tests/plans.test.ts` 覆盖 B01–B17。
- `tests/integration.test.ts` 覆盖 E01–E07，重启使用关闭应用并重新打开同一个临时 SQLite 库。
- `tests/boundaries.test.ts`、`tests/runtime.test.ts` 和 `tests/smoke.test.ts` 核对异常事务、定时器、热备、HTTP 路由、CSV 和周流程。测试不依赖项目数据卷，不向真实企微群发消息。
## Gate 1 返修后的接口约定

- SQLite 迁移版本为 3。学期切回时补齐已启用模块日历，仅更新未开放且无计划的未来周，保留原参与区间和补交许可。切走后，已到周一或已有计划的周继续封存，周末预填期的空周免考。归档按各周封周时的历史参与资格检查快照，按最近个人快照冻结分母。
- 封存周不能编辑上级目标。实时编辑使用工作台全景 `months[]` 中的 `canEdit`、目标数组及对应版本。成员说明见 `targetUser.joinNote`。宽松模式已提交但某日没有任务时返回 `NO_TASKS`。
- 延期仅取消待发通知。已发出的通知保留真实回执，用 `invalidatedAt` 标示失效时间，失效后仍可登记 `reviewConclusion`，不可重发。业务摘要在事件发生时保存。同批次同渠道的正文成功后才会发手机号提醒。工作台无解锁原因时省略 `unlockReason`，字段定义见 [共享 DTO](src/shared/types.ts)。
- 备份列表返回 `type`、`verified`、`verifiedAt`。文件在校验后如大小或修改时间有变化，不再显示为已验证。旧版无验证记录的备份类型为 UNKNOWN，下载仍重新校验。
- `tests/gateone.test.ts` 收录 A01–A14，`tests/gate-regression.test.ts` 补测多学期、延迟、重试、脱敏及 SQL 次数，`tests/restoregate.test.ts` 在隔离目录恢复八张表并核对业务记录。
