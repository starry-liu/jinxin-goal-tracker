import { test, expect } from 'vitest'
import { fixture, admin, reports, base, hook, pass, plan, start, plus } from './fixture'
const terms = admin + '/terms'
const other = { name: 'B', startDate: plus(28), endDate: plus(41), isCurrent: true }
test.each([
  { day: 8, time: '08:30', deadlineDay: 2, deadlineTime: '10:00', remaining: [8, 9, 10, 11] },
  { day: 11, time: '22:30', deadlineDay: 5, deadlineTime: '23:00', remaining: [] },
])(
  'T6 resume before configured cutoff after an elapsed daily cutoff $day $time',
  async ({ day, time, deadlineDay, deadlineTime, remaining }) => {
    const sent: string[] = []
    const f = await fixture(async (_, p: any) => {
      sent.push(p.markdown?.content ?? p.msgtype)
      return 'SUCCESS'
    })
    await f.init()
    const first = await f.student('Early')
    await f.config({
      studentWebhookUrl: hook,
      planDeadlineDay: deadlineDay,
      planDeadlineTime: deadlineTime,
    })
    await f.term(plus(7), plus(20))
    f.set(start, '08:00')
    await f.post(terms, other)
    const later = await f.student('Later')
    f.set(plus(7), '09:30')
    expect(await f.submit(first.token, plus(7), {}, 409)).toBe('TERM_READ_ONLY')
    f.set(plus(day), time)
    await f.put(terms, { id: 1, isCurrent: true })
    await f.restart()
    const a = await f.read(first.token, plus(7))
    const b = await f.read(later.token, plus(7))
    const state = (x: any) => ({
      participating: x.participating,
      required: x.participation.requiredDates,
      editable: x.participation.editableDates,
    })
    console.log('T6', day, time, JSON.stringify({ early: state(a), later: state(b) }))
    expect.soft(a.participation.requiredDates).toEqual(remaining.map(plus))
    expect.soft(b.participation.requiredDates).toEqual(remaining.map(plus))
    for (const x of [a, b]) {
      expect(x.participating).toBe(remaining.length > 0)
      expect(x.participation.editableDates).toEqual(remaining.map(plus))
      expect(x.submission).toMatchObject({
        status: 'DRAFT',
        unlockKind: 'NONE',
        unlockExpiresAt: null,
        isLate: false,
      })
    }
    if (remaining.length) {
      const tasks = remaining.map((n) => ({
        taskDate: plus(n),
        content: '工作 ' + n,
        weekGoalClientId: 'g',
      }))
      for (const [username, x] of [
        ['Later', b],
        ['Early', a],
      ] as const) {
        const token = await f.login(username, pass + '!')
        const r = await f.app.inject({
          method: 'POST',
          url: '/api/v1' + base + '/week/' + plus(7) + '/submit',
          headers: { authorization: 'Bearer ' + token },
          payload: { ...plan(x), dailyTasks: tasks },
        })
        console.log(
          'T6 submit',
          username,
          r.statusCode,
          JSON.stringify(r.statusCode === 200 ? r.json().data.submission.status : r.json()),
        )
        expect.soft(r.statusCode).toBe(200)
      }
    }
    if (!remaining.length) {
      f.set(plus(day), deadlineTime)
      const report = await f.get(reports + '/panorama?termId=1&focusWeek=' + plus(7))
      await f.scheduler.queue.drain()
      f.set(plus(12), '01:00')
      await f.restart()
      const snap = f.db.all(
        'select user_display_name,submission_final_status from weekly_snapshots where term_id=1',
      )
      console.log('T6 result', JSON.stringify({ due: report.kpi.due, sent, snap }))
      expect.soft(report.kpi.due).toBe(0)
      expect.soft(sent).toHaveLength(0)
      expect.soft(snap).toHaveLength(0)
    }
  },
)
test('自定义周四截止，保留切走前已到期日，多次切换只剔除离开期间到期日', async () => {
  const f = await fixture()
  await f.init()
  const a = await f.student()
  await f.config({ planDeadlineDay: 4, planDeadlineTime: '10:00' })
  await f.term(plus(7), plus(20))
  f.set(plus(7), '22:00')
  const b = await f.post(terms, other)
  f.set(plus(8), '22:00')
  await f.put(terms, { id: 1, isCurrent: true })
  const read = () => f.read(a.token, plus(7))
  const w = await read()
  expect(w.participation.requiredDates).toEqual([7, 9, 10, 11].map(plus))
  f.advance(1000)
  await f.put(terms, { id: b.id, isCurrent: true })
  f.advance(1000)
  await f.put(terms, { id: 1, isCurrent: true })
  expect((await read()).submission).toEqual(w.submission)
  await f.put(terms, { id: b.id, isCurrent: true })
  f.set(plus(9), '22:00')
  await f.put(terms, { id: 1, isCurrent: true })
  await f.restart()
  const after = await read()
  expect(after.participation.requiredDates).toEqual([7, 10, 11].map(plus))
  expect(after.submission).toMatchObject({ status: 'DRAFT', unlockKind: 'NONE', isLate: false })
})
