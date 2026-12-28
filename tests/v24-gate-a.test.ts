import { test, expect } from 'vitest'
import { ready, admin, mod, base, reports, start, plus, edit, plan } from './fixture.js'
import { at } from '../src/server/services/calendar.service.js'
import { legacy } from './legacy.js'
import type { Row } from '../src/server/core.js'

const terms = admin + '/terms',
  other = { name: '乙期', startDate: plus(91), endDate: plus(174), isCurrent: true }
const week = plus(49),
  path = base + '/week/' + start
test.each(['T1', 'W2', 'Saturday'])(
  '%s 远期已交计划回切后仅计可执行行动，周六已开展保护',
  async (mode) => {
    const { f, id, token } = await ready()
    const director = await f.student('Director', { isStudent: false, directorModules: ['career'] })
    f.set(start, '08:00')
    const original = await f.submit(token, week)
    if (mode === 'Saturday') f.set(plus(47))
    await f.post(terms, other)
    const none = mode === 'T1',
      partial = mode === 'W2'
    f.set(plus(none ? 53 : 51), none ? '22:05' : '09:00')
    await f.put(terms, { id: 1, isCurrent: true })
    await f.restart()
    const x = await f.read(token, week)
    const dates = none ? [] : original.submission.requiredDates.slice(partial ? 2 : 0)
    expect(x.submission).toMatchObject({
      submittedAt: original.submission.submittedAt,
      isExempt: none,
      requiredDates: dates,
    })
    expect(x.participating).toBe(!none)
    expect(x.dailyTasks.map((t: Row) => t.id)).toEqual(original.dailyTasks.map((t: Row) => t.id))
    expect(x.dailyTasks.filter((t: Row) => t.canCheck)).toHaveLength(none ? 0 : partial ? 1 : 3)
    expect(x.total).toBe(dates.length)
    if (none) expect(await f.toggle(token, x, 0, 409)).toBe('NOT_PARTICIPATING')
    else {
      if (partial) await f.toggle(token, x, 0, 400)
      const checked = await f.toggle(token, x, 2)
      expect(checked.progress.weekProgress).toBe(partial ? 33.3 : 20)
    }
    const report = await f.get(reports + '/panorama?termId=1&focusWeek=' + week)
    expect(report.kpi.due).toBe(none ? 0 : 1)
    expect(report.rows[0].focusWeek.total).toBe(dates.length)
    f.set(plus(54))
    const sealed = await f.read(token, week)
    const rows = f.db.all(
      'select * from weekly_snapshots where user_id=? and week_start_date=?',
      id,
      week,
    )
    expect(rows).toHaveLength(none ? 0 : 1)
    if (!none)
      expect(rows[0]).toMatchObject({
        submissionFinalStatus: 'ON_TIME',
        weekTotalTasks: dates.length,
        weekDoneTasks: 1,
      })
    expect(sealed.dailyTasks).toHaveLength(5)
    expect(sealed.participating).toBe(!none)
    if (partial) {
      const url = reports + '/snapshots/' + rows[0].id + '/revisions'
      const input = { reason: '修订周目标', weekGoals: ['修订'], prevRevisionNo: 0 }
      const pre = await f.post(url + '/preview', input, director.token)
      expect(pre.impacts[0].weekTotalTasks).toBe(3)
      expect(pre.after.dailyTasks).toHaveLength(5)
    }
    await f.put(terms, { id: 1, isArchived: true })
  },
)
test.each(['T2', 'T4', 'disabled', 'future'])(
  '%s 切换与关闭板块不能重开已生效的学期和月锁',
  async (mode) => {
    const { f, token } = await ready()
    f.set(start, '08:00')
    const x = await f.submit(token)
    const future = mode === 'future'
    f.set(start, future ? '09:59' : '11:00')
    if (mode === 'T2' || future) await f.post(terms, other)
    else await f.config({ isEnabled: false })
    await f.config({ termId:1,termLockDay: 3, monthLockDay: 3, ...(mode === 'T4' ? { isEnabled: true } : {}) })
    if (mode === 'T2' || future) await f.put(terms, { id: 1, isCurrent: true })
    if (mode === 'disabled') await f.config({ isEnabled: true })
    await f.restart()
    const y = await f.read(token)
    for (const level of ['L1', 'L2'])
      expect(y.locks[level]).toMatchObject({
        source: future ? 'AUTO_OPEN' : 'AUTO_LOCK',
        automaticAt: at(plus(future ? 2 : 0), '10:00'),
      })
    expect((await f.read(token, plus(21))).locks.L2.automaticAt).toBe(at(plus(23), '10:00'))
    const body = { ...plan(x), yearMonth: '2027-01', termGoals: ['更改'], monthGoals: ['调整'] }
    await f.put(base + '/upper-goals', body, token, future ? 200 : 409)
  },
)
test.each(['T7', 'R3', 'permit'])('%s L1/L2 首次建档及补交不随周次漂移', async (mode) => {
  const { f } = await ready()
  const d = await f.student('Owner', { isStudent: false, directorModules: ['career'] })
  f.set(plus(7), '09:30')
  const a = await f.student('New')
  if (mode === 'permit') {
    f.set(plus(7), '10:05')
    await f.post(
      '/locks/career/unlock',
      { termId: 1, weekStart: plus(7), userId: a.id, reason: '补录' },
      d.token,
    )
  }
  const x = await f.read(a.token, plus(7)),
    y = await f.read(a.token, plus(14))
  const body = {
    ...plan(y),
    yearMonth: '2027-01',
    weekStart: plus(14),
    targetUserId: a.id,
    reason: '尝试跨周',
  }
  if (mode === 'R3') expect(await f.put(base + '/upper-goals', body, d.token, 403)).toBe('FORBIDDEN')
  for (const k of ['L1', 'L2']) {
    expect(x.locks[k].source).toBe(mode === 'permit' ? 'ADMIN' : 'FIRST_ENTRY')
    expect(y.locks[k]).toEqual(x.locks[k])
  }
  const nextMonth = await f.read(a.token, plus(21))
  expect(nextMonth.locks.L1).toEqual(x.locks.L1)
  expect(nextMonth.locks.L2.source).toBe('AUTO_OPEN')
  await f.put(base + '/upper-goals', body, a.token)
  await f.submit(a.token, plus(7))
  const z = await f.read(a.token, plus(14))
  expect(z.locks.L1.locked && z.locks.L2.locked).toBe(true)
  await f.put(base + '/upper-goals', { ...body, ...plan(z), termGoals: ['总监修订'] }, d.token)
})
test('T3 学员确认绑定归一化修改及打卡版本', async () => {
  const { f, token } = await ready()
  f.set(start, '08:00')
  const submitted = await f.submit(token)
  await f.toggle(token, submitted)
  const x = await f.read(token),
    body = edit(x)
  body.dailyTasks[0].content = 'first'
  const first = await f.confirmation(path, body, token)
  body.dailyTasks[0].content = 'second'
  const confirmedTaskIds = first.taskIds
  const next = await f.confirmation(path, { ...body, confirmedTaskIds }, token)
  expect(next.confirmationVersion).not.toBe(first.confirmationVersion)
  for (const confirmationVersion of [first.confirmationVersion, 'wrong'])
    await f.confirmation(path, { ...body, confirmedTaskIds, confirmationVersion }, token)
  expect((await f.read(token)).dailyTasks[0]).toEqual(x.dailyTasks[0])
  await f.toggle(token, x, 0, 200, false)
  await f.toggle(token, await f.read(token))
  expect(
    await f.put(
      path,
      { ...body, confirmedTaskIds, confirmationVersion: next.confirmationVersion },
      token,
      409,
    ),
  ).toBe('VERSION_CONFLICT')
  const renewed = edit(await f.read(token))
  renewed.dailyTasks[0].content = 'second'
  const fresh = await f.confirmation(path, renewed, token)
  expect(fresh.confirmationVersion).not.toBe(next.confirmationVersion)
  renewed.dailyTasks[0].content = ' second '
  const changed = await f.put(
    path,
    {
      ...renewed,
      confirmedTaskIds,
      confirmationVersion: fresh.confirmationVersion,
    },
    token,
  )
  expect(changed.dailyTasks[0]).toMatchObject({ content: 'second', isCompleted: false })
})
test.each(['D2', 'twice', 'unknown'])('%s v3 延期后升级，原截止与个人定稿独立', async (mode) => {
  const { f, token } = await ready()
  const late = await f.student('Unsubmitted')
  f.set(start, '08:00')
  const s = await f.submit(token)
  f.set(start, '11:00')
  if (mode === 'twice') await f.config({ applyToCurrentWeek: true, deadlineAt: at(start, '14:00') })
  await f.config({ applyToCurrentWeek: true, deadlineAt: at(start, '17:00') })
  legacy(f.db)
  // Restore the v3 audit shape too: no independent L3 or normal deadline field.
  f.db.run(
    "update audit_logs set detail_json=json_remove(detail_json,'$.currentWeek.normalDeadlineAt','$.currentWeek.weekGoalLockAt') where action='MODULE_CONFIG_UPDATE'",
  )
  expect(f.db.raw.pragma('user_version', { simple: true })).toBe(3)
  if (mode === 'unknown') f.db.run("delete from audit_logs where action='MODULE_CONFIG_UPDATE'")
  const backup = await f.db.backup(f.now)
  expect(backup.verified).toBe(true)
  await f.restart()
  const execution = (await f.get(reports + '/panorama')).execution
  expect(execution).toMatchObject({
    normalDeadlineAt: mode === 'unknown' ? null : at(start, '10:00'),
    extendedDeadlineAt: at(start, '17:00'),
  })
  const a = await f.read(token),
    b = await f.read(late.token)
  expect(a.locks.L3.automaticAt).toBe(s.submission.structureLockAt)
  expect(a.locks.L3.locked).toBe(true)
  expect(b.locks.L3.canEdit).toBe(true)
  expect(b.locks.L3.automaticAt).toBe(at(start, '17:00'))
  expect((await f.submit(late.token)).submission.isLate).toBe(false)
})
test('D3 原版、有效版、修订前后各自保留封周结论', async () => {
  const { f, token, id } = await ready(),
    late = await f.student('Late'),
    absent = await f.student('Absent')
  const d = await f.student('Owner', { isStudent: false, directorModules: ['career'] })
  await f.submit(token)
  f.set(start, '11:00')
  await f.authorize({ termId: 1, userId: late.id, weekStart: start })
  await f.submit(late.token)
  f.set(plus(5))
  const { rows } = await f.get(reports + '/snapshots')
  for (const [userId, status] of [
    [id, 'ON_TIME'],
    [late.id, 'LATE_MAKEUP'],
    [absent.id, 'MISSING'],
  ] as const) {
    const snapshotId = rows.find((r: Row) => r.userId === userId).snapshotId
    const url = reports + '/snapshots/' + snapshotId + '/revisions'
    const before = f.db.one('select * from weekly_snapshots where id=?', snapshotId)!
    const h = await f.get(url, d.token)
    expect(h.original.submission.submissionFinalStatus).toBe(status)
    expect(h.current.submission.submissionFinalStatus).toBe(status)
    expect(JSON.parse(before.detailJson).submission.submissionFinalStatus).toBe(status)
    const body = {
      prevRevisionNo: 0,
      reason: '补充',
      termGoals: ['修订'],
      ...(status === 'MISSING'
        ? {
            monthGoals: ['月'],
            weekGoals: ['周'],
            dailyTasks: Array.from({ length: 5 }, (_, i) => ({ taskDate: plus(i), content: '补交' })),
          }
        : {}),
    }
    const pre = await f.post(url + '/preview', body, d.token)
    const expected = status === 'MISSING' ? 'LATE_MAKEUP' : status
    expect(pre.before.submission.submissionFinalStatus).toBe(status)
    expect(pre.after.submission.submissionFinalStatus).toBe(expected)
    await f.post(url, { ...body, previewVersion: pre.previewVersion, confirmedTaskIds: [] }, d.token)
    const after = await f.get(url, d.token)
    expect(after.original.submission.submissionFinalStatus).toBe(status)
    expect(after.current.submission.submissionFinalStatus).toBe(expected)
    expect(after.versions[0].before.submission.submissionFinalStatus).toBe(status)
    expect(after.versions[0].after.submission.submissionFinalStatus).toBe(expected)
    expect(f.db.one('select * from weekly_snapshots where id=?', snapshotId)).toEqual(before)
  }
})
test('D3 旧快照 JSON 缺结论时从对应列读取，原件字节不变', async () => {
  const { f, token } = await ready()
  await f.submit(token)
  f.set(plus(5))
  await f.read(token)
  const u = await f.student('Historical')
  const { id, ...copy } = f.db.one('select * from weekly_snapshots')!
  const detail = JSON.parse(copy.detailJson)
  detail.submission.submissionFinalStatus = null
  detail.user.id = u.id
  const detailJson = JSON.stringify(detail)
  const snapshotId = f.db.insert('weekly_snapshots', { ...copy, userId: u.id, detailJson })
  const data = await f.get(reports + '/snapshots/' + snapshotId + '/revisions', u.token)
  expect(data.original.submission.submissionFinalStatus).toBe('ON_TIME')
  expect(data.current.submission.submissionFinalStatus).toBe('ON_TIME')
  expect(f.db.one('select detail_json from weekly_snapshots where id=?', snapshotId)?.detailJson).toBe(
    detailJson,
  )
})
test.each([false, true])('T3 宽限跨日移除确认必须绑定版本，全部免考=%s', async (empty) => {
  const { f } = await ready()
  const n = empty ? 4 : 2
  f.set(plus(n), '14:00')
  const a = await f.student('Onboarding')
  const draft = await f.put(path, plan(await f.read(a.token)), a.token)
  f.set(plus(n), '22:01')
  const body = { ...plan(await f.read(a.token)), confirmedTaskIds: [draft.dailyTasks[0].id] }
  const pre = await f.confirmation(path + '/submit', body, a.token, 'POST')
  const changed = {
    ...body,
    weekGoals: [{ clientId: 'g', content: '改动目标' }],
    confirmationVersion: pre.confirmationVersion,
  }
  const again = await f.confirmation(path + '/submit', changed, a.token, 'POST')
  expect(again.confirmationVersion).not.toBe(pre.confirmationVersion)
  const x = await f.post(
    path + '/submit',
    { ...changed, confirmationVersion: again.confirmationVersion },
    a.token,
  )
  expect(x.submission.isExempt).toBe(empty)
  if (!empty) expect(x.total).toBe(2)
})
