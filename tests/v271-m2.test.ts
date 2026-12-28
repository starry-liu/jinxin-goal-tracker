import { expect, test } from 'vitest'
import { fixture, ready, base, reports, mod, hook, start, plus } from './fixture'
import type { Row } from '../src/server/core'
type F = Awaited<ReturnType<typeof fixture>>
const terms = '/admin/terms',
  members = terms + '/1/members',
  prep = terms + '/2/modules/career',
  logs = '/admin/notifications'
const pair = '/partner-pairs',
  support = '/support-requests',
  moments = '/terms/1/moments',
  week = base + '/week/' + start
const channel = 'STUDENT_GROUP'
async function prepare(f: F) {
  await f.post(terms, { name: 'TP118', startDate: start, endDate: plus(27), isConfirmed: true })
}
async function change(f: F, userId: number, update: Row) {
  const body = { userId, ...update }
  const { previewVersion } = await f.post(members + '/preview', body)
  await f.put(members, { ...body, previewVersion })
}
test('双班角色反转：所有记录按主键反查，路径、query 与正文冲突拒绝，切走后禁止业务写入', async () => {
  const { f, id, token } = await ready()
  const coach = await f.student('Coach', { isCoach: true }),
    peer = await f.student('Other')
  await prepare(f)
  await f.post(terms + '/2/members', {
    members: [
      { userId: id, isCoach: true },
      { userId: coach.id, isStudent: true, directorModules: ['career'] },
    ],
  })
  f.set(start, '08:00')
  const plan = await f.submit(token)
  const p = await f.post(pair, { inviteeId: peer.id }, token)
  const request = await f.post(support, { supporterId: coach.id, needText: '第一班' }, token)
  const moment = await f.post(moments, { kind: 'MOMENT', outcomeSummary: '第一班' }, token)
  const feedback = (await f.post(week + '/followups', { userId: id, content: '指导' }, coach.token))
    .followups[0]
  const toggle = base + '/daily-tasks/' + plan.dailyTasks[0].id + '/toggle'
  const edits: [string, string, Row][] = [
    [toggle, token, { completed: true, revision: plan.revision }],
    [base + '/followups/' + feedback.id, coach.token, { content: '修订', revision: 1 }],
    [pair + '/' + p.id, peer.token, { action: 'ACCEPT', revision: 1 }],
    [
      support + '/' + request.id,
      coach.token,
      { action: 'RESPOND', responseKind: 'ASSIST', revision: 1 },
    ],
    [moments + '/' + moment.id, token, { withdraw: true, revision: 1 }],
  ]
  for (const [url, t, b] of edits)
    await f.patch(url, { ...b, termId: 2 }, t, url.startsWith(moments) ? 400 : 404)
  await f.patch(toggle + '?termId=2', { termId: 1 }, token, 400)
  await f.get(support + '/' + request.id + '?termId=2', coach.token, 404)
  await f.put('/growth-vision', { termId: 2, content: '未开班', revision: 0 }, coach.token, 409)
  f.set(plus(5))
  const sid = (await f.get(reports + '/snapshots')).rows[0].snapshotId
  await f.put(terms, { id: 2, isCurrent: true })
  for (const [url, t, b] of edits) expect(await f.patch(url, b, t, 409)).toBe('TERM_READ_ONLY')
  const path = reports + '/snapshots/' + sid + '/revisions'
  await f.post(path, { termId: 2 }, coach.token, 404)
  await f.post(path, {}, coach.token, 403)
  await f.post('/locks/career/unlock', { termId: 1 }, coach.token, 403)
  await f.get(base + '/panorama?termId=1&userId=' + peer.id, token, 403)
  expect(await f.get('/today', peer.token)).toMatchObject({
    term: null,
    modules: [],
    growthVision: null,
  })
  expect((await f.get('/today', coach.token)).term.id).toBe(2)
  expect(await f.get(pair + '/candidates', coach.token)).toEqual([])
  expect((await f.get(support + '/candidates', coach.token)).map((x: Row) => x.id)).toEqual([id])
  expect((await f.get('/terms/2/team', coach.token)).moments).toEqual([])
  expect(
    f.db.one('select viewed_at from support_requests where id=?', request.id)?.viewedAt,
  ).toBeNull()
})
test.each(['GRADUATED', 'EXITED'])(
  '%s 仅本人历史只读，督导按班调阅，权限不能转移',
  async (state) => {
    const { f, id, token } = await ready()
    const peer = await f.student('Peer'),
      coach = await f.student('Coach', { isCoach: true })
    f.set(start, '08:00')
    const sub = await f.submit(token)
    await f.toggle(token, sub)
    await f.put('/growth-vision', { content: '本人成长', revision: 0 }, token)
    await f.put(week + '/reflection', { summary: '私人复盘' }, token)
    await f.post(week + '/followups', { userId: id, content: '教练反馈' }, coach.token)
    const goalId = sub.termGoals[0].id
    await f.put(
      base + '/outcomes',
      { goalLevel: 'L1', goalId, revision: 0, outcomeStatus: 'PARTIAL' },
      token,
    )
    f.set(plus(5))
    await f.get(members) // 先补封，再预览成员变更
    const history = base + '/outcomes/history?termId=1&goalLevel=L1&goalId=' + goalId
    const paths = [
      base + '/panorama?termId=1',
      base + '/reviews?termId=1',
      history,
      '/growth-vision?termId=1',
      '/terms/1/culture?termId=1',
      '/modules/career/prompts?termId=1',
      base + '?termId=1',
    ]
    await change(f, id, { memberStatus: state })
    if (state === 'EXITED') {
      for (const url of paths) await f.get(url, token, 403)
      await change(f, id, { allowExitedHistory: true })
    }
    const [board, list, record, vision] = await Promise.all(paths.map((url) => f.get(url, token)))
    expect(vision.content).toBe('本人成长')
    expect(list[0]).toMatchObject({
      reflection: { summary: '私人复盘' },
      followups: [{ content: '教练反馈', canEdit: false }],
    })
    expect(record.versions).toHaveLength(1)
    expect(board.weeks[0].dailyTasks[0]).toMatchObject({ canCheck: false, isCompleted: true })
    expect(JSON.stringify(board)).not.toMatch(
      /"can(Edit\w*|Submit\w*|Check\w*|Revise|Unlock|Correct)":true/,
    )
    for (const url of paths) await f.get(url + '&userId=' + peer.id, token, 403)
    for (const path of [
      reports + '/panorama',
      reports + '/export.csv',
      pair + '/shared',
      '/terms/1/team',
    ])
      await f.get(path + '?termId=1', token, 403)
    await f.put('/growth-vision', { termId: 1, content: '禁止', revision: 1 }, token, 403)
    await f.patch(base + '/sharing', { termId: 1 }, token, 403)
    expect((await f.get(history + '&userId=' + id, coach.token)).versions).toHaveLength(1)
    expect((await f.get(paths[1] + '&userId=' + id, coach.token))[0].reflection.summary).toBe(
      '私人复盘',
    )
    expect((await f.get('/today', token)).term).toBeNull()
  },
)
test('两周原封存人口、按时率与分母不因退班、换岗、毕业停用或新班身份漂移', async () => {
  const { f, token, id } = await ready()
  const other = await f.student('Former'),
    grad = await f.student('Graduate'),
    early = await f.student('Early')
  f.advance(1000)
  await change(f, early.id, { memberStatus: 'EXITED' })
  for (const day of [0, 7]) {
    f.set(plus(day), '08:00')
    for (const student of [token, other.token, grad.token]) {
      const plan = await f.submit(student, plus(day))
      await f.toggle(student, plan)
    }
  }
  f.set(plus(14), '08:00')
  const query = '?termId=1&weekStart=' + start
  const snapshot = reports + '/snapshots' + query,
    panorama = reports + '/panorama' + query
  const before = await f.get(panorama)
  const frozen = f.db.all('select * from weekly_snapshots order by id')
  expect(frozen).toHaveLength(6)
  await change(f, id, { memberStatus: 'EXITED' })
  await change(f, other.id, { isStudent: false, directorModules: ['career'] })
  expect((await f.get(panorama + '&scope=active')).rows.map((x: Row) => x.user.id)).toEqual([
    grad.id,
  ])
  expect((await f.get(snapshot + '&scope=active')).count).toBe(1)
  expect((await f.get(reports + '/support-queue')).map((x: Row) => x.user.id)).toEqual([grad.id])
  expect((await f.get(base + '/panorama?userId=' + id)).switcher.map((x: Row) => x.id)).toEqual([
    grad.id,
  ])
  await f.get(reports + '/students/' + early.id + '/detail', undefined, 404)
  const verify = async () => {
    const result = await f.get(panorama)
    expect(result.scope).toBe('history')
    expect(result.rows).toHaveLength(3)
    expect(result.charts.weekly.slice(0, 2)).toEqual(before.charts.weekly.slice(0, 2))
    expect(result.kpi).toMatchObject({
      avgWeekProgress: 20,
      onTimeRate: 100,
      participatingCount: 3,
    })
    const alice = result.rows.find((x: Row) => x.user.id === id)
    expect(alice.termWeekCount).toBe(12)
    expect(alice.weeks[2].participating).toBe(false)
    expect((await f.get(reports + '/summary' + query)).rows).toHaveLength(3)
    expect((await f.get(snapshot)).rows.map((x: Row) => x.revisionNo)).toEqual([0, 0, 0])
    expect((await f.get(reports + '/outcomes?termId=1')).groups[0].totalGoals).toBe(3)
    for (const url of [
      snapshot + '&format=csv',
      reports + '/export.csv?termId=1',
      reports + '/outcomes/export?termId=1',
    ]) {
      const csv = await f.get(url)
      for (const n of ['Alice', 'Former', 'Graduate']) expect(csv).toContain(n)
      expect(csv).not.toContain('Early')
    }
    for (const userId of [id, other.id, grad.id]) {
      expect((await f.get(reports + '/students/' + userId + '/detail' + query)).weekProgress).toBe(
        20,
      )
      expect(
        (await f.get(base + '/panorama' + query + '&userId=' + userId)).weeks[0].weekProgress,
      ).toBe(20)
    }
    expect(
      f.db.all('select * from weekly_snapshots where week_start_date<? order by id', plus(14)),
    ).toEqual(frozen)
  }
  await verify()
  f.set(plus(84))
  await f.put(terms, { id: 1, isArchived: true })
  await f.patch('/admin/accounts/' + grad.id, { status: 'DISABLED' })
  await prepare(f)
  await f.post(terms + '/2/members', { userId: id, isCoach: true })
  await f.put(terms, { id: 2, isCurrent: true })
  await verify()
})

test('预备班测试地址、兼容路由、日志筛选及跨班物理机器人滚动配额', async () => {
  const sent: string[] = []
  const f = await fixture(async (url) => {
    sent.push(url)
    return 'SUCCESS'
  })
  await f.init()
  await f.term()
  await prepare(f)
  await f.config({ studentWebhookUrl: hook })
  await f.config({ studentWebhookUrl: hook + 'b' }, prep)
  await f.post(prep + '/test-webhook', { channel })
  await f.post(mod + '/test-webhook', { termId: 2, channel, webhookUrl: hook + 'c' })
  await f.scheduler.queue.drain()
  expect(sent).toEqual([hook + 'b', hook + 'c'])
  await f.config({ studentWebhookUrl: hook }, prep)
  for (let i = 0; i < 21; i++) await f.post((i % 2 ? mod : prep) + '/test-webhook', { channel })
  await f.scheduler.queue.drain()
  expect(sent.filter((x) => x === hook)).toHaveLength(20)
  const pending = await f.get(
    logs + '?termId=2&moduleCode=career&status=PENDING&channel=' + channel,
  )
  expect(pending).toHaveLength(1)
  expect(pending[0]).toMatchObject({ termId: 2, termName: 'TP118', channel })
  expect(await f.get(logs + '?termId=1&status=PENDING')).toEqual([])
  await f.post(logs + '/' + pending[0].id + '/retry', { termId: 1 }, undefined, 404)
  await f.restart()
  f.advance(59999)
  await f.scheduler.queue.drain()
  expect(sent).toHaveLength(22)
  f.advance(1)
  await f.scheduler.queue.drain()
  expect(sent).toHaveLength(23)
})
test('机器人轮换只取消对应渠道，保留在途 UNKNOWN 与核对结论，旧版本不能重放', async () => {
  const sent: Row[] = []
  let release!: (value: 'UNKNOWN') => void
  const delayed = new Promise<'UNKNOWN'>((resolve) => (release = resolve))
  const f = await fixture(async (url, payload) => {
    sent.push({ url, payload })
    return sent.length === 1 ? delayed : 'SUCCESS'
  })
  await f.init()
  await f.student('A', { mobile: '13800000001' })
  await f.student('Dir', { isStudent: false, directorModules: ['career'], mobile: '13800000002' })
  await f.config({ studentWebhookUrl: hook, directorWebhookUrl: hook + 'd' })
  await f.term()
  f.set(start, '09:00')
  const rows = await f.get(logs)
  const body = rows.find((r: Row) => r.channel === channel && r.messageKind === 'MARKDOWN')
  const draining = f.scheduler.queue.drain()
  await f.config({ studentWebhookUrl: hook + 'new' })
  const changed = await f.get(logs + '?termId=1&channel=' + channel)
  expect(changed.find((x: Row) => x.id === body.id)).toMatchObject({
    status: 'SENDING',
    invalidatedAt: f.now,
  })
  expect(changed.find((x: Row) => x.id !== body.id)).toMatchObject({
    status: 'SKIPPED',
    errorMsg: '机器人地址已变更',
  })
  release('UNKNOWN')
  await draining
  expect((await f.get(logs + '?status=UNKNOWN'))[0]).toMatchObject({
    invalidationReason: '机器人地址已变更',
    status: 'UNKNOWN',
  })
  expect(sent.map((r) => r.url)).toEqual([hook, hook + 'd', hook + 'd'])
  expect(sent[2].payload.text.mentioned_mobile_list).toEqual(['13800000002'])
  await f.config({ studentWebhookUrl: hook })
  const path = logs + '/' + body.id + '/retry'
  expect(await f.post(path, { conclusion: 'NOT_DELIVERED' })).toMatchObject({
    status: 'UNKNOWN',
    requeued: false,
  })
  await f.post(path, { conclusion: 'NOT_DELIVERED' }, undefined, 409)
  await f.scheduler.queue.drain()
  expect(sent).toHaveLength(3)
})
test('切班后旧消息失效，重启按原班名单和截止静默补封，不向新班发送', async () => {
  const sent: string[] = []
  const f = await fixture(async (url) => {
    sent.push(url)
    return 'SUCCESS'
  })
  await f.init()
  expect((await f.get('/today')).term).toBeNull()
  const a = await f.student('First'),
    b = await f.student('Second')
  await f.config({ studentWebhookUrl: hook, weekLockTime: '22:15' })
  await f.term()
  await prepare(f)
  await f.post(terms + '/2/members', { userId: a.id, isCoach: true })
  f.set(start, '08:00')
  await f.submit(a.token)
  f.set(start, '09:00')
  const log = (await f.get(logs))[0]
  await f.put(terms, { id: 2, isCurrent: true })
  expect((await f.get(logs + '?termId=1'))[0]).toMatchObject({
    status: 'SKIPPED',
    invalidatedAt: f.now,
  })
  await f.post(logs + '/' + log.id + '/retry', {}, undefined, 409)
  f.set(plus(4), '22:14')
  await f.restart()
  expect(f.db.all('select * from weekly_snapshots')).toHaveLength(0)
  f.advance(60000)
  await f.restart()
  await f.scheduler.queue.drain()
  expect(
    f.db.all(
      'select term_id,user_id,submission_final_status from weekly_snapshots order by user_id',
    ),
  ).toEqual([
    { termId: 1, userId: a.id, submissionFinalStatus: 'ON_TIME' },
    { termId: 1, userId: b.id, submissionFinalStatus: 'MISSING' },
  ])
  expect(sent).toEqual([])
  expect(await f.get(logs + '?termId=2')).toEqual([])
})

test('地址相同但版本陈旧时，领取与人工重试均不得放行', async () => {
  const sent: string[] = []
  const f = await fixture(async (url) => {
    sent.push(url)
    return 'FAILED'
  })
  await f.init()
  await f.config({ studentWebhookUrl: hook })
  await f.term()
  const url = mod + '/test-webhook'
  const failed = await f.post(url, { channel })
  await f.scheduler.queue.drain()
  const pending = await f.post(url, { channel })
  f.db.run(
    "update term_module_configs set webhook_version=webhook_version+1 where term_id=1 and module_code='career'",
  )
  await f.post(logs + '/' + failed.id + '/retry', {}, undefined, 409)
  await f.scheduler.queue.drain()
  expect(f.db.one('select status from notification_logs where id=?', pending.id)?.status).toBe(
    'SKIPPED',
  )
  expect(sent).toEqual([hook])
})

test.each([5, 84])('A2 B1/A4/A3/C1 第 %i 天归档，五类提前结束者保留个人冻结累计', async (day) => {
  const { f, id, token } = await ready()
  const grad = await f.student('Grad'),
    exit = await f.student('Exit'),
    coach = await f.student('Coach'),
    director = await f.student('Director')
  const former = [{ id, token }, grad, exit, coach, director]
  f.set(start, '08:00')
  for (const student of former) await f.toggle(student.token, await f.submit(student.token))
  f.set(plus(5))
  await f.get(members)
  const original = f.db.all('select * from weekly_snapshots order by id')
  expect(original).toHaveLength(5)
  await f.patch('/admin/accounts/' + id, { status: 'DISABLED' })
  await change(f, grad.id, { memberStatus: 'GRADUATED' })
  await change(f, exit.id, { memberStatus: 'EXITED', allowExitedHistory: true })
  await change(f, coach.id, { isCoach: true })
  await change(f, director.id, { isStudent: false, directorModules: ['career'] })
  const query = '?termId=1&weekStart=' + plus(7)
  const verify = async () => {
    const rows = (await f.get(reports + '/panorama' + query)).rows
    expect(rows).toHaveLength(5)
    const counts = { termWeekCount: 12, monthWeekCount: 3 }
    const progress = { termProgress: 1.7, monthProgress: 6.7 }
    const focus = { participating: false, progress, ...counts }
    for (const row of rows) {
      expect(row.termStat).toMatchObject({ totalWeeks: 12, progress: 1.7 })
      expect(row.months[0]).toMatchObject({ totalWeeks: 3, progress: 6.7 })
      expect(row.months[1]).toMatchObject({ totalWeeks: 0, progress: null })
      expect(row.weeks.slice(1).every((w: Row) => !w.participating)).toBe(true)
      expect(row.focusWeek).toMatchObject(focus)
      expect(row.weeks[3]).toMatchObject({
        termWeekCount: 12,
        monthWeekCount: 0,
        progress: { termProgress: 1.7, monthProgress: null },
      })
    }
    for (const row of (await f.get(reports + '/summary' + query)).rows)
      expect(row).toMatchObject(focus)
    const cell = { progress, participation: counts }
    expect(await f.get(reports + '/students/' + exit.id + '/detail' + query)).toMatchObject(cell)
    expect((await f.get(base + '/panorama' + query, exit.token)).weeks[1]).toMatchObject(cell)
    const csv = await f.get(reports + '/export.csv' + query)
    expect(csv.split('"1.7%","12","6.7%"')).toHaveLength(6)
    expect(csv).not.toContain('待开启(0%)')
    expect(f.db.all('select * from weekly_snapshots order by id')).toEqual(original)
  }
  await verify()
  f.set(plus(day))
  await f.put(terms, { id: 1, isArchived: true })
  await verify()
  await f.restart()
  await verify()
})

test.each([false, true])(
  'A2 A1 未来周承诺仅正式提交后进入正式统计、导出与伙伴共享，提交=%s',
  async (submit) => {
    const { f, id, token } = await ready()
    const peer = await f.student('Buddy')
    const p = await f.post(pair, { inviteeId: peer.id }, token)
    await f.patch(pair + '/' + p.id, { action: 'ACCEPT', revision: 1 }, peer.token)
    f.set(start, '08:00')
    await f.submit(token)
    const w = plus(14),
      path = base + '/week/' + w,
      goal = { content: '第三周独立目标', successCriteria: '草稿达成标准', sharedWithPartner: true }
    const draft = await f.put(path + '/goals', { termId: 1, revision: 0, weekGoals: [goal] }, token)
    expect((await f.read(token, w)).weekGoals[0]).toMatchObject(goal)
    const check = async (count: number) => {
      const result = await f.get(reports + '/outcomes?termId=1&userId=' + id)
      expect(result.groups.find((x: Row) => x.periodKey === w).totalGoals).toBe(count)
      const csv = await f.get(reports + '/outcomes/export?termId=1')
      for (const text of [goal.content, goal.successCriteria]) {
        expect(JSON.stringify(result).includes(text)).toBe(!!count)
        expect(csv.includes(text)).toBe(!!count)
      }
    }
    await check(0)
    expect(JSON.stringify(await f.get(pair + '/shared', peer.token))).not.toContain(goal.content)
    if (submit) {
      f.set(w, '08:00')
      await f.submit(token, w, {
        weekGoals: [{ ...goal, id: draft.weekGoals[0].id, clientId: 'g' }],
      })
      await check(1)
      expect(JSON.stringify(await f.get(pair + '/shared', peer.token))).toContain(goal.content)
    } else {
      f.set(plus(5))
      await f.get(members)
      await change(f, id, { memberStatus: 'EXITED' })
      await check(0)
      await f.put(terms, { id: 1, isArchived: true })
      await f.restart()
      await check(0)
    }
  },
)

test.each([{ isCoach: true }, { isStudent: false, directorModules: ['career'] }])(
  'A2 A2 转岗 %j 本人成果流水只读',
  async (role) => {
    const { f, id, token } = await ready()
    f.set(start, '08:00')
    const sub = await f.submit(token)
    const goal = { termId: 1, goalLevel: 'L1', goalId: sub.termGoals[0].id }
    const url = base + '/outcomes'
    await f.put(url, { ...goal, revision: 0, outcomeStatus: 'PARTIAL' }, token)
    f.set(plus(5))
    await f.get(members)
    await change(f, id, role)
    expect(
      (await f.get(url + '/history?termId=1&goalLevel=L1&goalId=' + goal.goalId, token)).versions,
    ).toMatchObject([{ outcomeStatus: 'PARTIAL' }])
    await f.put(url, { ...goal, revision: 1, outcomeStatus: 'ACHIEVED' }, token, 403)
    await f.patch(base + '/sharing', { ...goal, kind: 'GOAL', sharedWithPartner: true }, token, 403)
  },
)

test('A2 C2 切班取消旧班未发 TEST，保留预备班测试', async () => {
  const sent: string[] = []
  const f = await fixture(async (url) => {
    sent.push(url)
    return 'SUCCESS'
  })
  await f.init()
  await f.term()
  await prepare(f)
  await f.config({ studentWebhookUrl: hook })
  await f.config({ studentWebhookUrl: hook + 'b' }, prep)
  await f.post(mod + '/test-webhook', { channel })
  await f.post(prep + '/test-webhook', { channel })
  await f.put(terms, { id: 2, isCurrent: true })
  await f.scheduler.queue.drain()
  expect(sent).toEqual([hook + 'b'])
  expect(
    f.db.one(
      "select status,invalidated_at from notification_logs where term_id=1 and notify_type='TEST'",
    ),
  ).toMatchObject({ status: 'SKIPPED', invalidatedAt: expect.anything() })
})
