import { expect, test, vi } from 'vitest'
import { ready, fixture, base, mod, start, plus, plan, edit, pass, hook } from './fixture.js'
import { at } from '../src/server/services/calendar.service.js'
import { weeks } from '../src/server/services/participation.service.js'
import type { Row } from '../src/server/core.js'

const week = base + '/week/' + start,
  submit = week + '/submit',
  term = base + '/term-goals',
  month = base + '/months/2027-01/goals',
  goals = week + '/goals',
  tasks = week + '/tasks'
const lines = (...values: string[]) => values.map((content) => ({ content }))
async function setup() {
  const { f, id, token } = await ready()
  const director = await f.student('Director', { isStudent: false, directorModules: ['career'] })
  const lock = (level: string, action = 'LOCKED') =>
    f.post(
      '/locks/career',
      {
        termId: 1,
        targetUserId: id,
        targetScope: 'USER',
        weekStart: start,
        yearMonth: '2027-01',
        levels: [level],
        action,
        reason: '逐层校验',
      },
      director.token,
    )
  return { f, id, token, lock, d: director.token }
}
test('SPLIT-01 四级独立写入与版本、纯净提交缺项及提交后下限', async () => {
  const { f, token } = await ready()
  f.set(start, '08:00')
  const x = await f.read(token)
  const fresh = await f.login('Alice', pass + '!')
  const error = async (path: string, payload: Row, status = 409) => {
    const r = await f.app.inject({
      url: '/api/v1' + path,
      method: path === submit ? 'POST' : 'PUT',
      payload,
      headers: { authorization: 'Bearer ' + fresh },
    })
    expect(r.statusCode, r.body.slice(0, 80)).toBe(status)
    return r.json()
  }
  expect((await error(submit, { revision: 0 }, 400)).data).toEqual({
    missing: ['termGoals', 'monthGoals', 'weekGoals', 'dailyTasks'],
    missingDates: x.participation.editableDates,
  })
  const a = { termGoalsVersion: x.termGoalsVersion, termGoals: lines(' 大目标 ', ' ') }
  const b = { monthGoalsVersion: x.monthGoalsVersion, monthGoals: lines('月目标') }
  const t = await f.put(term, a, token),
    m = await f.put(month, b, token)
  expect(t.termGoals[0].content).toBe('大目标')
  expect(t.monthGoals).toBeUndefined()
  expect(m.termGoalsVersion).toBeUndefined()
  expect(m.yearMonth).toBe('2027-01')
  for (const [url, body, data] of [
    [term, a, t],
    [month, b, m],
  ] as const)
    expect(await error(url, body)).toMatchObject({ code: 'VERSION_CONFLICT', data })
  const g = await f.put(goals, { revision: 0, weekGoals: lines('周目标') }, token)
  const dailyTasks = x.participation.editableDates.map((taskDate: string) => ({
    taskDate,
    weekGoalId: g.weekGoals[0].id,
    content: taskDate,
  }))
  const r = await f.put(tasks, { revision: g.revision, dailyTasks }, token)
  for (const url of [goals, tasks])
    expect(
      await f.put(url, { revision: 0, [url === tasks ? 'dailyTasks' : 'weekGoals']: [] }, token, 409),
    ).toBe('VERSION_CONFLICT')
  const saved = await f.post(submit, { revision: r.revision }, token)
  expect(saved.submitted).toBe(true)
  expect(saved.dailyTasks).toHaveLength(5)
  for (const [url, body] of [
    [term, { termGoalsVersion: t.termGoalsVersion, termGoals: [] }],
    [month, { monthGoalsVersion: m.monthGoalsVersion, monthGoals: [] }],
    [goals, { revision: saved.revision, weekGoals: [] }],
    [tasks, { revision: saved.revision, dailyTasks: dailyTasks.slice(1) }],
  ] as const)
    expect(await f.put(url, body, token, 400)).toBe('PLAN_INCOMPLETE')
})
test('SPLIT-01 严格字段隔离与数量限制', async () => {
  const { f, token } = await ready()
  const x = await f.read(token)
  for (const [url, body, fields] of [
    [
      term,
      { termGoals: [], termGoalsVersion: x.termGoalsVersion },
      ['monthGoals', 'yearMonth', 'monthGoalsVersion', 'weekGoals', 'dailyTasks'],
    ],
    [
      month,
      { monthGoals: [], monthGoalsVersion: x.monthGoalsVersion },
      ['termGoals', 'termGoalsVersion', 'weekGoals', 'dailyTasks'],
    ],
    [goals, { revision: 0, weekGoals: [] }, ['dailyTasks', 'termGoals', 'monthGoals']],
    [
      tasks,
      { revision: 0, dailyTasks: [] },
      ['weekGoals', 'termGoals', 'monthGoals', 'completed', 'isCompleted', 'completedAt'],
    ],
  ] as const)
    for (const k of fields)
      expect(await f.put(url, { ...body, [k]: null }, token, 400)).toBe('INVALID_INPUT')
  for (const k of ['isCompleted', 'completed_at', 'completed', 'completedAt', 'is_completed'])
    await f.put(
      tasks,
      { revision: 0, dailyTasks: [{ taskDate: start, content: '行动', [k]: false }] },
      token,
      400,
    )
  await f.put(
    term,
    { termGoalsVersion: x.termGoalsVersion, termGoals: lines(...Array(6).fill('多')) },
    token,
    400,
  )
  await f.put(goals, { revision: 0, weekGoals: lines(...Array(11).fill('多')) }, token, 400)
  await f.put(
    base + '/months/2030-02/goals',
    { monthGoals: [], monthGoalsVersion: x.monthGoalsVersion },
    token,
    400,
  )
  expect((await f.read(token)).revision).toBe(0)
})
test('SPLIT-01 L1 锁与 L2 隔离，总监修订必须留痕，L3 锁允许 L4 编排', async () => {
  const { f, id, token, d, lock } = await setup()
  const x = await f.read(token)
  await lock('L1')
  const body = { termGoals: lines('修订总目标'), termGoalsVersion: x.termGoalsVersion }
  await f.put(term, body, token, 409)
  await f.put(term, { ...body, targetUserId: id }, d, 400)
  await f.put(term, { ...body, targetUserId: id, reason: '核对' }, d)
  await f.put(month, { monthGoals: lines('独立月目标'), monthGoalsVersion: x.monthGoalsVersion }, token)
  await lock('L3')
  const g = await f.put(
    goals,
    { revision: 0, weekGoals: lines('修订周目标'), targetUserId: id, reason: '修订' },
    d,
  )
  expect(f.db.all("select * from audit_logs where action='DIRECTOR_CORRECTION'")).toHaveLength(2)
  const draft = await f.put(
    tasks,
    { revision: g.revision, dailyTasks: [{ taskDate: start, content: '一次' }] },
    token,
  )
  const updated = await f.put(
    tasks,
    {
      revision: draft.revision,
      dailyTasks: [
        { taskDate: plus(1), content: '替换' },
        { taskDate: plus(2), content: '新增' },
      ],
    },
    token,
  )
  expect(updated.weekGoals).toEqual(g.weekGoals)
  expect(updated.dailyTasks).toHaveLength(2)
})
test('SPLIT-01 L4 锁保护关联，已完成行动解绑需二次确认', async () => {
  const { f, token, lock } = await setup()
  f.set(start, '08:00')
  const saved = await f.submit(token)
  await f.toggle(token, saved)
  await lock('L4')
  const x = await f.read(token),
    g = x.weekGoals[0]
  const y = await f.put(
    goals,
    { revision: x.revision, weekGoals: [{ id: g.id, content: '改名' }, { content: '新增' }] },
    token,
  )
  expect(y.dailyTasks[0].isCompleted).toBe(true)
  const b = { revision: y.revision, weekGoals: [{ id: y.weekGoals[1].id, content: '保留' }] }
  expect(await f.put(goals, b, token, 409)).toBe('PLAN_LOCKED')
  await lock('L4', 'DEFAULT')
  const c = await f.confirmation(goals, b, token)
  expect(c.taskIds).toEqual([x.dailyTasks[0].id])
  const z = await f.put(
    goals,
    { ...b, confirmedTaskIds: c.taskIds, confirmationVersion: c.confirmationVersion },
    token,
  )
  expect(z.dailyTasks[0]).toMatchObject({
    weekGoalId: null,
    isCompleted: false,
    content: x.dailyTasks[0].content,
  })
})
test('SPLIT-01 总监基于现有草稿纯净代提交', async () => {
  const { f, token, d, id } = await setup()
  await f.put(week, { ...plan(await f.read(token)), saveUpper: true }, token)
  f.set(start, '11:00')
  const x = await f.read(token)
  const saved = await f.post(
    submit,
    { revision: x.revision, targetUserId: id, confirmSubmit: true, reason: '确认代交' },
    d,
  )
  expect(saved.submission.status).toBe('LATE_SUBMITTED')
})
test('LOCK-01 分层退场、精确覆盖保护和已到点锁固定', async () => {
  const { f } = await ready()
  const insert = (periodKey: string, lockAt: number, isTransition = true) =>
    f.db.insert('period_lock_rules', {
      moduleCode: 'career',
      termId: 1,
      periodKey,
      lockAt,
      isTransition,
    })
  insert('', at(plus(20)))
  insert('2027-01', at(start, '09:00'))
  insert('2027-02', at(plus(30)), false)
  const a = await f.post(mod + '/preview', { termLockTime: '11:00' })
  expect(a.periodChanges.filter((x: Row) => x.clearedTransition).map((x: Row) => x.periodKey)).toEqual([
    '',
  ])
  await f.config({ termLockTime: '11:00' })
  f.set(start, '09:30')
  const b = await f.post(mod + '/preview', { monthLockTime: '13:00' })
  expect(b.periodChanges.find((x: Row) => x.periodKey === '2027-01')).toMatchObject({
    pinned: true,
    clearedTransition: true,
    after: at(start, '09:00'),
  })
  await f.config({ monthLockTime: '13:00' })
  insert('2027-03', at(plus(60)))
  await f.config({ clearTransitionLocks: true })
  expect(f.db.all('select * from period_lock_rules order by period_key')).toMatchObject([
    { periodKey: '2027-01', isTransition: false, lockAt: at(start, '09:00') },
    { periodKey: '2027-02', isTransition: false, lockAt: at(plus(30)) },
  ])
})
test('LOCK-01 同步当前与未来草稿、恢复逾期与已补交、保留行动与打卡', async () => {
  const { f, token } = await ready()
  const late = await f.student('late'),
    other = await f.student('other')
  await f.config({ studentWebhookUrl: hook })
  f.set(start, '08:00')
  const x = await f.submit(token)
  await f.toggle(token, x)
  const path = base + '/week/' + plus(7)
  await f.put(path, plan(await f.read(token, plus(7))), token)
  for (const u of [late, other])
    await f.put(week, { ...plan(await f.read(u.token)), saveUpper: true }, u.token)
  f.set(start, '11:00')
  await f.authorize({ termId: 1, moduleCode: 'career', weekStart: start, userId: late.id })
  const draft = await f.read(late.token)
  await f.post(submit, { revision: draft.revision }, late.token)
  const snapshot = () =>
    ['term_goals', 'month_goals', 'week_goals', 'daily_tasks'].map((t) => f.db.all('select * from ' + t))
  const before = snapshot()
  const cfg = { planDeadlineTime: '14:00', syncUnsealedWeeks: true }
  const p = await f.post(mod + '/preview', cfg)
  expect(p.syncedWeeks).toEqual(expect.arrayContaining([start, plus(7)]))
  await f.put(mod, { ...cfg, previewVersion: p.previewVersion })
  expect(snapshot()).toEqual(before)
  for (const u of [token, late.token])
    expect((await f.read(u)).submission).toMatchObject({
      status: 'SUBMITTED',
      deadlineAt: at(start, '14:00'),
      isLate: false,
    })
  expect((await f.read(other.token)).submission.status).toBe('DRAFT')
  expect((await f.read(token, plus(7))).submission.deadlineAt).toBe(at(plus(7), '14:00'))
  expect(f.db.one('select * from notification_logs where error_msg=?', '时间规则已更新')?.status).toBe(
    'SKIPPED',
  )
})
test('LOCK-01 已封存与越界任务保留原规则', async () => {
  const { f, token } = await ready()
  await f.submit(token)
  await f.put(base + '/week/' + plus(7), plan(await f.read(token, plus(7))), token)
  f.set(plus(6))
  await f.read(token)
  const old = weeks(f.ctx, 1, 'career')
  const b = { activeWeekdays: [1, 2], syncUnsealedWeeks: true }
  const p = await f.post(mod + '/preview', b)
  expect(p.retained).toMatchObject([{ reason: 'SEALED' }, { reason: 'HAS_PLAN' }])
  await f.config(b)
  expect(weeks(f.ctx, 1, 'career').slice(0, 2)).toEqual(old.slice(0, 2))
})
function attempt(
  f: Awaited<ReturnType<typeof fixture>>,
  username: string,
  ip = '127.0.0.1',
  forward = '',
  password = 'wrong',
) {
  return f.app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    remoteAddress: ip,
    headers: { 'x-forwarded-for': forward },
    payload: { username, password },
  })
}
test('AUTH-01 反代、同 IP 分账户、成功清零和固定倒计时', async () => {
  const f = await fixture()
  await f.init()
  for (let i = 0; i < 14; i++) expect((await attempt(f, 'admin')).statusCode).toBe(401)
  expect((await attempt(f, 'admin', undefined, '', pass)).statusCode).toBe(200)
  expect((await attempt(f, 'admin')).statusCode).toBe(401)
  const login = () => attempt(f, ' Alice ', '::ffff:192.168.0.1', ' , 203.0.113.8, 10.0.0.2')
  for (let i = 0; i < 15; i++) expect((await login()).statusCode).toBe(401)
  expect((await attempt(f, 'alice', '10.0.0.2', '203.0.113.8')).statusCode).toBe(429)
  expect((await attempt(f, 'alice', '10.0.0.2', '203.0.113.9')).statusCode).toBe(401)
  expect((await attempt(f, 'admin', '10.0.0.2', '203.0.113.8', pass)).statusCode).toBe(200)
  f.advance(115000)
  const r = await login()
  expect(r.headers['retry-after']).toBe('185')
  expect(r.json()).toMatchObject({
    code: 'RATE_LIMIT',
    message: '登录尝试过于频繁，请在 3 分 5 秒后重试',
    data: { retryAfterSeconds: 185 },
  })
  f.advance(143000)
  expect((await login()).json().message).toContain('42 秒后重试')
  f.advance(42000)
  expect((await login()).statusCode).toBe(401)
})
test('AUTH-01 公网忽略伪造头，单 IP 第 121 次失败限流', async () => {
  const f = await fixture()
  const login = (name: string, i: number) => attempt(f, name, '198.51.100.1', '192.0.2.' + i)
  for (let i = 0; i < 15; i++) expect((await login('same', i)).statusCode).toBe(401)
  expect((await login('same', 16)).statusCode).toBe(429)
  for (let i = 0; i < 105; i++) expect((await login('user' + i, i)).statusCode).toBe(401)
  expect((await login('next', 5)).statusCode).toBe(429)
  f.advance(300000)
  expect((await login('next', 5)).statusCode).toBe(401)
})

test('LOCK-01 新常规截止先保留更晚的补交/宽限，再覆盖两者并热重载', async () => {
  const { f, id, token } = await ready()
  f.set(start, '11:00')
  await f.authorize({ termId: 1, moduleCode: 'career', weekStart: start, userId: id, durationHours: 12 })
  const newcomer = await f.student('Newcomer')
  const reload = vi.spyOn(f.scheduler, 'reload')
  const body = { syncUnsealedWeeks: true, planDeadlineTime: '14:00' }
  await f.config(body)
  expect(reload).toHaveBeenCalled()
  expect((await f.read(token)).submission).toMatchObject({
    status: 'UNLOCKED',
    unlockKind: 'ADMIN',
    deadlineAt: at(start, '14:00'),
    unlockExpiresAt: at(start, '23:00'),
  })
  expect((await f.read(newcomer.token)).submission).toMatchObject({
    status: 'UNLOCKED',
    unlockKind: 'ONBOARDING',
    deadlineAt: at(plus(1), '11:00'),
  })
  await f.config({ ...body, planDeadlineDay: 2 })
  for (const t of [token, newcomer.token])
    expect((await f.read(t)).submission).toMatchObject({
      status: 'DRAFT',
      isLate: false,
      unlockKind: 'NONE',
      unlockExpiresAt: null,
      deadlineAt: at(plus(1), '14:00'),
    })
})
test('LOCK-01 提前截止对齐草稿和已提交，禁止瞬间封周', async () => {
  const { f, token } = await ready()
  const second = await f.student('Second')
  f.set(start, '09:45')
  await f.submit(token)
  await f.put(week, plan(await f.read(second.token)), second.token)
  await f.config({ syncUnsealedWeeks: true, planDeadlineTime: '09:30' })
  expect((await f.read(token)).submission).toMatchObject({ status: 'LATE_SUBMITTED', isLate: true })
  expect((await f.read(second.token)).submission.status).toBe('LATE_LOCKED')
  f.set(plus(4), '23:00')
  const cfg = { weekLockTime: '22:30', syncUnsealedWeeks: true }
  expect((await f.post(mod + '/preview', cfg)).retained[0]).toMatchObject({
    weekStart: start,
    reason: 'LOCK_PAST',
  })
  await f.config(cfg)
  expect(weeks(f.ctx, 1, 'career')[0].weekLockAt).toBe(at(plus(5)))
})
test('LOCK-01 预览到保存间发生实际写入必须重新试算', async () => {
  const { f, token } = await ready()
  const cfg = { syncUnsealedWeeks: true, dailyCutoffTime: '21:00' }
  const draft = await f.put(week, plan(await f.read(token)), token)
  const p = await f.post(mod + '/preview', cfg)
  await f.put(goals, { revision: draft.revision, weekGoals: lines('新目标') }, token)
  expect(await f.put(mod, { ...cfg, previewVersion: p.previewVersion }, f.token, 409)).toBe(
    'VERSION_CONFLICT',
  )
})
test('LOCK-01 同步遇到旧截止补偿，不能把系统超时误判为并发写入', async () => {
  const { f, token } = await ready()
  await f.put(week, plan(await f.read(token)), token)
  f.set(start, '11:00')
  await f.config({ syncUnsealedWeeks: true, planDeadlineTime: '15:00' })
  expect((await f.read(token)).submission.status).toBe('DRAFT')
})
test('AUTH-01 参数校验失败与 X-Real-IP 回退', async () => {
  const f = await fixture()
  const login = () =>
    f.app.inject({
      url: '/api/v1/auth/login',
      method: 'POST',
      remoteAddress: '::1',
      headers: { 'x-real-ip': '10.10.1.1' },
      payload: { username: ' ' },
    })
  for (let i = 0; i < 15; i++) expect((await login()).statusCode).toBe(400)
  expect((await attempt(f, '', '172.31.0.9', '10.10.1.1')).statusCode).toBe(429)
  expect((await attempt(f, '', '172.32.0.9', '10.10.1.1')).statusCode).toBe(400)
})

test('SPLIT-01 L4 修改已完成任务必须绑定确认版本，过期确认不生效', async () => {
  const { f, token } = await ready()
  f.set(start, '08:00')
  await f.toggle(token, await f.submit(token))
  const x = await f.read(token)
  const body = { revision: x.revision, dailyTasks: edit(x).dailyTasks }
  body.dailyTasks[0].content = '确认后修改'
  const c = await f.confirmation(tasks, body, token)
  expect(
    await f.put(
      tasks,
      { ...body, confirmedTaskIds: c.taskIds, confirmationVersion: 'stale' },
      token,
      409,
    ),
  ).toBe('TASK_CHANGE_CONFIRMATION_REQUIRED')
  expect((await f.read(token)).dailyTasks[0].isCompleted).toBe(true)
  const saved = await f.put(
    tasks,
    { ...body, confirmedTaskIds: c.taskIds, confirmationVersion: c.confirmationVersion },
    token,
  )
  expect(saved.dailyTasks[0]).toMatchObject({ content: '确认后修改', isCompleted: false })
})
test('SPLIT-01 学期已封存与未参与范围不允许保存', async () => {
  const { f, token } = await ready()
  f.set(plus(81), '23:00')
  const late = await f.student('NoDays')
  const b = { termGoals: lines('不可写'), termGoalsVersion: 'stale' }
  expect(await f.put(term, b, late.token, 409)).toBe('NOT_PARTICIPATING')
  f.set(plus(82))
  expect(await f.put(term, b, token, 409)).toBe('TERM_READ_ONLY')
})
test('AUTH-01 成功登录不消耗 IP 额度，停用登录计入失败', async () => {
  const f = await fixture()
  await f.init()
  const a = await f.student('Disabled')
  await f.patch('/admin/users/' + a.id, { status: 'DISABLED' })
  const ip = '198.51.100.42'
  for (let i = 0; i < 15; i++)
    expect((await attempt(f, 'Disabled', ip, '', pass + '!')).statusCode).toBe(403)
  expect((await attempt(f, 'Disabled', ip)).statusCode).toBe(429)
  expect((await attempt(f, 'admin', ip, '', pass)).statusCode).toBe(200)
  for (let i = 0; i < 105; i++) expect((await attempt(f, 'unknown' + i, ip)).statusCode).toBe(401)
  expect((await attempt(f, 'admin', ip, '', pass)).statusCode).toBe(429)
})

const warningSync = { syncUnsealedWeeks: true, dailyWarnLeadMinutes: 45 }
const snapshotFor = (f: Awaited<ReturnType<typeof fixture>>, id: number) =>
  f.db.one('select * from weekly_snapshots where week_start_date=? and user_id=?', start, id)
test.each(['A', 'B-single', 'B-full'])(
  'P0-01 %s 已交打卡在改截止或恢复账号后仍可封周和启动补偿',
  async (path) => {
    const { f, token: other } = await ready()
    const full = path === 'B-full'
    await f.config({ syncUnsealedWeeks: true, requireDailyEachDay: full })
    f.set(start, '08:00')
    await f.submit(other)
    if (path === 'A') f.set(start, '21:30')
    const { id, token } = await f.student('returning')
    if (path === 'A') f.set(start, '21:35')
    const x = await f.submit(
      token,
      start,
      full ? {} : { dailyTasks: [{ taskDate: start, content: '完成的唯一任务' }] },
    )
    await f.toggle(token, x)
    if (path !== 'A') {
      f.set(plus(1), '08:00')
      await f.patch('/admin/users/' + id, { status: 'DISABLED' })
      f.advance(1000)
      await f.patch('/admin/users/' + id, { status: 'ACTIVE' })
    }
    const cfg = path === 'A' ? { syncUnsealedWeeks: true, dailyCutoffTime: '21:00' } : warningSync
    await f.config(cfg)
    const saved = f.db.one(
      'select * from week_submissions where user_id=? and week_start_date=?',
      id,
      start,
    )!
    expect(JSON.parse(saved.requiredDatesJson)).toEqual(x.submission.requiredDates)
    f.set(plus(5), '00:01')
    if (path !== 'B-full') await f.restart()
    await f.get('/reports/career/panorama', other)
    await f.get('/today', other)
    await f.get(base + '/panorama', other)
    await f.get('/admin/users')
    expect(snapshotFor(f, id)).toMatchObject({
      weekDoneTasks: 1,
      weekTotalTasks: full ? 5 : 1,
      weekProgress: full ? 20 : 100,
      submissionFinalStatus: 'ON_TIME',
    })
    expect(f.db.all('select * from weekly_snapshots where week_start_date=?', start)).toHaveLength(2)
  },
)
test('D1 提前截止即定稿，L3 与 L4 写入均拒绝', async () => {
  const { f, token } = await ready()
  f.set(start, '09:45')
  const x = await f.submit(token)
  f.set(start, '09:50')
  await f.config({ syncUnsealedWeeks: true, planDeadlineTime: '09:30' })
  const y = await f.read(token)
  expect(y.submission).toMatchObject({
    status: 'LATE_SUBMITTED',
    structureLockAt: x.submission.submittedAt,
  })
  for (const l of ['L3', 'L4']) expect(y.locks[l].canEdit).toBe(false)
  expect(await f.put(goals, { revision: y.revision, weekGoals: lines('覆盖') }, token, 409)).toBe(
    'PLAN_LOCKED',
  )
  expect(await f.put(tasks, { revision: y.revision, dailyTasks: [] }, token, 409)).toBe('PLAN_LOCKED')
})
test.each(['12:00', '15:00'])('D2 补交许可重叠常规截止，%s 实时成绩与再同步一致', async (time) => {
  const { f, token, id } = await ready()
  f.set(start, '11:00')
  await f.authorize({ termId: 1, moduleCode: 'career', weekStart: start, userId: id })
  await f.config({ syncUnsealedWeeks: true, planDeadlineTime: '14:00' })
  f.set(start, time)
  const late = time === '15:00'
  const expected = {
    status: late ? 'LATE_SUBMITTED' : 'SUBMITTED',
    isLate: late,
    structureLockAt: late ? f.now : at(start, '14:00'),
    ...(late ? {} : { unlockKind: 'NONE', unlockExpiresAt: null }),
  }
  expect((await f.submit(token)).submission).toMatchObject(expected)
  f.set(start, '15:05')
  for (let i = 0; i < 2; i++) {
    if (i) await f.config(warningSync)
    expect((await f.read(token)).submission).toMatchObject(expected)
    expect((await f.get('/reports/career/panorama')).kpi.onTimeRate).toBe(late ? 0 : 100)
  }
})
test.each([0, 1])('D3/D10 入学宽限第 %i 天提交保留个人按时截止及免做事实', async (n) => {
  const { f } = await ready()
  f.set(start, n ? '21:00' : '12:00')
  const { id, token } = await f.student('newcomer')
  const until = f.now + 86400000
  f.set(plus(n), n ? '09:00' : '13:00')
  const x = await f.submit(token)
  await f.config(warningSync)
  const y = await f.read(token)
  expect(y.submission).toMatchObject({
    status: 'SUBMITTED',
    deadlineAt: until,
    isLate: false,
    requiredDates: x.submission.requiredDates,
    structureLockAt: x.submission.structureLockAt,
  })
  expect(y.participation.requiredDates.includes(start)).toBe(!n)
  f.set(plus(5), '00:01')
  await f.restart()
  expect(snapshotFor(f, id)?.submissionFinalStatus).toBe('ON_TIME')
})
test.each([true, false])('D5 严格模式新增缺项保护整周，原严格=%s', async (strict) => {
  const { f, token } = await ready()
  await f.config({
    syncUnsealedWeeks: true,
    requireDailyEachDay: strict,
    activeWeekdays: strict ? [1, 2, 3, 4] : [1, 2, 3, 4, 5],
  })
  await f.submit(token, start, strict ? {} : { dailyTasks: [{ taskDate: start, content: '仅一天' }] })
  const b = { syncUnsealedWeeks: true, activeWeekdays: [1, 2, 3, 4, 5], requireDailyEachDay: true }
  const old = weeks(f.ctx, 1, 'career')[0]
  const p = await f.post(mod + '/preview', b)
  expect(p.retained).toContainEqual(expect.objectContaining({ weekStart: start, reason: 'HAS_PLAN' }))
  await f.put(mod, { ...b, previewVersion: p.previewVersion })
  expect(weeks(f.ctx, 1, 'career')[0]).toEqual(old)
})
test.each([-1, 0, 1])('D6 截止偏移 %i ms 按半开区间重判', async (offset) => {
  const { f, token } = await ready()
  f.set(start, '09:30')
  f.advance(offset)
  await f.submit(token)
  f.set(start, '09:50')
  await f.config({ syncUnsealedWeeks: true, planDeadlineTime: '09:30' })
  expect((await f.read(token)).submission.isLate).toBe(offset >= 0)
})
test('D7 提前封周同步截断补交、手动开放与今日行动', async () => {
  const { f, token, id, lock } = await setup()
  f.set(plus(4), '20:00')
  await lock('L4')
  await f.authorize({
    termId: 1,
    userId: id,
    moduleCode: 'career',
    weekStart: start,
    openLockedLevels: true,
  })
  await f.config({ syncUnsealedWeeks: true, weekLockTime: '22:30' })
  const end = at(plus(4), '22:30')
  expect((await f.read(token)).submission.unlockExpiresAt).toBe(end)
  expect((await f.get('/today', token)).modules[0].nextDeadline.at).toBe(end)
  expect(f.db.one("select expires_at from lock_overrides where level='L4'")?.expiresAt).toBe(end)
})
test.each(['PENDING', 'SUCCESS', 'UNKNOWN', 'SENDING', 'REVIEW'])(
  'D8 旧日报 %s 跨截止不会提前或重复发送',
  async (state) => {
    const send = vi.fn(async () => 'SUCCESS' as const)
    const f = await fixture(send)
    await f.init()
    const { token } = await f.student()
    await f.config({ studentWebhookUrl: hook, enableDeadlineNotify: false, enableRemindNotify: false })
    await f.term()
    f.set(start, '22:01')
    await f.get('/today', token)
    const sql = "notify_type='DAILY_REPORT' and message_kind='MARKDOWN'"
    expect(f.db.one('select status from notification_logs where ' + sql)?.status).toBe('PENDING')
    if (state === 'SUCCESS') await f.scheduler.queue.drain()
    else if (state !== 'PENDING') f.db.update('notification_logs', { status: state }, sql)
    send.mockClear()
    await f.config({ syncUnsealedWeeks: true, dailyCutoffTime: '23:00' })
    await f.scheduler.queue.drain()
    expect(send).not.toHaveBeenCalled()
    expect(f.db.one('select status from notification_logs where ' + sql)?.status).toBe(
      state === 'PENDING' ? 'SKIPPED' : state,
    )
    f.set(start, '23:01')
    await f.get('/admin/users')
    await f.scheduler.queue.drain()
    expect(
      f.db.all('select * from notification_logs where ' + sql + " and status='SUCCESS'"),
    ).toHaveLength(['PENDING', 'SUCCESS'].includes(state) ? 1 : 0)
  },
)
test('D9 新截止前试算跨截止保存冲突，重算投射真实锁与状态', async () => {
  const { f, token } = await ready()
  f.set(start, '09:20')
  const b = { syncUnsealedWeeks: true, planDeadlineTime: '09:30' }
  const p = await f.post(mod + '/preview', b)
  expect(p.people[0]).toMatchObject({
    status: 'DRAFT',
    personalDeadlineAt: at(start, '09:30'),
    locks: { L4: { locked: false, automaticAt: at(start, '09:30') } },
  })
  f.set(start, '09:40')
  expect(await f.put(mod, { ...b, previewVersion: p.previewVersion }, f.token, 409)).toBe(
    'VERSION_CONFLICT',
  )
  const next = await f.post(mod + '/preview', b)
  expect(next.people[0]).toMatchObject({
    status: 'LATE_LOCKED',
    isLate: true,
    submitted: false,
    locks: { L4: { locked: true } },
    blockedLevels: expect.arrayContaining(['L3', 'L4']),
  })
  await f.put(mod, { ...b, previewVersion: next.previewVersion })
  const x = await f.read(token)
  expect(x.submission.status).toBe(next.people[0].status)
  expect(x.participation.requiredDates).toEqual(next.people[0].requiredDates)
})
test('D2 恢复账号在新常规截止前提交，清除 REACTIVATION 标记', async () => {
  const { f, id } = await ready()
  f.set(start, '11:00')
  await f.patch('/admin/users/' + id, { status: 'DISABLED' })
  f.advance(1000)
  await f.patch('/admin/users/' + id, { status: 'ACTIVE' })
  const token = await f.login('Alice', pass + '!')
  await f.config({ syncUnsealedWeeks: true, planDeadlineTime: '14:00' })
  expect((await f.read(token)).submission.unlockKind).toBe('REACTIVATION')
  const x = await f.submit(token)
  expect(x.submission).toMatchObject({
    status: 'SUBMITTED',
    isLate: false,
    unlockKind: 'NONE',
    structureLockAt: at(start, '14:00'),
  })
})
test.each([-1, 0, 1])('D6 实时截止偏移 %i ms，无许可截止即拒绝', async (offset) => {
  const { f, token } = await ready()
  f.set(start, '10:00')
  f.advance(offset)
  if (offset < 0) expect((await f.submit(token)).submission.isLate).toBe(false)
  else expect(await f.submit(token, start, {}, 409)).toBe('PLAN_LOCKED')
})
test('D8 移除执行日后，旧日报失败分片禁止重试，未发提醒失效', async () => {
  const f = await fixture(async () => 'FAILED')
  await f.init()
  await f.student()
  await f.config({ studentWebhookUrl: hook, enableDeadlineNotify: false, enableRemindNotify: false })
  await f.term()
  f.set(start, '22:01')
  await f.get('/admin/users')
  await f.scheduler.queue.drain()
  const log = f.db.one(
    "select * from notification_logs where notify_type='DAILY_REPORT' and status='FAILED'",
  )!
  await f.config({ syncUnsealedWeeks: true, activeWeekdays: [2, 3, 4, 5] })
  expect(await f.post('/admin/notifications/' + log.id + '/retry', {}, f.token, 409)).toBe(
    'NOT_RETRYABLE',
  )
  expect(
    f.db.one(
      "select * from notification_logs where notify_type='DAILY_REPORT' and message_kind='MENTION'",
    ),
  ).toMatchObject({ status: 'SKIPPED', invalidatedAt: f.now })
})
test('D9 已交单投射补交、结构锁和新应做日，预览不写库', async () => {
  const { f, token } = await ready()
  await f.config({ activeWeekdays: [1, 2, 3, 4], requireDailyEachDay: false, syncUnsealedWeeks: true })
  f.set(start, '09:45')
  const x = await f.submit(token)
  const b = { syncUnsealedWeeks: true, activeWeekdays: [1, 2, 3, 4, 5], planDeadlineTime: '09:30' }
  const p = await f.post(mod + '/preview', b)
  expect(p.people[0]).toMatchObject({
    status: 'LATE_SUBMITTED',
    submitted: true,
    isLate: true,
    requiredDates: [0, 1, 2, 3, 4].map(plus),
    locks: { L3: { locked: true }, L4: { locked: true } },
  })
  expect((await f.read(token)).submission).toEqual(x.submission)
  await f.put(mod, { ...b, previewVersion: p.previewVersion })
  expect((await f.read(token)).submission).toMatchObject({
    isLate: true,
    requiredDates: p.people[0].requiredDates,
  })
})
