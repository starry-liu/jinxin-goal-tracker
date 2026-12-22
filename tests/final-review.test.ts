import { test, expect } from 'vitest'
import { fixture, plus, start, base, reports, admin, hook } from './fixture'
import { at } from '../src/server/services/calendar.service'
const terms = admin + '/terms'
const B = { name: 'B', startDate: plus(28), endDate: plus(41), isCurrent: true }
const cases = [
  { day: 8, time: '12:00', name: 'Tue after deadline', kind: 'ONBOARDING', participates: true },
  { day: 11, time: '23:00', name: 'Fri after last cutoff', kind: 'NONE', participates: false },
  { day: 12, time: '01:00', name: 'Sat after seal', kind: 'NONE', participates: false },
]
for (const activeBefore of [false, true]) {
  test.each(cases)(
    'A not writable at any time from prefill to deadline: previously activated=' +
      activeBefore +
      ' $name',
    async ({ day, time, kind, participates }) => {
      const sent: string[] = []
      const f = await fixture(async (_, p: any) => {
        sent.push(p.markdown?.content ?? p.msgtype)
        return 'SUCCESS'
      })
      await f.init()
      const a = await f.student()
      await f.config({ studentWebhookUrl: hook })
      await f.put(terms, {
        id: 1,
        startDate: plus(7),
        endDate: plus(20),
        isConfirmed: true,
        isCurrent: activeBefore,
      })
      f.advance(1000)
      await f.post(terms, B)
      f.set(plus(day), time)
      // A has never been writable during its first week, even for early planning.
      expect(f.db.all('select * from week_submissions where term_id=1')).toHaveLength(0)
      await f.put(terms, { id: 1, isCurrent: true })
      const w = (await f.get(base + '/panorama?termId=1', a.token)).weeks[0]
      const k = (await f.get(reports + '/panorama?termId=1&focusWeek=' + plus(7))).kpi
      await f.scheduler.queue.drain()
      f.set(plus(12), '02:00')
      await f.restart()
      const snaps = f.db.all(
        'select week_start_date,submission_final_status from weekly_snapshots where term_id=1',
      )
      console.log(
        'S1',
        JSON.stringify({
          activeBefore,
          day,
          time,
          status: w.submission.status,
          kind: w.submission.unlockKind,
          participates: w.participating,
          required: w.participation.requiredDates,
          due: k.due,
          sent,
          snaps,
        }),
      )
      if (participates) {
        expect(w.submission.unlockExpiresAt).toBe(at(plus(9), '12:00'))
        expect(w.participation.requiredDates).toEqual([8, 9, 10, 11].map((d) => plus(d)))
      }
      expect.soft(w.participating).toBe(participates)
      expect.soft(w.submission.unlockKind).toBe(kind)
      expect.soft(k.due).toBe(0)
      expect.soft(sent).toHaveLength(0)
      if (!participates) expect.soft(snaps).toHaveLength(0)
    },
  )
}
test('S2 leave after W1 starts, return W2 when all W2 workdays are over', async () => {
  const sent: string[] = []
  const f = await fixture(async (_, p: any) => {
    sent.push(p.markdown?.content ?? p.msgtype)
    return 'SUCCESS'
  })
  await f.init()
  const a = await f.student()
  await f.config({ studentWebhookUrl: hook })
  await f.term(start, plus(20))
  await f.submit(a.token)
  f.set(start, '11:00')
  await f.post(terms, B)
  f.set(plus(11), '23:00')
  await f.put(terms, { id: 1, isCurrent: true })
  const w = (await f.get(base + '/panorama?termId=1', a.token)).weeks[1]
  await f.scheduler.queue.drain()
  f.set(plus(12), '02:00')
  await f.restart()
  const snaps = f.db.all(
    'select week_start_date,submission_final_status from weekly_snapshots where term_id=1 order by week_start_date',
  )
  console.log(
    'S2',
    JSON.stringify({ status: w.submission.status, participates: w.participating, sent, snaps }),
  )
  expect.soft(w.participating).toBe(false)
  expect.soft(sent).toHaveLength(0)
  expect.soft(snaps).toEqual([{ weekStartDate: start, submissionFinalStatus: 'ON_TIME' }])
})

test('S3 same term, two students both registered before prefill, no writable day, restart on return', async () => {
  const sent: string[] = []
  const f = await fixture(async (_, p: any) => {
    sent.push(p.markdown?.content ?? p.msgtype)
    return 'SUCCESS'
  })
  await f.init()
  const early = await f.student('Early')
  await f.config({ studentWebhookUrl: hook })
  await f.term(plus(7), plus(20))
  f.set(start, '08:00')
  await f.post(terms, B)
  const later = await f.student('Later')
  f.set(plus(7), '09:30')
  const denied = await f.submit(early.token, plus(7), {}, 409)
  expect(denied).toBe('TERM_READ_ONLY')
  f.set(plus(11), '23:00')
  await f.put(terms, { id: 1, isCurrent: true })
  await f.restart()
  await f.scheduler.queue.drain()
  const current = await f.get(reports + '/panorama?termId=1&focusWeek=' + plus(7))
  expect(current.rows.map((r: any) => r.user.id).sort()).toEqual([early.id, later.id].sort())
  const statuses = current.rows.map((row: any) => [
    row.user.displayName,
    row.focusWeek.participating,
    row.focusWeek.status,
  ])
  f.set(plus(12), '01:00')
  await f.restart()
  const snap = f.db.all(
    'select user_display_name,submission_final_status from weekly_snapshots where term_id=1',
  )
  console.log(
    'S3',
    JSON.stringify({ beforeDeadline: denied, statuses, due: current.kpi.due, sent, snap }),
  )
  expect(current.rows.map((r: any) => r.termWeekCount)).toEqual([1, 1])
  expect(current.rows.every((r: any) => !r.focusWeek.participating)).toBe(true)
  expect.soft(current.kpi.due).toBe(0)
  expect.soft(sent).toHaveLength(0)
  expect.soft(snap).toHaveLength(0)
})
test('S4 invalidated unknown receipt survives restart; review once, no requeue', async () => {
  let finish!: (value: any) => void
  let calls = 0
  const f = await fixture(async () => {
    calls++
    if (calls > 1) return 'SUCCESS'
    return new Promise<any>((resolve) => {
      finish = resolve
    })
  })
  await f.init()
  await f.student('One', { mobile: '13800000001' })
  await f.config({ studentWebhookUrl: hook })
  await f.term()
  f.set(start, '10:00')
  await f.get(reports + '/panorama')
  const draining = f.scheduler.queue.drain()
  const receipt = { result: 'UNKNOWN', httpStatus: 503, errcode: null, errmsg: null }
  try {
    f.advance(2000)
    await f.config({ applyToCurrentWeek: true, deadlineAt: f.now + 3600000 })
  } finally {
    finish(receipt)
    await draining
  }
  const read = () =>
    f.db.one(
      "select id,status,response_json,invalidated_at,review_conclusion from notification_logs where notify_type='PLAN_DEADLINE' and message_kind='MARKDOWN'",
    )!
  await f.restart()
  expect(JSON.parse(read().responseJson)).toEqual(receipt)
  const path = admin + '/notifications/' + read().id + '/retry'
  const review = await f.post(path, { conclusion: 'DELIVERED' })
  await f.restart()
  await f.scheduler.queue.drain()
  const second = await f.post(path, { conclusion: 'NOT_DELIVERED' }, f.token, 409)
  console.log('S4', JSON.stringify({ calls, review, second, stored: read() }))
  expect(review.requeued).toBe(false)
  expect(second).toBe('NOT_RETRYABLE')
  expect(read().reviewConclusion).toBe('DELIVERED')
  expect(calls).toBe(1)
})
test.each([
  [-1, '12:00'],
  [0, '08:30'],
] as const)('截止前切走 %i，重启补偿不追罚，切回宽限不续期', async (day, time) => {
  const f = await fixture()
  await f.init()
  const a = await f.student()
  await f.config({ studentWebhookUrl: hook })
  await f.term()
  f.set(plus(day), time)
  const other = await f.post(terms, B)
  f.set(plus(1), '12:00')
  await f.restart()
  const inactive = await f.get(reports + '/panorama?termId=1&focusWeek=' + start)
  expect(inactive.kpi.due).toBe(0)
  expect(inactive.rows[0].focusWeek.status).toBe('DRAFT')
  await f.put(terms, { id: 1, isCurrent: true })
  const first = await f.read(a.token)
  expect(first.submission).toMatchObject({
    unlockKind: 'ONBOARDING',
    unlockExpiresAt: at(plus(2), '12:00'),
    isLate: false,
  })
  f.advance(60000)
  await f.put(terms, { id: other.id, isCurrent: true })
  f.advance(60000)
  await f.put(terms, { id: 1, isCurrent: true })
  expect((await f.read(a.token)).submission).toEqual(first.submission)
  expect(
    f.db.all("select id from notification_logs where term_id=1 and notify_type like 'PLAN_%'"),
  ).toHaveLength(0)
  f.set(plus(2), '08:00')
  await f.submit(a.token)
  const saved = await f.read(a.token)
  expect(saved.submission.isLate).toBe(false)
  expect(saved.participation.requiredDates).toEqual([plus(2), plus(3), plus(4)])
})
test('切回时未到截止，不补催填，到达真实截止仍正常锁定', async () => {
  const f = await fixture()
  await f.init()
  const a = await f.student()
  await f.config({ studentWebhookUrl: hook })
  await f.term(plus(7), plus(20))
  await f.post(terms, B)
  f.set(plus(7), '09:30')
  await f.put(terms, { id: 1, isCurrent: true })
  expect((await f.read(a.token, plus(7))).submission.status).toBe('DRAFT')
  expect(
    f.db.all("select id from notification_logs where term_id=1 and notify_type='PLAN_REMIND'"),
  ).toHaveLength(0)
  f.set(plus(7), '10:00')
  expect((await f.read(a.token, plus(7))).submission.status).toBe('LATE_LOCKED')
  expect(
    f.db
      .all(
        "select message_kind from notification_logs where term_id=1 and notify_type='PLAN_DEADLINE' order by id",
      )
      .map((r) => r.messageKind),
  ).toEqual(['MARKDOWN', 'MENTION'])
})
