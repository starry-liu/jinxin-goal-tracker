import { expect, test } from 'vitest'
import { ready, fixture, base, pass, start, plus, hook } from './fixture'
import { at, schedule } from '../src/server/services/calendar.service'
import { rewindV6 } from './legacy'
import type { Row } from '../src/server/core'
type F = Awaited<ReturnType<typeof fixture>>
const terms = '/admin/terms',
  boot = '/auth/bootstrap',
  accounts = '/admin/accounts',
  first = terms + '/1/members',
  second = terms + '/2/members'
const course = { name: 'TP118', startDate: start, endDate: plus(27), isConfirmed: true }
async function change(f: F, b: Row, path = first) {
  const { previewVersion } = await f.post(path + '/preview', b)
  return f.put(path, { ...b, previewVersion })
}

test('v6 真实参与、打卡、成果、伙伴、复盘、通知及封存原件逐行不变，历史班只采信本班证据', async () => {
  const { f, token, id } = await ready()
  const d = await f.student('Director', { directorModules: ['career'] })
  const coach = await f.student('Coach', { isCoach: true })
  const inactive = await f.student('Disabled')
  await f.put(terms, { id: 1, name: 'TP117' })
  await f.config({ studentWebhookUrl: hook, dailyWarnLeadMinutes: 37 })
  await f.put('/admin/modules/career/prompts', { goalPrompt: '旧提示' })
  const p = await f.post('/partner-pairs', { inviteeId: d.id }, token)
  await f.patch('/partner-pairs/' + p.id, { action: 'ACCEPT', revision: 1 }, d.token)
  await f.post('/support-requests', { supporterId: d.id, needText: '交流' }, token)
  f.set(start, '08:00')
  const sub = await f.submit(token)
  await f.toggle(token, sub)
  await f.put(
    base + '/outcomes',
    {
      goalLevel: 'L1',
      periodKey: '',
      goalId: sub.termGoals[0].id,
      revision: 0,
      outcomeStatus: 'PARTIAL',
    },
    token,
  )
  await f.put(base + '/week/' + start + '/reflection', { summary: '已开始' }, token)
  f.set(plus(5))
  await f.read(token)
  await f.post(terms, {
    ...course,
    isConfirmed: false,
    name: 'TP116',
    startDate: plus(-28),
    endDate: plus(-1),
  })
  const db = f.db
  const origin = db.one('select starts_at from participation_periods where user_id=?', id)!.startsAt
  rewindV6(db)
  db.update(
    'terms',
    { isConfirmed: true, isArchived: true, activatedAt: origin - 28 * 86400000 },
    'id=2',
  )
  db.update('users', { status: 'DISABLED', disabledAt: f.now }, 'id=?', inactive.id)
  for (const [userId, days] of [
    [id, 0],
    [coach.id, 14],
  ])
    db.insert('participation_periods', {
      termId: 2,
      userId,
      moduleCode: 'career',
      startsAt: origin - 28 * 86400000,
      endsAt: origin - days * 86400000 + 2 * 86400000,
    })
  const archived = db.one("select * from module_configs where module_code='career'")!
  const row = schedule({ ...archived, activeWeekdays: JSON.parse(archived.activeWeekdays) }, plus(-28))
  db.insert('week_rules', { termId: 2, moduleCode: 'career', ...row, sealedAt: row.weekLockAt })
  const tables = [
    'users',
    'terms',
    'module_configs',
    'module_directors',
    'module_prompts',
    'participation_periods',
    'week_rules',
    'week_submissions',
    'term_goals',
    'month_goals',
    'daily_tasks',
    'weekly_snapshots',
    'weekly_reflections',
    'goal_outcomes',
    'partner_pairs',
    'support_requests',
    'notification_logs',
    'period_lock_rules',
    'lock_overrides',
  ]
  const dump = () => tables.map((t) => f.db.raw.prepare('select * from ' + t).all())
  const before = dump()
  for (const t of ['notification_logs', 'goal_outcomes', 'weekly_snapshots'])
    expect(db.one('select count(*) n from ' + t)!.n).toBeGreaterThan(0)
  expect(db.raw.pragma('user_version', { simple: true })).toBe(6)
  let events: unknown
  for (let i = 0; i < 2; i++) {
    await f.restart()
    expect(f.db.raw.pragma('user_version', { simple: true })).toBe(7)
    expect(f.db.raw.pragma('integrity_check', { simple: true })).toBe('ok')
    expect(f.db.raw.pragma('foreign_key_check')).toEqual([])
    expect(dump()).toEqual(before)
    const migrated = [
      'term_members',
      'term_member_events',
      'term_module_configs',
      'term_module_directors',
      'term_module_prompts',
      'migration_issues',
    ].map((x) => f.db.all('select * from ' + x))
    events ??= migrated
    expect(migrated).toEqual(events)
  }
  const people = await f.get(first)
  expect(people.map((x: Row) => x.userId)).not.toContain(1)
  expect(people.find((x: Row) => x.userId === id)).toMatchObject({ joinedAt: origin, isStudent: true })
  expect(people.find((x: Row) => x.userId === d.id).directorModules).toEqual(['career'])
  expect(people.find((x: Row) => x.userId === coach.id).isCoach).toBe(true)
  const hist = await f.get(second)
  expect(hist).toHaveLength(2)
  expect(hist.find((x: Row) => x.userId === id)).toMatchObject({
    memberStatus: 'GRADUATED',
    directorModules: [],
  })
  expect(hist.find((x: Row) => x.userId === coach.id)).toMatchObject({
    isStudent: true,
    isCoach: false,
    memberStatus: 'EXITED',
  })
  const cfg = (t: number) =>
    f.db.one("select * from term_module_configs where term_id=? and module_code='career'", t)
  expect(cfg(1)).toMatchObject({ studentWebhookUrl: hook, dailyWarnLeadMinutes: 37 })
  expect(cfg(2)).toMatchObject({
    studentWebhookUrl: '',
    configSource: 'WEEK_RULE',
    dailyWarnLeadMinutes: 37,
  })
  expect((await f.get(terms + '/1/modules/career/prompts')).goalPrompt).toBe('旧提示')
  expect((await f.get('/admin/migration-issues')).map((x: Row) => x.issueCode)).toEqual(
    expect.arrayContaining(['UNKNOWN_SUPERVISORS', 'OPEN_PERIOD_CONFLICT']),
  )
})

test('空班、模板与开班检查，预览绑定班级及实际名单，不复制机器人或成员', async () => {
  const { f, id, token } = await ready()
  const cfg = terms + '/1/modules/career',
    copy = terms + '/2/modules/career'
  await f.config({ planDeadlineTime: '11:00', studentWebhookUrl: hook })
  await f.put(cfg + '/prompts', { goalPrompt: 'TP117 目标' })
  await f.put(terms + '/1/features', { revision: 1, momentsEnabled: false, themeKey: 'TEAL' })
  const create = { ...course, templateTermId: 1 }
  const preview = await f.post(terms, { ...create, previewOnly: true })
  f.advance(100)
  await f.post(terms, { ...create, previewVersion: preview.previewVersion })
  expect(await f.get(second)).toEqual([])
  expect(await f.get(copy)).toMatchObject({ planDeadlineTime: '11:00', studentWebhookConfigured: false })
  expect(await f.get(terms + '/2/features')).toMatchObject({ momentsEnabled: false, themeKey: 'TEAL' })
  expect(await f.get(copy + '/prompts')).toMatchObject({ goalPrompt: 'TP117 目标' })
  await f.put(copy + '/prompts', { goalPrompt: 'TP118 目标' })
  expect((await f.get(cfg + '/prompts')).goalPrompt).toBe('TP117 目标')
  const settings = { planDeadlineTime: '12:00' }
  const wrong = await f.post(cfg + '/preview', settings)
  await f.put(copy, { ...settings, previewVersion: wrong.previewVersion }, undefined, 409)
  await f.config(settings, copy)
  expect((await f.get(cfg)).planDeadlineTime).toBe('11:00')
  await f.post(terms, { ...course, name: '空白' })
  expect(await f.get(terms + '/3/modules/career')).toMatchObject({
    planDeadlineTime: '10:00',
    studentWebhookConfigured: false,
  })
  const activate = { id: 2, isCurrent: true }
  const old = await f.put(terms, { ...activate, previewOnly: true })
  const b = await f.student('New', { termId: 2 })
  await f.put(terms, { ...activate, previewVersion: old.previewVersion }, undefined, 409)
  const next = await f.put(terms, { ...activate, previewOnly: true })
  expect(next.readiness).toMatchObject({
    studentCount: 1,
    hasManifesto: false,
    enabledModules: [{ directorIds: [], studentWebhookConfigured: false }],
  })
  f.advance(1)
  await f.put(terms, { ...activate, previewVersion: next.previewVersion })
  expect(f.db.all('select user_id from participation_periods where term_id=2')).toEqual([
    { userId: b.id },
  ])
  expect((await f.get(boot, token)).availableTerms.map((t: Row) => t.id)).toEqual([1])
  await f.get(base + '?termId=2', token, 403)
  expect((await f.get(accounts)).find((x: Row) => x.id === id).memberships).toHaveLength(1)
})

test('同一账号分班身份独立，教练互斥，管理员兼任班内角色不自动进入考核', async () => {
  const { f, id, token } = await ready()
  await f.post(terms, course)
  await change(f, { userId: id, directorModules: ['career'] })
  await f.post(second, {
    members: [
      { userId: id, isCoach: true },
      { userId: 1, isCoach: true },
    ],
  })
  expect((await f.get(boot, token)).termAccess).toMatchObject({
    isStudent: true,
    isCoach: false,
    enabledDirectorModules: ['career'],
  })
  await f.submit(token)
  await f.put(terms, { id: 2, isCurrent: true })
  expect((await f.get(boot + '?termId=1', token)).termAccess).toMatchObject({
    isStudent: true,
    isReadOnly: true,
  })
  expect((await f.get(boot, token)).user).toMatchObject({
    isStudent: false,
    isCoach: true,
    directorModules: [],
  })
  expect((await f.get(boot)).user).toMatchObject({ isAdmin: true, isCoach: true, isStudent: false })
  await f.put(
    base + '/week/' + start + '/goals',
    { termId: 2, revision: 0, weekGoals: ['越权'] },
    token,
    403,
  )
  expect(f.db.all('select * from participation_periods where term_id=2')).toEqual([])
  await f.post(second + '/preview', { userId: id, isCoach: true, isStudent: true }, undefined, 400)
  expect(() =>
    f.db.insert('term_module_directors', {
      termId: 2,
      userId: id,
      moduleCode: 'career',
      createdAt: f.now,
    }),
  ).toThrow()
  expect(() =>
    f.db.run('update term_members set is_student=0,is_coach=1 where term_id=1 and user_id=?', id),
  ).toThrow()
})

test('退班收权、开历史只读、重新入班与毕业，启停账号不自动恢复关系', async () => {
  const { f, id, token } = await ready()
  const period = () =>
    f.db.all('select * from participation_periods where term_id=1 and user_id=? order by id', id)
  f.advance(1000)
  const exit = { userId: id, memberStatus: 'EXITED' }
  const prev = await f.post(first + '/preview', exit)
  expect(prev.impact.periods).toHaveLength(1)
  expect(prev.impact.weeks.length).toBeGreaterThan(0)
  await f.put(first, { ...exit, previewVersion: prev.previewVersion })
  await f.put(first, { ...exit, previewVersion: prev.previewVersion }, undefined, 409)
  expect(period()[0].endsAt).toBe(f.now)
  expect((await f.get(boot, token)).availableTerms).toEqual([])
  await f.get(base + '?termId=1', token, 403)
  await f.patch(accounts + '/' + id, { status: 'DISABLED' })
  await f.get(boot, token, 403)
  await f.patch(accounts + '/' + id, { status: 'ACTIVE' })
  const t = await f.login('Alice', pass + '!')
  expect(period()).toHaveLength(1)
  expect((await f.get(boot, t)).termAccess.canAccess).toBe(false)
  await change(f, { userId: id, allowExitedHistory: true })
  expect((await f.get(boot, t)).termAccess.isReadOnly).toBe(true)
  expect((await f.read(t)).permissions.canSubmitWeek).toBe(false)
  await f.put(
    base + '/week/' + start + '/goals',
    { termId: 1, revision: 0, weekGoals: ['越权'] },
    t,
    403,
  )
  f.advance(1000)
  await change(f, { userId: id, memberStatus: 'ACTIVE' })
  expect(period()).toHaveLength(2)
  expect(period()[1]).toMatchObject({ startsAt: f.now, endsAt: null })
  f.advance(1000)
  await change(f, { userId: id, memberStatus: 'GRADUATED' })
  expect((await f.get(boot, t)).termAccess).toMatchObject({
    memberStatus: 'GRADUATED',
    isReadOnly: true,
  })
  await f.read(t)
  await f.put('/growth-vision', { revision: 0, content: '禁止' }, t, 403)
  expect((await f.get(first + '/' + id + '/events')).map((x: Row) => x.action)).toContain('REJOIN')
})

test('班内排序独立，同一批学员不能跨班复用排序版本', async () => {
  const { f, id } = await ready(),
    b = await f.student('New')
  await f.post(terms, course)
  await f.post(second, { userIds: [id, b.id] })
  const x = await f.get('/roster?termId=1'),
    y = await f.get('/roster?termId=2')
  const update = { termId: 2, userIds: [b.id, id] }
  await f.put('/roster/order', { ...update, rosterVersion: x.rosterVersion }, undefined, 409)
  await f.put('/roster/order', { ...update, rosterVersion: y.rosterVersion })
  expect((await f.get('/roster?termId=2')).students.map((s: Row) => s.id)).toEqual([b.id, id])
  expect(await f.get('/roster?termId=1')).toEqual(x)
})

test('无活跃班、未入班账号安全空态，创建账号不隐式入班', async () => {
  const f = await fixture()
  await f.init()
  expect(await f.get(boot)).toMatchObject({ activeTerm: null, selectedTermId: null, modules: [] })
  const a = await f.post(accounts, { username: 'New', displayName: '新账号', password: pass })
  const another = await f.post('/admin/users', {
    username: 'other',
    displayName: '未入班',
    password: pass,
  })
  expect(another.isStudent).toBe(false)
  const t = (
    await f.post(
      '/auth/change-password',
      { oldPassword: pass, newPassword: pass + '!' },
      await f.login('New', pass),
    )
  ).token
  await f.term()
  expect(await f.get(boot, t)).toMatchObject({
    activeTerm: null,
    availableTerms: [],
    modules: [],
    user: { isStudent: false, isCoach: false, directorModules: [] },
  })
  expect(f.db.all('select * from term_members where user_id=?', a.id)).toEqual([])
  await f.post('/auth/logout', {}, t)
})

test('同批成员校验原子性与伙伴/支持预览，名单发生变化必须重新试算', async () => {
  const { f, id, token } = await ready()
  const b = await f.student('Buddy')
  const exit = { userId: id, memberStatus: 'EXITED' }
  const before = await f.post(first + '/preview', exit)
  const invitation = await f.post('/partner-pairs', { inviteeId: b.id }, token)
  await f.patch('/partner-pairs/' + invitation.id, { action: 'ACCEPT', revision: 1 }, b.token)
  await f.post('/support-requests', { supporterId: b.id, needText: '仅双方可见' }, token)
  const next = await f.post(first + '/preview', exit)
  expect(next.impact.pairs).toHaveLength(1)
  expect(next.impact.support).toHaveLength(1)
  expect(JSON.stringify(next)).not.toContain('仅双方可见')
  await f.put(first, { ...exit, previewVersion: before.previewVersion }, undefined, 409)
  await f.post(
    first,
    { members: [exit, { userId: b.id, isCoach: true, directorModules: ['career'] }] },
    undefined,
    400,
  )
  expect((await f.get(first)).every((x: Row) => x.memberStatus === 'ACTIVE')).toBe(true)
  f.advance(100)
  await f.patch(first + '/' + id, { memberStatus: 'EXITED', previewVersion: next.previewVersion })
  expect(f.db.one('select status from partner_pairs')!.status).toBe('ENDED')
  expect(f.db.one('select status from support_requests')!.status).toBe('PENDING')
})

test('切班保持原班周单及原规则补封，新班不承接旧班待发消息', async () => {
  const { f, token } = await ready()
  await f.config({ studentWebhookUrl: hook })
  await f.student('Unsubmitted')
  await f.submit(token)
  f.set(start, '09:00')
  await f.get(first)
  expect(f.db.all("select * from notification_logs where status='PENDING'").length).toBeGreaterThan(0)
  const p = await f.post(terms, { ...course, isCurrent: true, previewOnly: true })
  expect(p.readiness.oldUnsealedWeeks).toHaveLength(1)
  await f.post(terms, { ...course, isCurrent: true, previewVersion: p.previewVersion })
  expect(f.db.all("select * from notification_logs where status='PENDING'")).toHaveLength(0)
  f.set(plus(5))
  await f.restart()
  await f.get(first)
  expect(f.db.all('select * from weekly_snapshots where term_id=1')).toHaveLength(2)
  expect(f.db.all('select * from weekly_snapshots where term_id=2')).toHaveLength(0)
  await f.scheduler.queue.drain()
  expect(f.db.all('select * from notification_attempts')).toHaveLength(0)
})

const activate = { id: 2, isCurrent: true },
  archive = { id: 1, isArchived: true }
async function pendingClass() {
  const f = await fixture()
  await f.init()
  await f.post(terms, course)
  const a = await f.student('Waiting', { termId: 2 })
  return { f, ...a }
}
test.each([
  ['减少执行日', [1, 2, 3, 4], '12:00', 0],
  ['新增周六', [1, 2, 3, 4, 5, 6], '22:00', 1],
] as const)('Q1 %s仍保留已开放首周，预览参与与封成绩一致', async (_, activeWeekdays, time, exempt) => {
  const { f, token } = await pendingClass()
  f.set(plus(4), time)
  await f.config({ termId: 2, activeWeekdays, weekLockDay: 6 })
  const p = await f.put(terms, { ...activate, previewOnly: true })
  expect(p.readiness.enabledModules[0]).toMatchObject({
    firstWeekDates: [0, 1, 2, 3, 4].map(plus),
    firstWeekExemptCount: exempt,
  })
  await f.put(terms, { ...activate, previewVersion: p.previewVersion })
  const w = await f.get(base + '?termId=2&weekStart=' + start, token)
  expect(w.participating).toBe(!exempt)
  expect(w.participation.requiredDates).toEqual(exempt ? [] : [plus(4)])
  f.set(plus(5))
  await f.get(second)
  const scores = f.db.all('select submission_final_status from weekly_snapshots where term_id=2')
  expect(scores).toEqual(exempt ? [] : [{ submissionFinalStatus: 'MISSING' }])
})
test('Q1 周规则变化、跨日截止、周末过封周点均须重试算，过期空周不考核', async () => {
  const { f } = await pendingClass()
  const preview = () => f.put(terms, { ...activate, previewOnly: true })
  const stale = async (p: Row) =>
    expect(await f.put(terms, { ...activate, previewVersion: p.previewVersion }, undefined, 409)).toBe(
      'VERSION_CONFLICT',
    )
  f.set(plus(4), '21:59')
  const p = await preview()
  f.db.run('update week_rules set revision=revision+1 where term_id=2 and week_start_date=?', start)
  await stale(p)
  const q = await preview()
  f.set(plus(4), '22:00')
  await stale(q)
  const end = await preview()
  f.set(plus(5))
  await stale(end)
  const latest = await preview()
  expect(latest.readiness.enabledModules[0]).toMatchObject({
    firstWeekIsAssessed: false,
    firstWeekExemptCount: 1,
  })
  await f.put(terms, { ...activate, previewVersion: latest.previewVersion })
  expect(
    f.db.one(
      'select sealed_at,is_assessed from week_rules where term_id=2 and week_start_date=?',
      start,
    ),
  ).toMatchObject({ sealedAt: f.now, isAssessed: false })
})
test('Q1 切回已真实逾期的班级，日截止后仍保留原义务', async () => {
  const { f, token } = await ready()
  f.set(start, '11:00')
  await f.post(terms, { ...course, isCurrent: true })
  f.set(plus(4), '23:00')
  const back = { id: 1, isCurrent: true }
  const p = await f.put(terms, { ...back, previewOnly: true })
  expect(p.readiness.firstWeekExemptCount).toBe(0)
  await f.put(terms, { ...back, previewVersion: p.previewVersion })
  expect((await f.read(token)).submission.status).toBe('LATE_LOCKED')
})
test.each([true, false])('Q6/Q13 退班后仍有在班人员 %s，无周单也不可改期', async (keep) => {
  const { f, id } = await ready()
  if (keep) await f.student('Staying')
  f.set(start, '08:00')
  await change(f, { userId: id, memberStatus: 'EXITED' })
  f.advance(60000)
  const periods = () => f.db.all('select * from participation_periods')
  const before = periods()
  expect(before).toHaveLength(keep ? 2 : 1)
  expect(f.db.all('select * from week_submissions')).toEqual([])
  expect((await f.get(terms))[0].hasData).toBe(true)
  for (const previewOnly of [true, false])
    for (const dates of [{ endDate: plus(34) }, { startDate: plus(-7) }])
      expect(await f.put(terms, { id: 1, ...dates, previewOnly }, undefined, 409)).toBe('TERM_READ_ONLY')
  await f.put(terms, { id: 1, name: '改名' })
  expect(periods()).toEqual(before)
})
test('Q6 未激活候选班可改期，确认后仍可调整周历', async () => {
  const f = await fixture()
  await f.init()
  await f.put(terms, { id: 1, startDate: start, endDate: plus(13) })
  await f.put(terms, { id: 1, isConfirmed: true })
  await f.put(terms, { id: 1, startDate: plus(7), endDate: plus(27) })
  expect(f.db.all('select week_start_date d from week_rules order by d').map((x) => x.d)).toEqual(
    [7, 14, 21].map(plus),
  )
})
test('R3 v6 末日提前退出、毫秒边界、正常归档及无证据闭合', async () => {
  const f = await fixture()
  await f.init()
  await f.config({ weekLockDay: 7, activeWeekdays: [1, 2, 3, 4, 5, 6, 7] })
  await f.term()
  const people = []
  for (const name of ['Early', 'Before', 'Exact', 'Archive', 'Unknown'])
    people.push(await f.student(name))
  const db = f.db
  rewindV6(db)
  const seal = at(plus(83), '24:00')
  const end = seal + 43200000
  db.update('terms', { isCurrent: false, isArchived: true, updatedAt: end, switchedAt: end }, 'id=1')
  for (const [i, endsAt] of [at(plus(83), '08:00'), seal - 1, seal, end, null].entries())
    db.update('participation_periods', { endsAt }, 'user_id=?', people[i].id)
  await f.restart()
  const rows = await f.get(first)
  expect(rows.map((x: Row) => x.memberStatus)).toEqual([
    'EXITED',
    'EXITED',
    'GRADUATED',
    'GRADUATED',
    'EXITED',
  ])
  for (const i of [0, 1, 4]) {
    expect(rows[i].allowExitedHistory).toBe(false)
    expect((await f.get(boot, people[i].token)).availableTerms).toHaveLength(0)
    expect(await f.get('/admin/migration-issues')).toContainEqual(
      expect.objectContaining({ userId: people[i].id, issueCode: 'VERIFY_EXIT' }),
    )
  }
})
test('Q2/Q16 管理员兼教练只保留管理调序，纯教练不能调序', async () => {
  const { f, id, token } = await ready()
  const b = await f.student('Bob'),
    coach = await f.student('Coach', { isCoach: true })
  const x = await f.submit(token)
  await f.post(first, { userId: 1, isCoach: true })
  const order = { termId: 1, userIds: [b.id, id], rosterVersion: (await f.get('/roster')).rosterVersion }
  await f.put('/roster/order', order, coach.token, 403)
  await f.put('/roster/order', order)
  expect((await f.get('/roster')).students[0].id).toBe(b.id)
  await f.toggle(f.token, x, 0, 403)
  for (const path of [base + '/week/' + start + '/submit', '/locks/career', '/locks/career/unlock'])
    await f.post(path, { termId: 1, targetUserId: id }, undefined, 403)
  f.set(plus(5))
  await f.get(first)
  const snap = f.db.one('select id from weekly_snapshots where user_id=?', id)!
  await f.post('/reports/career/snapshots/' + snap.id + '/revisions', { termId: 1 }, undefined, 403)
})
test('Q12 归档冻结功能、模板及文化，退出者仍能获本人历史授权', async () => {
  const { f, id } = await ready()
  f.advance(1)
  await change(f, { userId: id, memberStatus: 'EXITED' })
  await f.post(terms, { ...course, isCurrent: true })
  await f.put(terms, archive)
  const dump = () =>
    ['term_features', 'term_module_prompts', 'term_cultures', 'term_milestones'].map((k) =>
      f.db.all('select * from ' + k),
    )
  const before = dump()
  const writes: [string, Row][] = [
    [terms + '/1/features', { revision: 1, supportEnabled: false }],
    [terms + '/1/modules/career/prompts', { revision: 1, goalPrompt: '禁止' }],
    ['/admin/modules/career/prompts', { termId: 1, revision: 1, goalPrompt: '禁止' }],
    [terms + '/1/culture', { partnerLabel: '禁止' }],
  ]
  for (const [path, body] of writes)
    expect(await f.put(path, body, undefined, 409)).toBe('TERM_READ_ONLY')
  await change(f, { userId: id, allowExitedHistory: true })
  await f.restart()
  expect(dump()).toEqual(before)
  expect((await f.get(first))[0].allowExitedHistory).toBe(true)
})
test('Q3/Q8/Q14 结业名单与预览版本、伙伴终止和毕业审计，退班与纯督导不变', async () => {
  const { f, id, token } = await ready()
  const b = await f.student('Buddy', { directorModules: ['career'] }),
    e = await f.student('Left')
  const d = await f.student('Director', { isStudent: false, directorModules: ['career'] })
  const coach = await f.student('Coach', { isCoach: true })
  const pair = await f.post('/partner-pairs', { inviteeId: b.id }, token)
  await f.patch('/partner-pairs/' + pair.id, { action: 'ACCEPT', revision: 1 }, b.token)
  const preview = () => f.put(terms, { ...archive, previewOnly: true })
  const p = await preview()
  expect(p.readiness.graduatingCount).toBe(3)
  f.advance(1000)
  await change(f, { userId: e.id, memberStatus: 'EXITED' })
  const before = await f.get(first)
  const find = (rows: Row[], u: number) => rows.find((x) => x.userId === u)!
  await f.put(terms, { ...archive, previewVersion: p.previewVersion }, undefined, 409)
  f.advance(1000)
  const next = await preview()
  expect(next.readiness.graduatingStudents.map((x: Row) => x.id)).toEqual([id, b.id])
  await f.put(terms, { ...archive, previewVersion: next.previewVersion })
  const after = await f.get(first)
  for (const u of [id, b.id]) {
    expect(find(after, u)).toMatchObject({
      memberStatus: 'GRADUATED',
      endedAt: f.now,
      revision: find(before, u).revision + 1,
    })
    expect((await f.get(first + '/' + u + '/events'))[0].action).toBe('GRADUATED')
  }
  expect((await f.get(boot + '?termId=1', token)).termAccess).toMatchObject({
    isReadOnly: true,
    memberStatus: 'GRADUATED',
  })
  expect(f.db.one('select status from partner_pairs')!.status).toBe('ENDED')
  for (const u of [e.id, d.id, coach.id]) expect(find(after, u)).toEqual(find(before, u))
})

test('R3 末周按各板块最晚实际封周点判定，缺少周规则才回退周日24时', async () => {
  const f = await fixture()
  await f.init()
  await f.config({ isEnabled: true, weekLockDay: 6, weekLockTime: '18:00' }, '/admin/modules/family')
  await f.term()
  const a = await f.student('Boundary')
  const b = await f.student('Prior')
  await f.post(terms, { ...course, isConfirmed: false })
  const db = f.db
  rewindV6(db)
  const seal = at(plus(82), '18:00')
  db.update(
    'terms',
    {
      isConfirmed: true,
      isCurrent: false,
      isArchived: true,
      activatedAt: f.now,
      switchedAt: seal + 100000000,
      updatedAt: seal + 100000000,
    },
    '1=1',
  )
  db.update('participation_periods', { endsAt: seal }, 'user_id=?', a.id)
  db.update('participation_periods', { endsAt: seal - 1 }, 'user_id=?', b.id)
  db.insert('participation_periods', {
    termId: 2,
    moduleCode: 'career',
    userId: a.id,
    startsAt: f.now,
    endsAt: at(plus(27), '23:59'),
  })
  await f.restart()
  const rows = await f.get(first)
  expect(rows.map((x: Row) => x.memberStatus)).toEqual(['GRADUATED', 'EXITED'])
  expect((await f.get(second))[0].memberStatus).toBe('EXITED')
})

test('P1-04 团队行动与两类公开分享在归档前、毕业后及重启后保持一致', async () => {
  const { f, token, id } = await ready()
  const coach = await f.student('Coach', { isCoach: true })
  const left = await f.student('Left')
  const moments = '/terms/1/moments'
  const plan = await f.submit(token)
  await f.submit(left.token)
  f.set(start, '08:00')
  await f.toggle(token, plan)
  const post = { kind: 'MOMENT', outcomeSummary: '完成首次行动' }
  const moment = await f.post(moments, post, token)
  const contribution = await f.post(
    moments,
    {
      kind: 'CONTRIBUTION',
      moduleCode: 'career',
      outcomeSummary: '分享行动方法',
    },
    token,
  )
  const withdrawn = await f.post(moments, post, token)
  await f.patch(moments + '/' + withdrawn.id, { revision: 1, withdraw: true }, token)
  await f.post(moments, post, left.token)

  // 退班者保留真实首周快照，但不进入本次团队在册汇总。
  f.set(plus(5))
  await f.get(first)
  expect(
    f.db.all('select id from weekly_snapshots where term_id=1 and user_id=?', left.id),
  ).toHaveLength(1)
  await change(f, { userId: left.id, memberStatus: 'EXITED' })
  f.set(plus(84))
  async function checkTeam() {
    for (const viewer of [coach.token, f.token]) {
      const team = await f.get('/terms/1/team', viewer)
      expect(team.actions).toEqual({ total: 5, done: 1, progress: 20 })
      expect(team.moments.map((m: Row) => [m.id, m.kind, m.userId])).toEqual([
        [contribution.id, 'CONTRIBUTION', id],
        [moment.id, 'MOMENT', id],
      ])
    }
  }
  await checkTeam()
  expect(f.db.all('select id from weekly_snapshots where term_id=1 and user_id=?', id)).toHaveLength(12)
  const { previewVersion } = await f.put(terms, { ...archive, previewOnly: true })
  await f.put(terms, { ...archive, previewVersion })
  async function checkArchive() {
    await checkTeam()
    expect((await f.get(boot + '?termId=1', token)).termAccess).toMatchObject({
      memberStatus: 'GRADUATED',
      isReadOnly: true,
    })
    expect(await f.post(moments, post, token, 409)).toBe('TERM_READ_ONLY')
    expect(await f.toggle(token, plan, 1, 409)).toBe('TERM_READ_ONLY')
    expect(await f.get('/partner-pairs/shared?termId=1', token, 409)).toBe('TERM_READ_ONLY')
    expect(f.db.all('select id from participation_periods where term_id=1 and ends_at is null')).toEqual(
      [],
    )
  }
  await checkArchive()
  await f.restart()
  await checkArchive()
})
