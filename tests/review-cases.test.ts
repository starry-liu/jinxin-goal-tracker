import { test, expect } from 'vitest'
import { fixture, ready, start, plus, reports, base, hook, admin } from './fixture'
import { weeks } from '../src/server/services/participation.service'
import { at } from '../src/server/services/calendar.service'
test.each([{ status: 'DISABLED' }, { isStudent: false }])(
  'R1 archive after valid departure %j',
  async (change) => {
    const f = await fixture()
    await f.init()
    const a = await f.student()
    await f.student('Keeper')
    await f.term(start, plus(13))
    await f.submit(a.token)
    f.set(plus(7), '08:00')
    await f.patch(admin + '/users/' + a.id, change)
    f.set(plus(14), '08:00')
    await f.restart()
    const w = f.db.all('select week_start_date,sealed_at from week_rules where term_id=1')
    const s = f.db.all(
      'select user_id,week_start_date,term_week_count from weekly_snapshots where term_id=1',
    )
    const preview = await f.put(admin + '/terms', { id: 1, isArchived: true, previewOnly: true })
    console.log('R1', JSON.stringify({ change, w, s, affected: preview.affected }))
    expect(w.filter((x) => !x.sealedAt)).toHaveLength(0)
    expect(s).toHaveLength(3)
    await f.put(admin + '/terms', { id: 1, isArchived: true })
  },
)
test('R2 reactivating a future term uses currently enabled modules and future rules', async () => {
  const f = await fixture()
  await f.init()
  const a = await f.student()
  await f.term(plus(7), plus(20))
  f.advance(1000)
  await f.post(admin + '/terms', { name: 'B', startDate: plus(28), endDate: plus(41), isCurrent: true })
  await f.config({ isEnabled: true }, admin + '/modules/family')
  await f.config({ planDeadlineTime: '11:00' })
  f.advance(1000)
  await f.put(admin + '/terms', { id: 1, isCurrent: true })
  const w = weeks(f.ctx, 1, 'career')[0]
  const fam = await f.get('/workbench/family/panorama?termId=1', a.token)
  const res = await f.app.inject({
    method: 'GET',
    url: '/api/v1/reports/family/panorama?termId=1',
    headers: { authorization: 'Bearer ' + f.token },
  })
  console.log(
    'R2',
    JSON.stringify({
      familyWeeks: fam.weeks.length,
      reportStatus: res.statusCode,
      code: res.json().code,
      offsetFrom11min: (w.deadlineAt - at(plus(7), '11:00')) / 60000,
    }),
  )
  expect.soft(fam.weeks).toHaveLength(2)
  expect.soft(res.statusCode).toBe(200)
  expect.soft(w.deadlineAt).toBe(at(plus(7), '11:00'))
})
test('R3 observe Saturday switch during prefill', async () => {
  const { f, token } = await ready()
  await f.submit(token)
  f.set(plus(5), '09:00')
  await f.get(reports + '/panorama')
  await f.config({ studentWebhookUrl: hook })
  const t = await f.post(admin + '/terms', {
    name: 'B',
    startDate: plus(7),
    endDate: plus(13),
    isCurrent: true,
  })
  f.set(plus(12), '09:00')
  await f.restart()
  const snaps = f.db.all(
    'select week_start_date,submission_final_status from weekly_snapshots where term_id=1',
  )
  console.log('R3', JSON.stringify({ affected: t.affected, snaps }))
  expect(t.affected).toHaveLength(0)
  expect(snaps).toHaveLength(1)
  expect(
    f.db.all('select * from week_submissions where term_id=1 and week_start_date=?', plus(7)),
  ).toHaveLength(0)
  expect(snaps[0]?.submissionFinalStatus).toBe('ON_TIME')
  expect(f.db.all('select * from notification_logs where term_id=1')).toHaveLength(0)
})
test('R4 original business event summary in notification detail', async () => {
  const sent: any[] = []
  const f = await fixture(async (_, p) => {
    sent.push(p)
    return 'SUCCESS'
  })
  await f.init()
  await f.student()
  await f.config({ studentWebhookUrl: hook })
  await f.term()
  for (const delta of [0, 7]) {
    if (delta) {
      f.set(plus(6))
      await f.student('Second')
    }
    f.set(plus(delta), '10:00')
    await f.get(reports + '/panorama')
    await f.scheduler.queue.drain()
  }
  const logs = (await f.get('/admin/notifications')).filter(
    (x: any) => x.notifyType === 'PLAN_DEADLINE' && x.messageKind === 'MARKDOWN',
  )
  console.log(
    'R4',
    JSON.stringify({
      counts: sent
        .filter((x) => x.markdown?.content.includes('截止通报'))
        .map((x) => x.markdown.content.split('逾期未交').length - 1),
      detail: logs.map((x: any) => x.detail),
      fields: Object.keys(logs[0]),
    }),
  )
  expect(logs).toHaveLength(2)
  expect(logs[0].detail).not.toEqual(logs[1].detail)
  expect(logs[0].detail).toContain('2027年1月第3周计划截止锁定通报（2人逾期锁定）')
  expect(logs[1].detail).toContain('2027年1月第2周计划截止锁定通报（1人逾期锁定）')
})
test.each([false, true])(
  'R5 switching terms should preserve existing overdue window, manual unlock %j',
  async (manual) => {
    const { f, token, id } = await ready()
    f.set(start, '11:00')
    if (manual)
      await f.authorize({
        termId: 1,
        moduleCode: 'career',
        weekStart: start,
        userId: id,
        durationHours: 12,
      })
    const meta = (x: any) => [
      x.submission.status,
      x.submission.unlockKind,
      x.submission.unlockExpiresAt,
    ]
    const pre = meta(await f.read(token))
    await f.post(admin + '/terms', {
      name: 'B',
      startDate: plus(7),
      endDate: plus(13),
      isCurrent: true,
    })
    f.advance(60000)
    await f.put(admin + '/terms', { id: 1, isCurrent: true })
    const post = meta(await f.read(token))
    console.log('R5', JSON.stringify({ manual, pre, post }))
    expect(post).toEqual(pre)
  },
)
test.each(['SUCCESS', 'FAILED', 'UNKNOWN', 'TEMP'] as const)(
  'R6 preserve in-flight outcome while invalidating retry %s',
  async (answer) => {
    let complete: any
    let calls = 0
    const f = await fixture(async () => {
      calls++
      if (calls > 1) return 'SUCCESS'
      return new Promise<typeof answer>((resolve) => {
        complete = resolve
      })
    })
    await f.init()
    await f.student('Person', { mobile: '13800000001' })
    await f.config({ studentWebhookUrl: hook })
    await f.term()
    f.set(start, '10:00')
    await f.get(reports + '/panorama')
    const draining = f.scheduler.queue.drain()
    const state = () =>
      f.db.one(
        "select status,response_json,error_msg from notification_logs where message_kind='MARKDOWN' and notify_type='PLAN_DEADLINE'",
      )
    const before = state()
    try {
      f.advance(1500)
      await f.config({ applyToCurrentWeek: true, deadlineAt: at(start, '15:00') })
      expect(state()?.status).toBe('SENDING')
    } finally {
      complete(answer)
      await draining
    }
    const after = state()
    console.log(
      'R6',
      JSON.stringify({
        before,
        answer,
        calls,
        after,
        audit: (await f.get('/admin/audit-logs')).find((r: any) => r.action === 'MODULE_CONFIG_UPDATE')
          .detail,
      }),
    )
    expect(before?.status).toBe('SENDING')
    expect(calls).toBe(1)
    const log = (await f.get(admin + '/notifications')).find(
      (r: any) => r.messageKind === 'MARKDOWN' && r.notifyType === 'PLAN_DEADLINE',
    )
    expect(log.invalidatedAt).toBe(f.now)
    expect(log.status).toBe(answer === 'TEMP' ? 'FAILED' : answer)
    const audit = (await f.get(admin + '/audit-logs')).find(
      (r: any) => r.action === 'MODULE_CONFIG_UPDATE',
    )
    expect(audit.detail).toContain('原截止 2027-01-11 10:00')
    expect(audit.detail).toContain('新截止 2027-01-11 15:00')
    expect(audit.detail).toContain('影响 1 人')
    const path = admin + '/notifications/' + log.id + '/retry'
    if (answer === 'UNKNOWN') {
      expect(await f.post(path, { conclusion: 'NOT_DELIVERED' })).toMatchObject({
        status: 'UNKNOWN',
        reviewConclusion: 'NOT_DELIVERED',
        requeued: false,
      })
      expect(state()).toEqual(after)
    }
    await f.post(path, { conclusion: 'NOT_DELIVERED' }, f.token, 409)
    f.advance(10000)
    await f.scheduler.queue.drain()
    expect(calls).toBe(1)
    expect([after?.status, after?.responseJson].join(' ')).toContain(answer)
  },
)
test('R7 workbench submission optional string against real JSON', async () => {
  const { f, token } = await ready()
  const row = (await f.get(base + '/panorama', token)).weeks[0].submission
  console.log(
    'R7',
    JSON.stringify({ unlockReason: row.unlockReason, hasOwn: Object.hasOwn(row, 'unlockReason') }),
  )
  expect(row.unlockReason === undefined || typeof row.unlockReason === 'string').toBe(true)
})
test('R8 control - two weeks, both participants retained', async () => {
  const f = await fixture()
  await f.init()
  const a = await f.student()
  await f.student('Keeper')
  await f.term(start, plus(13))
  await f.submit(a.token)
  f.set(plus(7), '08:00')
  await f.get(reports + '/panorama')
  f.set(plus(14), '08:00')
  await f.restart()
  const result = await f.put(admin + '/terms', { id: 1, isArchived: true })
  console.log(
    'R8',
    JSON.stringify({
      result: result.lifecycle,
      snaps: f.db.all('select * from weekly_snapshots where term_id=1').length,
    }),
  )
  expect(result.lifecycle).toBe('ARCHIVED')
})
