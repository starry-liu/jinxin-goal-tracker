import { test, expect } from 'vitest'
import {
  fixture,
  ready,
  admin,
  mod,
  base,
  reports,
  pass,
  plan,
  edit,
  hook,
  plus,
  start,
} from './fixture.js'
import { at } from '../src/server/services/calendar.service.js'
import type { Row } from '../src/server/core.js'

const terms = admin + '/terms',
  path = base + '/week/' + start,
  locks = '/locks/career',
  matrix = reports + '/panorama',
  board = base + '/panorama',
  other = { name: '下一期', startDate: plus(100), endDate: plus(157), isCurrent: true }
const manual = {
  termId: 1,
  weekStart: start,
  levels: ['L3'],
  action: 'LOCKED',
  reason: '集体核验',
  targetScope: 'ALL',
}
async function setup() {
  const x = await ready(),
    { f, id } = x
  const d = await f.student('Director', { isStudent: false, directorModules: ['career'] })
  const single = { ...manual, targetScope: 'USER', targetUserId: id }
  return { ...x, d, single }
}
test('V24-01/02 A13/14 全站排序、旧版本、关闭模块、会话和已入队顺序', async () => {
  const { f, id, token } = await ready()
  const a = await f.student('Second', { directorModules: ['career'] }),
    b = await f.student('Third', { directorModules: ['career'] })
  const get = (t: string) => f.get('/roster', t),
    order = '/roster/order'
  const first = await get(a.token),
    ids = [b.id, id, a.id]
  await f.put(order, { userIds: [id, id, b.id], rosterVersion: first.rosterVersion }, a.token, 400)
  await f.get('/roster', token, 403)
  await f.config({ studentWebhookUrl: hook })
  f.set(start, '09:00')
  await f.get(matrix)
  const pending = () =>
    JSON.parse(
      f.db.one("select payload_json from notification_logs where notify_type='PLAN_REMIND'")!
        .payloadJson,
    ).rows.map((x: Row) => x.userId)
  expect(pending()).toEqual([id, a.id, b.id])
  const body = { rosterVersion: first.rosterVersion, userIds: ids }
  const saved = await f.put(order, body, a.token)
  expect(await f.put(order, body, b.token, 409)).toBe('VERSION_CONFLICT')
  expect(pending()).toEqual([id, a.id, b.id])
  const extract = (list: Row[]) => list.map((x) => x.user?.id ?? x.id ?? x.userId)
  expect(extract((await f.get(matrix)).rows)).toEqual(ids)
  expect(extract((await f.get(reports + '/summary')).rows)).toEqual(ids)
  const sw = async (q = '') => extract((await f.get(board + '?userId=' + id + q, a.token)).switcher)
  expect(await sw()).toEqual(ids)
  expect((await sw('&order=WARNING'))[0]).toBe(a.id)
  expect(await sw()).toEqual(ids)
  expect(await f.get(reports + '/export.csv')).toMatch(/Third[\s\S]*Alice[\s\S]*Second/)
  f.set(start, '10:00')
  await f.get(matrix)
  expect(
    JSON.parse(
      f.db.one("select payload_json from notification_logs where notify_type='PLAN_DEADLINE'")!
        .payloadJson,
    ).rows.map((x: Row) => x.userId),
  ).toEqual(ids)
  f.set(plus(5))
  expect(extract((await f.get(reports + '/snapshots')).rows)).toEqual(ids)
  const c = await f.student('Fourth')
  await f.put(order, { ...body, rosterVersion: saved.rosterVersion }, f.token, 409)
  const previous = await get(a.token)
  for (const status of ['DISABLED', 'ACTIVE', 'ACTIVE'])
    await f.patch(admin + '/users/' + id, { status })
  await f.put(order, { userIds: [...ids, c.id], rosterVersion: previous.rosterVersion }, b.token, 409)
  const current = await get(f.token)
  expect(extract(current.students)).toEqual([b.id, a.id, c.id, id])
  await f.put(order, { userIds: [...ids, c.id], rosterVersion: current.rosterVersion })
  await f.config({ isEnabled: false })
  await f.get('/roster', a.token, 403)
  await f.post(locks, manual, b.token, 403)
})
test('V24-10/11 A12/13 教练互斥转换、全板块只读、专板专管、旧会话失效', async () => {
  const { f, d, id, token } = await setup()
  await f.config({ isEnabled: true }, admin + '/modules/family')
  await f.config({ studentWebhookUrl: hook })
  const a = await f.student('Both', { directorModules: ['career'] })
  const url = admin + '/users/' + a.id
  f.set(start, '09:00')
  const oldStudent = await f.login('Both', pass + '!')
  const pre = await f.patch(url, { isCoach: true, previewOnly: true })
  expect(pre.removedRoles).toEqual(['STUDENT', 'career'])
  await f.patch(url, { isCoach: true }, f.token, 409)
  await f.patch(url, { isCoach: true, roleVersion: pre.roleVersion, confirmRoleChange: true })
  await f.get(matrix, oldStudent, 401)
  const t = await f.login('Both', pass + '!')
  expect((await f.get('/auth/bootstrap', t)).currentUser.isCoach).toBe(true)
  expect(
    f.db.all('select * from participation_periods where user_id=? and ends_at is null', a.id),
  ).toHaveLength(0)
  expect((await f.get(matrix, t)).rows).toHaveLength(1)
  for (const p of [
    board + '?userId=' + id,
    '/workbench/family/panorama?userId=' + id,
    reports + '/summary',
    reports + '/export.csv',
  ])
    await f.get(p, t)
  for (const p of [admin + '/users', '/roster']) await f.get(p, t, 403)
  for (const p of [locks, locks + '/unlock', path + '/submit']) await f.post(p, {}, t, 403)
  await f.put(mod + '/directors', { userIds: [a.id] }, f.token, 400)
  await f.patch(url, { isStudent: true }, f.token, 400)
  await f.post('/locks/family', manual, d.token, 403)
  await f.post(locks, manual, token, 403)
  await f.post(admin + '/submissions/unlock', {}, f.token, 403)
  await f.post(locks, manual, f.token, 403)
  await f.patch(url, { isCoach: false, isStudent: true })
  await f.get(matrix, t, 401)
  expect(
    f.db.all('select * from participation_periods where user_id=? and ends_at is null', a.id),
  ).toHaveLength(2)
  const old = await f.login('admin', pass),
    oldDirector = await f.login('Director', pass + '!')
  await f.put(mod + '/directors', { userIds: [1] })
  await f.get(matrix, old, 401)
  const fresh = await f.login('admin', pass)
  await f.post(locks + '/preview', manual, fresh)
  await f.post('/locks/family/preview', manual, fresh, 403)
  await f.post(locks, manual, oldDirector, 401)
})
test.each([false, true])('V24-03/04 A01/02 远期计划保留但不启动考核 submit=%s', async (submit) => {
  const { f, token, id } = await ready()
  await f.student('Other')
  f.set(start, '08:00')
  const week = plus(49),
    p = base + '/week/' + week
  const x = await f.put(p, { termId: 1, revision: 0, weekGoals: ['提前安排'] }, token)
  expect(x.isFuture).toBe(true)
  if (submit) {
    const y = await f.submit(token, week)
    await f.toggle(token, y, 0, 400).then((code) => expect(code).toBe('FUTURE_TASK_FORBIDDEN'))
    const body = edit(y)
    body.dailyTasks[0].content = '远期修订'
    await f.put(p, body, token)
    expect(await f.put(p, { ...edit(await f.read(token, week)), dailyTasks: [] }, token, 400)).toBe(
      'PLAN_INCOMPLETE',
    )
  }
  const sw = await f.post(terms, other)
  expect(sw.affected.map((a: Row) => a.weekStartDate)).toEqual([start])
  f.set(plus(5))
  await f.put(terms, { id: 1, isArchived: true })
  f.set(plus(56))
  await f.restart()
  expect(
    f.db.all('select * from weekly_snapshots where term_id=1 and week_start_date=?', week),
  ).toEqual([])
  expect(
    f.db.all('select * from processed_events where event_key like ?', '1|career|' + week + '%'),
  ).toEqual([])
  const kept = await f.get(board + '?termId=1&userId=' + id, token)
  expect(kept.weeks[7].weekGoals).toHaveLength(1)
  expect(kept.weeks[7].submission.submittedAt != null).toBe(submit)
})
test('A03 计划改变试算版本，第七八九周3/5/3，精确覆盖清除及上限', async () => {
  const { f, token } = await ready(),
    body = { activeWeekdays: [1, 2, 3] }
  const pre = await f.post(mod + '/preview', body)
  await f.put(base + '/week/' + plus(49), { termId: 1, revision: 0, weekGoals: ['保留'] }, token)
  expect(await f.put(mod, { ...body, previewVersion: pre.previewVersion }, f.token, 409)).toBe(
    'VERSION_CONFLICT',
  )
  const next = await f.post(mod + '/preview', body)
  expect(next.retained).toContainEqual(
    expect.objectContaining({ weekStart: plus(49), reason: 'HAS_PLAN', affectedCount: 1 }),
  )
  await f.config(body)
  expect((await f.get(board, token)).weeks.slice(6, 9).map((x: Row) => x.rule.dates.length)).toEqual([
    3, 5, 3,
  ])
  for (const invalid of [
    { termLockWeekNo: 13 },
    { weekGoalLockTime: '11:00' },
    { monthLockDay: 8 },
    { termId: 1, monthLockOverrides: { '2026-12': null } },
  ])
    await f.post(mod + '/preview', invalid, f.token, 400)
  const value = at(plus(22))
  await f.config({
    termId: 1,
    monthLockOverrides: { '2027-02': value },
    monthLockWeekNo: 9,
    termLockAt: at(plus(10)),
  })
  expect((await f.read(token, plus(21))).locks.L2.automaticAt).toBe(value)
  await f.config({ termId: 1, monthLockOverrides: { '2027-02': null } })
  const x = await f.read(token, plus(21))
  expect(x.locks.L2.automaticAt).toBe(at(plus(42), '10:00'))
  expect(x.locks.L1.automaticAt).toBe(at(plus(10)))
})
test('V24-05/06/12 A05/15 月中开学，四层锁定毫秒边界、首次建档与封周', async () => {
  const f = await fixture()
  await f.init()
  await f.config({ termLockTime: '07:00', monthLockTime: '08:00', weekGoalLockTime: '09:00' })
  const a = await f.student()
  await f.term(plus(7))
  const ws = (await f.get(board, a.token)).weeks
  expect(ws.slice(0, 3).map((w: Row) => [w.weekNo, w.monthWeekNo, w.monthWeekIndex])).toEqual([
    [1, 3, 1],
    [2, 4, 2],
    [3, 1, 1],
  ])
  const x = await f.submit(a.token, plus(7))
  for (const [i, k] of ['L1', 'L2', 'L3', 'L4'].entries()) {
    const t = at(plus(7), ('0' + (7 + i)).slice(-2) + ':00')
    expect(x.locks[k].automaticAt).toBe(t)
    for (const delta of [-1, 0, 1]) {
      f.advance(t + delta - f.now)
      expect((await f.read(a.token, plus(7))).locks[k].canEdit).toBe(delta < 0)
    }
  }
  let y = await f.read(a.token, plus(7))
  await f.toggle(a.token, y)
  y = await f.read(a.token, plus(7))
  await f.toggle(a.token, y, 0, 200, false)
  f.set(plus(12))
  await f.toggle(a.token, await f.read(a.token, plus(7)), 0, 409)
  f.set(plus(14), '09:30')
  const b = await f.student('LateJoin')
  const joined = await f.read(b.token, plus(14))
  expect(joined.locks.L3.source).toBe('FIRST_ENTRY')
  expect((await f.submit(b.token, plus(14))).submission.isLate).toBe(false)
  expect((await f.read(b.token, plus(14))).locks.L1.locked).toBe(true)
})
test('V24-07 A06/07 手动锁、个人覆盖、到期恢复、全员冲突、普通开放不授权补交', async () => {
  const { f, d, single, token, id } = await setup()
  for (const targetUserId of [null, 0, '', undefined])
    await f.post(locks, { ...single, targetUserId }, d.token, 400)
  const lock = (data: Row) => f.post(locks, { ...single, ...data }, d.token)
  await lock({})
  await lock({ action: 'UNLOCKED', durationHours: 12 })
  const pre = await f.post(locks + '/preview', manual, d.token)
  expect(pre.exceptions[0].id).toBe(id)
  await f.post(locks, manual, d.token, 409)
  await f.post(locks, { ...manual, previewVersion: pre.previewVersion }, d.token)
  await f.restart()
  f.advance(43200000 - 1)
  expect((await f.read(token)).locks.L3.canEdit).toBe(true)
  f.advance(1)
  expect((await f.read(token)).locks.L3.source).toBe('MANUAL_LOCK')
  await lock({ action: 'UNLOCKED', durationHours: 24 })
  await lock({})
  expect((await f.read(token)).locks.L3.source).toBe('MANUAL_LOCK')
  await lock({ action: 'DEFAULT' })
  expect((await f.read(token)).locks.L3.canEdit).toBe(false)
  await lock({ action: 'UNLOCKED', durationHours: null, levels: ['L3', 'L4'] })
  f.set(start, '11:00')
  await lock({ action: 'UNLOCKED', durationHours: null, levels: ['L1'] })
  expect(await f.submit(token, start, {}, 409)).toBe('PLAN_LOCKED')
  expect((await f.read(token)).permissions.canSubmitWeek).toBe(false)
  f.set(plus(5))
  expect((await f.read(token)).locks.L3.source).toBe('READ_ONLY')
  await f.post(locks, single, d.token, 409)
})
test('V24-08 A08/A09 分层变更、确认清单、并发打卡、调序及代交', async () => {
  const { f, token, d, id, single } = await setup()
  const b = await f.student('Missing')
  f.set(start, '08:00')
  const x = await f.submit(token)
  await f.toggle(token, x)
  await f.post(locks, single, d.token)
  const body = edit(await f.read(token))
  body.dailyTasks[1].content = '改行动'
  await f.put(path, body, token)
  await f.post(locks, { ...single, action: 'DEFAULT' }, d.token)
  await f.post(locks, { ...single, levels: ['L4'] }, d.token)
  const y = await f.read(token)
  expect(
    await f.put(
      path,
      { ...edit(y), weekGoals: ['替换'], confirmedTaskIds: [y.dailyTasks[0].id] },
      token,
      409,
    ),
  ).toBe('PLAN_LOCKED')
  expect((await f.read(token)).dailyTasks[0].isCompleted).toBe(true)
  f.set(start, '11:00')
  const before = await f.read(token)
  await f.toggle(d.token, before, 0, 403)
  const change = { ...edit(before), targetUserId: id, reason: '更正' }
  change.dailyTasks[0].content = '修订'
  const preview = async (payload: Row) => {
    const r = await f.app.inject({
      method: 'PUT',
      url: '/api/v1' + path,
      headers: { authorization: 'Bearer ' + (await f.login('Director', pass + '!')) },
      payload,
    })
    expect(r.json().code).toBe('TASK_CHANGE_CONFIRMATION_REQUIRED')
    return r.json().data
  }
  const first = await preview(change)
  expect(first.details[0].completedAt).toBeTruthy()
  await f.toggle(token, before, 0, 200, false)
  expect(
    await f.put(
      path,
      { ...change, confirmationVersion: first.confirmationVersion, confirmedTaskIds: first.taskIds },
      d.token,
      409,
    ),
  ).toBe('VERSION_CONFLICT')
  await f.toggle(token, await f.read(token))
  const cur = await f.read(token)
  const reorder = edit(cur)
  reorder.dailyTasks.reverse()
  const ordered = await f.put(path, { ...reorder, targetUserId: id, reason: '排序' }, d.token)
  expect(ordered.dailyTasks.at(-1).completedAt).toBe(cur.dailyTasks[0].completedAt)
  const next = { ...edit(ordered), targetUserId: id, reason: '更正' }
  next.dailyTasks.at(-1)!.content = '修订'
  const confirmation = await preview(next)
  const result = await f.put(
    path,
    {
      ...next,
      confirmationVersion: confirmation.confirmationVersion,
      confirmedTaskIds: confirmation.taskIds,
    },
    d.token,
  )
  expect(result.submission.submittedAt).toBe(before.submission.submittedAt)
  expect(result.dailyTasks.at(-1)).toMatchObject({
    id: before.dailyTasks[0].id,
    isCompleted: false,
    content: '修订',
  })
  const behalf = { ...plan(await f.read(b.token)), targetUserId: b.id, reason: '协助补录' }
  await f.post(path + '/submit', behalf, d.token, 403)
  const recorded = await f.put(path, { ...behalf, saveUpper: true }, d.token)
  expect(recorded.submitted).toBe(false)
  const late = await f.post(
    path + '/submit',
    {
      ...edit(recorded),
      termGoalsVersion: recorded.termGoalsVersion,
      monthGoalsVersion: recorded.monthGoalsVersion,
      targetUserId: b.id,
      reason: '补录确认',
      confirmSubmit: true,
    },
    d.token,
  )
  expect(late.submission.isLate).toBe(true)
  await f.toggle(b.token, late)
  expect(
    f.db.one("select operator_id from audit_logs where action='DIRECTOR_SUBMIT'")?.operatorId,
  ).toBe(d.id)
})
test('A02 空周单不启动考核，回切前列出受影响的草稿行动', async () => {
  const { f, token } = await ready()
  const w = plus(14)
  const draft = await f.put(base + '/week/' + w, plan(await f.read(token, w)), token)
  f.set(plus(5))
  await f.put(
    base + '/week/' + plus(7),
    { termId: 1, revision: 0, weekGoals: [], dailyTasks: [] },
    token,
  )
  const sw = await f.post(terms, other)
  expect(sw.affected).toHaveLength(0)
  f.set(plus(15), '09:00')
  const info = await f.put(terms, { id: 1, isCurrent: true, previewOnly: true })
  expect(info.affectedTasks.map((r: Row) => r.id)).toEqual([draft.dailyTasks[0].id])
  await f.put(terms, { id: 1, isCurrent: true })
  const after = await f.read(token, w)
  expect(after.dailyTasks).toHaveLength(5)
  expect(after.participation.requiredDates).not.toContain(w)
  expect((await f.read(token, plus(7))).participating).toBe(false)
  expect(f.db.all('select * from weekly_snapshots where week_start_date=?', plus(7))).toHaveLength(0)
})
test('A05 周末、首周无执行日及转学员，首次建档有效至提交', async () => {
  const { f } = await ready()
  const x = await f.student('Convert', { isStudent: false })
  f.set(plus(4), '22:00')
  const late = await f.student('Late')
  expect((await f.read(late.token)).participating).toBe(false)
  f.set(plus(5), '08:00')
  const weekend = await f.student('Weekend')
  await f.patch(admin + '/users/' + x.id, { isStudent: true })
  for (const token of [late.token, weekend.token, await f.login('Convert', pass + '!')]) {
    const y = await f.read(token, plus(7))
    expect(y.locks.L1.source).toBe('FIRST_ENTRY')
    const p = plan(y)
    await f.put(base + '/upper-goals', { ...p, yearMonth: '2027-01' }, token)
    expect((await f.submit(token, plus(7))).locks.L1.canEdit).toBe(false)
  }
})
test('V24-05/07 A06/A07 完整锁定草稿可原样提交，普通开放不延长个人截止', async () => {
  const { f, d, id, token, single } = await setup()
  const x = await f.put(path, { ...plan(await f.read(token)), saveUpper: true }, token)
  const all = { ...manual, levels: ['L3', 'L4'] }
  const pre = await f.post(locks + '/preview', all, d.token)
  await f.student('More')
  await f.post(locks, { ...all, previewVersion: pre.previewVersion }, d.token, 409)
  await f.post(locks, { ...single, levels: all.levels }, d.token)
  const frozen = await f.read(token)
  expect(frozen.permissions.canSubmitWeek).toBe(true)
  const submitted = await f.post(
    path + '/submit',
    { ...edit(x), termGoalsVersion: x.termGoalsVersion, monthGoalsVersion: x.monthGoalsVersion },
    token,
  )
  expect(submitted.submission.isLate).toBe(false)
  f.set(start, '11:00')
  await f.post(locks, { ...single, levels: ['L4'], action: 'UNLOCKED', durationHours: 12 }, d.token)
  const open = await f.read(token)
  expect(open.locks.L3.locked).toBe(true)
  expect(open.locks.L4.canEdit).toBe(true)
  const change = edit(open)
  change.dailyTasks[0].content = '调整'
  expect((await f.put(path, change, token)).submission.submittedAt).toBe(
    submitted.submission.submittedAt,
  )
  expect((await f.get(locks + '?termId=1&targetUserId=' + id, token))[0].level).toBe('L4')
  await f.config({ termLockWeekNo: 2, monthLockWeekNo: 2 })
  expect((await f.read(token)).locks.L1.automaticAt).toBe(at(start, '10:00'))
  expect((await f.read(token)).locks.L2.locked).toBe(true)
})
test('A12/A15 单周月精确月锁、无总监提示、跨板块和未参与写入限制', async () => {
  const f = await fixture()
  await f.init()
  await f.config({ monthLockWeekNo: 4 })
  await f.term(plus(14), plus(27))
  expect((await f.get(matrix)).execution.missingDirector).toBe(true)
  const d = await f.student('Manager', { isStudent: false, directorModules: ['career'] })
  f.set(plus(18), '22:01')
  const a = await f.student('NoDays')
  const w = await f.read(a.token, plus(14))
  expect(w.locks.L2.automaticAt).toBe(at(plus(14), '10:00'))
  const b = { ...manual, targetScope: 'USER', targetUserId: a.id, weekStart: plus(14) }
  expect(await f.post(locks, b, d.token, 409)).toBe('NOT_PARTICIPATING')
  expect(await f.submit(a.token, plus(14), {}, 409)).toBe('NOT_PARTICIPATING')
  await f.config({ isEnabled: true }, admin + '/modules/family')
  await f.put(
    '/workbench/family/week/' + plus(21),
    { termId: 1, revision: 0, targetUserId: a.id },
    d.token,
    403,
  )
})
