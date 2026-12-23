import { test, expect } from 'vitest'
import { fixture, ready, start, plus, base, reports, pass, admin, plan, edit } from './fixture'

import type { Row } from '../src/server/core'
const path = base + '/week/' + start
test('B10 稳定 ID 重排，改内容、日期、关联、删除确认与旧版本回滚', async () => {
  const { f, token } = await ready()
  f.set(start, '08:00')
  const b = plan(await f.read(token))
  b.dailyTasks.push({ ...b.dailyTasks[0], content: '另一项' })
  let x = await f.submit(token, start, b)
  await f.toggle(token, x)
  x = await f.read(token)
  const old = x.dailyTasks[0]
  const rev = edit(x)
  rev.dailyTasks.reverse()
  x = await f.put(path, rev, token)
  expect(x.dailyTasks.at(-1).completedAt).toBe(old.completedAt)
  expect(await f.put(path, rev, token, 409)).toBe('VERSION_CONFLICT')
  for (const change of [{ content: '新文本' }, { weekGoalId: null }, { taskDate: plus(1) }, null]) {
    const req = edit(x),
      i = req.dailyTasks.length - 1
    if (change) Object.assign(req.dailyTasks[i], change)
    else req.dailyTasks.pop()
    expect(await f.put(path, req, token, 409)).toBe('TASK_CHANGE_CONFIRMATION_REQUIRED')
    x = await f.put(
      path,
      {
        ...req,
        confirmationVersion: (await f.confirmation(path, req, token)).confirmationVersion,
        confirmedTaskIds: [old.id],
      },
      token,
    )
    if (change) {
      expect(x.dailyTasks[i].completedAt).toBeNull()
      if (change.taskDate) {
        const back = edit(x)
        back.dailyTasks[i].taskDate = start
        x = await f.put(path, back, token)
      }
      await f.toggle(token, x, i)
      x = await f.read(token)
    }
  }
  expect(x.dailyTasks).toHaveLength(5)
})
test('B11 四级缺项、非法日期、已交依赖、事务回滚及宽松规则', async () => {
  const f = await fixture()
  await f.init()
  const { token } = await f.student()
  await f.config({ requireDailyEachDay: false })
  await f.term()
  for (const key of ['termGoals', 'monthGoals', 'weekGoals', 'dailyTasks'])
    expect(await f.submit(token, start, { [key]: [] }, 400)).toBe('PLAN_INCOMPLETE')
  expect(
    await f.submit(token, start, { dailyTasks: [{ content: '行动', taskDate: plus(7) }] }, 400),
  ).toBe('INVALID_INPUT')
  const x = await f.submit(token, start, { dailyTasks: [{ content: '行动', taskDate: start }] })
  expect(
    await f.put(
      base + '/upper-goals',
      { ...plan(x), yearMonth: '2027-01', monthGoals: [] },
      token,
      400,
    ),
  ).toBe('PLAN_INCOMPLETE')
  expect(
    await f.submit(
      token,
      start,
      {
        termGoals: ['错误覆盖'],
        dailyTasks: [{ content: '内容', taskDate: start, weekGoalClientId: '不存在' }],
      },
      400,
    ),
  ).toBe('INVALID_INPUT')
  expect((await f.read(token)).termGoals).toEqual(x.termGoals)
  const future = (await f.get(base + '/panorama', token)).months.at(-1)
  await f.put(
    base + '/upper-goals',
    { ...plan(x), yearMonth: future.yearMonth, monthGoalsVersion: future.monthGoalsVersion },
    token,
  )
  expect((await f.get(base + '/panorama', token)).months.at(-1).monthGoals[0].content).toBe('月目标')
})
test('B12 未来禁止、往日补勾、封周前最后一秒和零点', async () => {
  const { f, token } = await ready()
  const x = await f.submit(token)
  f.set(plus(1))
  expect(await f.toggle(token, x, 2, 400)).toBe('FUTURE_TASK_FORBIDDEN')
  f.set(plus(2))
  x.revision = (await f.toggle(token, x, 1)).revision
  f.set(plus(4), '23:59')
  f.advance(59000)
  x.revision = (await f.toggle(token, x, 4)).revision
  f.advance(1000)
  expect(await f.toggle(token, x, 0, 409)).toBe('WEEK_FINAL_LOCKED')
  expect((await f.read(token)).trafficLight.light).toBe('ORANGE')
})
test('B13 无单、草稿、解锁未交补封幂等，保留前周贡献', async () => {
  const { f, token, id } = await ready()
  const a = await f.student('A')
  await f.student('B')
  const x = await f.submit(token)
  f.set(start)
  await f.toggle(token, x)
  f.set(plus(5))
  const w = plus(7)
  await f.put(base + '/week/' + w, plan(await f.read(a.token, w)), a.token)
  f.set(plus(11), '18:00')
  await f.authorize({
    termId: 1,
    moduleCode: 'career',
    weekStart: w,
    userId: id,
  })
  f.set(plus(12))
  for (let i = 0; i < 2; i++) {
    const s = await f.get(reports + '/snapshots')
    expect(s.rows).toHaveLength(3)
    expect(
      s.rows.every((x: Row) => x.weekProgress === 0 && x.submissionFinalStatus === 'MISSING'),
    ).toBe(true)
  }
  expect((await f.read(token, w)).progress.termProgress).toBe(1.7)
  const y = await f.read(a.token, w)
  expect(y.dailyTasks).toHaveLength(0)
  expect(y.trafficLight.light).toBe('RED')
})
test('B14 周日 24:00，切换学期后停机跨周两次重启', async () => {
  const f = await fixture()
  await f.init()
  const a = await f.student()
  await f.config({ weekLockDay: 7 })
  await f.term(start, plus(6))
  await f.submit(a.token)
  f.set(plus(5))
  await f.post(admin + '/terms', {
    name: '下期',
    startDate: plus(7),
    endDate: plus(13),
    isCurrent: true,
  })
  f.set(plus(7))
  await f.restart()
  await f.restart()
  expect(f.db.all('select * from weekly_snapshots')).toHaveLength(1)
  expect(f.db.one('select * from weekly_snapshots')).toMatchObject({
    termId: 1,
    weekStartDate: start,
    snapshotAt: f.now,
  })
})
test('B15 修改名称、规则和上层目标，封存细节及 CSV 保留旧值', async () => {
  const { f, token, id } = await ready()
  const x = await f.submit(token)
  f.set(start)
  const check = await f.toggle(token, x)
  f.set(plus(5))
  await f.patch(admin + '/users/' + id, { displayName: '新姓名' })
  await f.config({ dailyCutoffTime: '21:00' })
  await f.openUpper(id)
  await f.submit(token, plus(7), { termGoals: ['新目标'], monthGoals: ['新月目标'] })
  const y = await f.get(reports + '/students/' + id + '/detail?weekStart=' + start)
  expect(y.termGoals[0].content).toBe('学期目标')
  expect(y.monthGoals[0].content).toBe('月目标')
  expect(y.dailyTasks[0].completedAt).toBe(check.completedAt)
  expect(y.rule.dailyCutoffTime).toBe('22:00')
  const csv = await f.get(reports + '/snapshots?format=csv')
  expect(csv).toContain('Alice')
  expect(csv).not.toContain('行动')
})
test('B16 停用与恢复，已交保留，逾期重开，旧会话失效', async () => {
  const { f, token, id } = await ready()
  const b = await f.student('B', { directorModules: ['career'] })
  f.set(start, '08:00')
  const x = await f.submit(token)
  await f.toggle(token, x)
  f.set(start, '11:00')
  for (const u of [{ id, token }, b]) {
    await f.get('/auth/bootstrap', u.token)
    const path = admin + '/users/' + u.id
    await f.patch(path, { status: 'DISABLED' })
    expect(await f.get(reports + '/summary', u.token, 403)).toBe('ACCOUNT_DISABLED')
    expect(await f.get(reports + '/students/' + u.id + '/detail', f.token, 404)).toBe('NOT_FOUND')
    expect((await f.get(reports + '/panorama')).rows).toHaveLength(1)
    await f.patch(path, { status: 'ACTIVE' })
    expect(await f.get('/auth/bootstrap', u.token, 401)).toBe('UNAUTHORIZED')
  }
  expect((await f.read(await f.login('Alice', pass + '!'))).dailyTasks[0].isCompleted).toBe(true)
  const t = await f.login('B', pass + '!')
  expect((await f.read(t)).submission.unlockKind).toBe('REACTIVATION')
  expect((await f.submit(t)).submission.isLate).toBe(true)
})
test('B17 北京 20:59/21:00/22:00 及跨日多原因按人去重，日报冻结', async () => {
  const { f, token } = await ready()
  await f.config({ studentWebhookUrl: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=mock' })
  const x = await f.submit(token)
  for (const [time, color] of [
    ['20:59', 'GREEN'],
    ['21:00', 'YELLOW'],
    ['22:00', 'RED'],
  ]) {
    f.set(start, time)
    expect((await f.read(token)).trafficLight.light).toBe(color)
  }
  const daily = () =>
    f.db.one("select payload_json from notification_logs where notify_type='DAILY_REPORT' order by id")
      ?.payloadJson
  const before = daily()
  expect(before).toContain('0/1')
  f.set(plus(1), '22:00')
  expect((await f.read(token)).trafficLight.reasons).toHaveLength(2)
  const k = (await f.get(reports + '/panorama')).kpi
  expect([k.lights.RED, k.reasonBreakdown.PAST_OVERDUE]).toEqual([1, 1])
  expect((await f.toggle(token, x)).trafficLight.label).toContain('今日超时')
  expect(daily()).toEqual(before)
})
