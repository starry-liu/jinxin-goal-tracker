import { test, expect } from 'vitest'
import { fixture, ready, start, plus, base, reports, admin, plan, edit } from './fixture'
import { onTimeRate } from '../src/server/services/progress.service'
import { date, at } from '../src/server/services/calendar.service'
import type { Row } from '../src/server/core'
async function complete(f: Awaited<ReturnType<typeof fixture>>, token: string, w: string) {
  const x = await f.submit(token, w)
  f.set(date(at(w) + 4 * 86400000), '12:00')
  for (let i = 0; i < x.dailyTasks.length; i++) x.revision = (await f.toggle(token, x, i)).revision
  return f.read(token, w)
}
test('B01 北京跨月整周，月中开课，工作台报表快照一致', async () => {
  const f = await fixture()
  f.set('2027-03-27')
  await f.init()
  const a = await f.student()
  const t = await f.term('2027-03-30', '2027-04-02')
  expect(t.months).toEqual(['2027-03'])
  expect((await complete(f, a.token, '2027-03-29')).progress.monthProgress).toBe(100)
  f.set('2027-04-03')
  expect((await f.get(reports + '/snapshots')).rows[0].monthProgress).toBe(100)
  expect((await f.get(reports + '/panorama')).kpi.monthly[0].progress).toBe(100)
})
test('B02 个人分母包含未来，加入前排除', async () => {
  const { f, token } = await ready()
  const x = await complete(f, token, start)
  expect([x.participation.termWeekCount, x.progress.termProgress]).toEqual([12, 8.3])
  f.set(plus(26))
  const b = await f.student('Bob')
  const y = await complete(f, b.token, plus(28))
  expect([y.participation.termWeekCount, y.progress.termProgress]).toEqual([8, 12.5])
  expect((await f.read(b.token)).progress.weekProgress).toBeNull()
})
test('B03 无当前学期，首周前周六窗口，允许提前编排，假期可查', async () => {
  const f = await fixture()
  await f.init()
  expect((await f.get('/auth/bootstrap')).currentTerm).toBeNull()
  const { token } = await f.student()
  await f.term(start, plus(13))
  expect((await f.read(token)).permissions.canSubmitWeek).toBe(true)
  expect((await f.submit(token, plus(7))).submitted).toBe(true)
  f.set(plus(19))
  expect((await f.read(token)).isSealed).toBe(true)
  expect(f.db.all('select * from notification_logs')).toEqual([])
})
test('B04 宽限当天和跨日提交，个人截止前按时，及时定稿', async () => {
  const { f } = await ready()
  f.set(plus(2), '14:00')
  const a = await f.student('A'),
    b = await f.student('B')
  expect((await f.read(a.token)).trafficLight.light).toBe('YELLOW')
  const x = await f.submit(a.token)
  expect(x.participation.requiredDates).toEqual([plus(2), plus(3), plus(4)])
  expect(x.submission.structureLockAt).toBe(f.now)
  f.set(plus(3), '09:00')
  const y = await f.submit(b.token)
  expect(y.participation.requiredDates).toEqual([plus(3), plus(4)])
  expect([y.submission.isLate, y.trafficLight.light, y.permissions.canEditWeekStructure]).toEqual([
    false,
    'GREEN',
    false,
  ])
})
test('B05 周五日截止后入场及宽限内已无执行日', async () => {
  const { f } = await ready()
  f.set(plus(4), '21:59')
  const a = await f.student('A')
  f.set(plus(4), '22:00')
  expect((await f.submit(a.token)).participation.participating).toBe(false)
  const b = await f.student('B')
  const x = await f.read(b.token)
  expect([x.participation.participating, x.trafficLight.light, x.progress.weekProgress]).toEqual([
    false,
    null,
    null,
  ])
  expect((await f.read(b.token, plus(7))).participation.participating).toBe(true)
})
test('B06 周一 09:59:59 至截止后 1 秒，结构冻结，允许打卡', async () => {
  const { f, token } = await ready()
  const b = await f.student('B')
  f.set(start, '09:59')
  f.advance(59000)
  const path = base + '/week/' + start
  await f.put(path, plan(await f.read(token)), token)
  const x = await f.submit(token)
  const draft = plan(await f.read(b.token))
  for (let i = 0; i < 2; i++) {
    f.advance(1000)
    // 到点生成逾期记录后旧草稿先报版本冲突，重新读取也不能越过结构锁。
    expect(await f.put(path, draft, b.token, 409)).toBe('VERSION_CONFLICT')
    expect(await f.post(path + '/submit', draft, b.token, 409)).toBe('VERSION_CONFLICT')
    const latest = plan(await f.read(b.token))
    expect(await f.put(path, latest, b.token, 409)).toBe('PLAN_LOCKED')
    expect(await f.post(path + '/submit', latest, b.token, 409)).toBe('PLAN_LOCKED')
    expect(await f.put(path, edit(x), token, 409)).toBe('PLAN_LOCKED')
  }
  expect((await f.toggle(token, x)).progress.weekDoneCount).toBe(1)
})
test('B07 批量补交和许可到期回锁', async () => {
  const { f, token, id } = await ready()
  const b = await f.student('B')
  f.set(start, '10:00')
  const args = { termId: 1, moduleCode: 'career', weekStart: start, userIds: [id, b.id] }
  const result = await f.authorize(args)
  expect(result.every((x: Row) => x.success)).toBe(true)
  expect((await f.authorize(args))[0].success).toBe(false)
  const x = await f.submit(token)
  expect([x.submission.status, x.submission.structureLockAt]).toEqual(['LATE_SUBMITTED', f.now])
  f.advance(12 * 3600000)
  expect((await f.read(b.token)).submission.status).toBe('LATE_LOCKED')
  expect((await f.get(reports + '/summary')).kpi.onTime).toBe(0)
})
test('B08 按个人截止纳入分母，已交宽限未到期排除', () => {
  const students = [
    { submittedAt: 1 },
    { submittedAt: 3, isLate: true },
    {},
    { submittedAt: 4, deadlineAt: 6 },
  ].map((x) => ({ deadlineAt: 2, participating: true, ...x }))
  expect(onTimeRate(1, students).rate).toBeNull()
  expect(onTimeRate(5, students)).toEqual({ onTime: 1, due: 3, rate: 33.3 })
  expect(onTimeRate(6, students)).toEqual({ onTime: 2, due: 4, rate: 50 })
})
test('B09 延期保留已交与补交、草稿、较长许可，清除未交逾期', async () => {
  const { f, token } = await ready()
  const b = await f.student('B'),
    d = await f.student('D'),
    e = await f.student('E'),
    g = await f.student('G')
  const x = await f.submit(token)
  await f.put(base + '/week/' + start, plan(await f.read(d.token)), d.token)
  f.set(start, '11:00')
  await f.authorize({
    termId: 1,
    moduleCode: 'career',
    weekStart: start,
    userIds: [b.id, e.id],
  })
  const y = await f.submit(b.token)
  await f.config({ applyToCurrentWeek: true, deadlineAt: at(start, '15:00') })
  expect((await f.read(token)).submission).toEqual(x.submission)
  expect((await f.read(b.token)).submission).toEqual(y.submission)
  expect((await f.read(d.token)).weekGoals).toHaveLength(1)
  expect((await f.read(g.token)).submission).toMatchObject({ status: 'DRAFT', isLate: false })
  expect((await f.read(e.token)).deadlines.deadlineAt).toBe(at(start, '23:00'))
})
