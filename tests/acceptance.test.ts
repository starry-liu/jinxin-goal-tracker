import { test, expect } from 'vitest'
import { ready, admin, reports, base, hook, start, plus, plan } from './fixture'
import { at } from '../src/server/services/calendar.service'
const terms = admin + '/terms'
const other = { name: 'B', startDate: plus(28), endDate: plus(41), isCurrent: true }
const active = { id: 1, isCurrent: true }
test.each([-1, 0, 1])(
  'T1 switch away relative to Mon deadline %i ms; re-open after restart',
  async (delta) => {
    const { f, token } = await ready()
    f.set(start, '10:00')
    f.advance(delta)
    await f.post(terms, other)
    f.set(plus(1), '08:30')
    await f.restart()
    await f.put(terms, active)
    const s = (await f.read(token)).submission
    console.log('T1', delta, s.status, s.unlockKind, s.isLate)
    if (delta < 0)
      expect(s).toMatchObject({
        status: 'UNLOCKED',
        unlockKind: 'ONBOARDING',
        isLate: false,
        unlockExpiresAt: at(plus(2), '08:30'),
      })
    else expect(s).toMatchObject({ status: 'LATE_LOCKED', unlockKind: 'NONE', isLate: true })
  },
)
test.each([-1, 0, 1])('T2 resume relative to Fri daily cutoff %i ms', async (delta) => {
  const { f, token } = await ready()
  await f.config({ studentWebhookUrl: hook })
  f.set(plus(-1), '23:59')
  await f.post(terms, other)
  f.set(plus(4), '22:00')
  f.advance(delta)
  await f.put(terms, active)
  await f.restart()
  const w = await f.read(token)
  await f.scheduler.queue.drain()
  const logs = f.db.all('select * from notification_logs where term_id=1')
  console.log(
    'T2',
    delta,
    w.participating,
    w.submission.unlockKind,
    w.participation.requiredDates,
    logs.length,
  )
  expect(w.participating).toBe(delta < 0)
  expect(logs).toHaveLength(0)
  if (delta < 0) expect(w.submission.unlockExpiresAt).toBe(at(plus(5)))
  else {
    f.set(plus(5), '00:01')
    await f.restart()
    expect(f.db.all('select * from weekly_snapshots where term_id=1')).toHaveLength(0)
  }
})
test('T3 Sunday saved draft kept intact upon return on Tuesday', async () => {
  const { f, token } = await ready()
  f.set(plus(-1), '14:00')
  const before = await f.put(base + '/week/' + start, plan(await f.read(token)), token)
  await f.post(terms, other)
  f.set(plus(1), '11:00')
  await f.restart()
  await f.put(terms, active)
  const after = await f.read(token)
  expect(after.submission).toMatchObject({ status: 'UNLOCKED', unlockKind: 'ONBOARDING', isLate: false })
  expect(after.dailyTasks.map((x: any) => x.id)).toEqual(before.dailyTasks.map((x: any) => x.id))
  expect(after.participation.requiredDates).toEqual([1, 2, 3, 4].map(plus))
  expect(await f.submit(token, start, {}, 409)).toBe('TASK_CHANGE_CONFIRMATION_REQUIRED')
})
test('T4 manual permit survives restart while switched, re-locks at exact expiry', async () => {
  const { f, token, id } = await ready()
  f.set(start, '10:05')
  await f.post(admin + '/submissions/unlock', {
    termId: 1,
    moduleCode: 'career',
    weekStart: start,
    userId: id,
    durationHours: 24,
    reason: 'permit',
  })
  const orig = (await f.read(token)).submission
  await f.post(terms, other)
  f.set(plus(1), '10:05')
  f.advance(-1)
  await f.restart()
  await f.put(terms, active)
  expect((await f.read(token)).submission).toEqual(orig)
  f.advance(1)
  expect((await f.read(token)).submission).toMatchObject({
    status: 'LATE_LOCKED',
    isLate: true,
    unlockKind: 'ADMIN',
    unlockExpiresAt: at(plus(1), '10:05'),
    unlockReason: 'permit',
  })
})
test('T5 previously submitted on Sunday, switch out before deadline; prior plan remains unchanged', async () => {
  const { f, token } = await ready()
  f.set(plus(-1), '21:00')
  const w = await f.submit(token)
  f.set(start, '08:45')
  await f.post(terms, other)
  f.set(plus(1), '13:00')
  await f.restart()
  await f.put(terms, active)
  const after = await f.read(token)
  expect(after.submission).toEqual(w.submission)
  expect(after.participation.requiredDates).toEqual(w.participation.requiredDates)
  expect(after.permissions.canEditWeekStructure).toBe(false)
  expect((await f.get(reports + '/panorama')).kpi).toMatchObject({ onTime: 1, due: 1 })
})
