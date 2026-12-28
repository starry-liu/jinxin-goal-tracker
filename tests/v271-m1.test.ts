import { expect, test } from 'vitest'
import { ready, fixture, base, pass, start, plus, hook } from './fixture'
import { schedule } from '../src/server/services/calendar.service'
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
