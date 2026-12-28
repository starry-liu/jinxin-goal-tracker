import { expect, test } from 'vitest'
import { rewindV5 } from './legacy'
import { readFileSync, appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { fixture, ready, plus, start, base, reports, plan, pass, hook, edit } from './fixture'
import { at } from '../src/server/services/calendar.service'
import { migrate } from '../src/server/db/migrate'
import { Store } from '../src/server/db/connection'
import type { Row } from '../src/server/core'

const week = base + '/week/' + start,
  second = base + '/week/' + plus(7),
  matrix = reports + '/panorama',
  board = base + '/panorama'
const review = week + '/review',
  reflect = week + '/reflection',
  comments = week + '/followups',
  update = base + '/followups/'
const preview = second + '/copy-preview',
  apply = second + '/copy-apply'
const director = { isStudent: false, directorModules: ['career'] }
test.each([0, 1, 2, 3, 4])('v%i → v7 增量迁移、复启与外键', async (v) => {
  const f = await fixture(),
    db = new Store(join(f.dir, 'old'))
  try {
    for (const file of ['001_init', '002_lifecycle', '003_review', '004_v24'].slice(0, v))
      db.raw.exec(readFileSync('src/server/db/sql/' + file + '.sql', 'utf8'))
    db.raw.pragma('user_version=' + v)
    if (v === 4) {
      db.raw.exec('create table weekly_followups(x integer)')
      expect(() => migrate(db, f.now)).toThrow()
      expect(db.raw.pragma('user_version', { simple: true })).toBe(4)
      expect(db.one("select 1 from sqlite_master where name='weekly_reflections'")).toBeUndefined()
      db.raw.exec('drop table weekly_followups')
    }
    migrate(db, f.now)
    const users = db.all('select * from users')
    migrate(db, f.now)
    expect(db.raw.pragma('user_version', { simple: true })).toBe(7)
    expect(db.all('select * from users')).toEqual(users)
    expect(users).toHaveLength(1)
    expect(db.raw.pragma('foreign_key_check')).toEqual([])
    expect(db.all('select * from weekly_followups')).toEqual([])
    expect(db.all('select * from weekly_reflections')).toEqual([])
  } finally {
    db.close()
  }
})
test('v4 有数据升级保留成绩、触发器与用户', async () => {
  const { f, token } = await ready()
  f.set(start, '08:00')
  await f.toggle(token, await f.submit(token))
  f.set(plus(5))
  await f.read(token)
  const rows = () =>
    ['users', 'daily_tasks', 'week_submissions', 'weekly_snapshots', 'module_configs', 'week_rules'].map(
      (t) => f.db.all('select * from ' + t),
    )
  rewindV5(f.db)
  const before = rows()
  f.db.raw.exec('drop table weekly_followups;drop table weekly_reflections;pragma user_version=4')
  await f.restart()
  expect(rows()).toEqual(before)
  expect(() => f.db.run('update weekly_snapshots set week_progress=100')).toThrow()
  expect(() => f.db.run('delete from weekly_snapshots')).toThrow()
})
test('MOB-01/02 空态、本人跨板块、草稿不统计、往日补勾与封存', async () => {
  const f = await fixture()
  await f.init()
  const { token } = await f.student()
  expect(await f.get('/today', token)).toEqual({
    today: '2027-01-09',
    term: null,
    modules: [],
    brand: {
      title: '尽心致胜 · LP 领袖行动',
      subtitle: 'Leadership Program',
      slogan: '以承诺指引行动，以行动创造结果，以成长支持他人。',
    },
    culture: null,
    journey: null,
    growthVision: null,
    commitments: [],
  })
  await f.config({ isEnabled: true, activeWeekdays: [1, 3, 5] }, '/admin/modules/family')
  await f.term()
  f.set(start, '08:00')
  await f.put(week, plan(await f.read(token)), token)
  const draft = (await f.get('/today', token)).modules
  expect(draft.map((m: Row) => m.moduleCode)).toEqual(['career', 'family'])
  expect(draft[0]).toMatchObject({
    todayStats: { status: 'MISSING', totalCount: 0 },
    todayTasks: [],
    overdueTasks: [],
    nextDeadline: { type: 'SUBMIT', missingLevels: ['L1', 'L2'], missingDates: [] },
  })
  expect(draft[1].nextDeadline.missingDates).toEqual([start, plus(2), plus(4)])
  const x = await f.submit(token)
  const fam = '/workbench/family'
  await f.post(
    fam + '/week/' + start + '/submit',
    plan(await f.get(fam + '?termId=1&weekStart=' + start, token)),
    token,
  )
  f.set(plus(1), '10:30')
  const [a, b] = (await f.get('/today', token)).modules
  expect(a).toMatchObject({
    submitted: true,
    dueTotal: 1,
    dueProgress: 0,
    todayStats: { totalCount: 1, doneCount: 0 },
    nextDeadline: { type: 'DAILY' },
  })
  expect(a.todayTasks).toHaveLength(1)
  expect(a.todayTasks[0]).toMatchObject({ taskDate: plus(1), weekGoalTitle: '周目标', canCheck: true })
  expect(a.overdueTasks).toHaveLength(1)
  expect(a.overdueTasks[0]).toMatchObject({ id: x.dailyTasks[0].id, canCheck: true })
  expect(b).toMatchObject({ todayTasks: [], todayStats: { isRequired: false, status: 'EXEMPT' } })
  for (const task of [a.overdueTasks[0], a.todayTasks[0]]) {
    const m = (await f.get('/today', token)).modules[0]
    await f.patch(
      base + '/daily-tasks/' + task.id + '/toggle',
      { completed: true, revision: m.revision },
      token,
    )
  }
  expect((await f.get('/today', token)).modules[0]).toMatchObject({
    overdueTasks: [],
    todayStats: { doneCount: 1, totalCount: 1 },
    dueProgress: 100,
  })
  f.set(plus(5))
  expect((await f.get('/today', token)).modules[0]).toMatchObject({
    isSealed: true,
    nextDeadline: null,
    dueProgress: 40,
    overdueTasks: [{ canCheck: false }, { canCheck: false }, { canCheck: false }],
  })
})
test('MOB-03 复制星期映射、去重、重建关联、保留草稿及版本防重放', async () => {
  const { f, token } = await ready()
  f.set(start, '08:00')
  expect(await f.get(week + '/copy-preview', token, 409)).toBe('NO_SOURCE_PLAN')
  await f.toggle(token, await f.submit(token))
  await f.config({ activeWeekdays: [1, 2, 3] })
  const draft = await f.put(
    second,
    {
      termId: 1,
      revision: 0,
      weekGoals: ['原有目标'],
      dailyTasks: [{ taskDate: plus(8), content: '行动' + plus(1) }],
    },
    token,
  )
  const p = await f.get(preview, token)
  expect(p.tasksToAdd.map((t: Row) => [t.taskDate, t.duplicate])).toEqual([
    [plus(7), false],
    [plus(8), true],
    [plus(9), false],
  ])
  expect(p.skippedTasks.map((t: Row) => t.reason)).toEqual(['NON_EXECUTION_DAY', 'NON_EXECUTION_DAY'])
  const body = {
    revision: p.revision,
    previewVersion: p.previewVersion,
    goalIds: [p.goalsToAdd[0].id],
    taskIds: p.tasksToAdd.map((t: Row) => t.id),
    skipDuplicates: true,
  }
  await f.post(apply, { ...body, taskIds: [draft.dailyTasks[0].id] }, token, 400)
  await f.post(apply, { ...body, goalIds: [draft.weekGoals[0].id] }, token, 400)
  const x = await f.post(apply, body, token)
  expect(x.weekGoals[0]).toEqual(draft.weekGoals[0])
  expect(x.dailyTasks[0]).toEqual(draft.dailyTasks[0])
  expect(x.weekGoals[1].id).not.toBe(body.goalIds[0])
  expect(x.dailyTasks).toHaveLength(3)
  for (const t of x.dailyTasks.slice(1)) {
    expect(body.taskIds).not.toContain(t.id)
    expect(t).toMatchObject({ weekGoalId: x.weekGoals[1].id, isCompleted: false, completedAt: null })
  }
  expect(x.submission).toMatchObject({ status: 'DRAFT', submittedAt: null, unlockKind: 'NONE' })
  expect(await f.post(apply, body, token, 409)).toBe('VERSION_CONFLICT')
  expect((await f.read(token, plus(7))).dailyTasks).toEqual(x.dailyTasks)
  const y = await f.post(
    apply,
    {
      ...body,
      revision: x.revision,
      previewVersion: (await f.get(preview, token)).previewVersion,
      goalIds: [],
      skipDuplicates: false,
    },
    token,
  )
  expect(y.dailyTasks).toHaveLength(6)
  expect(y.dailyTasks.at(-1).weekGoalId).toBeNull()
  expect(f.db.one("select count(*) n from audit_logs where action='COPY_WEEK'")?.n).toBe(2)
})
test('MOB-03 超限、他人、单层锁定、已提交禁止复制', async () => {
  const { f, token, id } = await ready()
  const d = await f.student('Director', director)
  await f.put(week, { termId: 1, revision: 0, weekGoals: ['来源'] }, token)
  const draft = await f.put(second, { termId: 1, revision: 0, weekGoals: Array(10).fill('已有') }, token)
  const p = await f.get(preview, token),
    body = {
      revision: p.revision,
      previewVersion: p.previewVersion,
      goalIds: [p.goalsToAdd[0].id],
      taskIds: [],
    }
  expect(p.goalOverflow).toBe(1)
  expect(await f.post(apply, body, token, 409)).toBe('GOAL_OVERFLOW')
  await f.get(preview + '?targetUserId=' + id, d.token, 403)
  const lock = {
    targetUserId: id,
    termId: 1,
    weekStart: plus(7),
    targetScope: 'USER',
    levels: ['L4'],
    action: 'LOCKED',
    reason: '锁定',
  }
  await f.post('/locks/career', lock, d.token)
  expect(await f.get(preview, token, 409)).toBe('PLAN_LOCKED')
  await rejectStale(f, token, body)
  expect((await f.read(token, plus(7))).revision).toBe(draft.revision)
  await f.post('/locks/career', { ...lock, action: 'DEFAULT' }, d.token)
  const x = await f.submit(token, plus(7))
  expect(await f.get(preview, token, 409)).toBe('ALREADY_SUBMITTED')
  await rejectStale(f, token, { ...body, revision: x.revision })
})
test('SUP-02 日截止毫秒边界、补勾与历史日报隔离', async () => {
  const { f, token } = await ready()
  await f.config({ studentWebhookUrl: hook })
  f.set(start, '08:00')
  const x = await f.submit(token)
  await f.toggle(token, x)
  f.set(start, '22:00')
  f.advance(-1)
  for (const ms of [-1, 0, 1]) {
    const expected = {
      dueDone: ms < 0 ? 0 : 1,
      dueTotal: ms < 0 ? 0 : 1,
      dueProgress: ms < 0 ? null : 100,
      weekProgress: 20,
    }
    expect(await f.read(token)).toMatchObject(expected)
    expect((await f.get(matrix)).rows[0].focusWeek).toMatchObject(expected)
    expect((await f.get('/today', token)).modules[0]).toMatchObject(expected)
    f.advance(1)
  }
  f.set(plus(1), '22:00')
  const after = await f.read(token)
  expect(after).toMatchObject({ dueTotal: 2, dueDone: 1, dueProgress: 50, weekProgress: 20 })
  await f.scheduler.queue.drain()
  const reports = () => f.db.all("select * from notification_logs where notify_type='DAILY_REPORT'")
  const issued = reports()
  expect(issued.length).toBeGreaterThan(0)
  await f.toggle(token, after, 1)
  expect(await f.read(token)).toMatchObject({ dueProgress: 100, weekProgress: 40 })
  expect(reports()).toEqual(issued)
  f.set(plus(5))
  expect((await f.get(matrix)).rows[0].focusWeek).toMatchObject({
    dueProgress: 40,
    dueTotal: 5,
    dueDone: 2,
  })
})
test('SUP-01 OPS-02 按人合并五类跟进、顺序、宽限、切换栏月进度与隐私', async () => {
  const { f, token, id } = await ready()
  const absent = await f.student('Absent'),
    grant = await f.student('Grant'),
    d = await f.student('Dir', director)
  f.set(start, '08:30')
  const x = await f.submit(token)
  await f.put(reflect, { summary: '私密复盘' }, token)
  await f.post(comments, { targetUserId: id, content: '私密评语', followupStatus: 'FOLLOWING' }, d.token)
  f.set(plus(2), '09:30')
  await f.authorize({ userId: grant.id, termId: 1, weekStart: start, durationHours: 12 })
  expect((await f.get(matrix)).followupsQueue.some((q: Row) => q.userId === grant.id)).toBe(false)
  f.set(plus(2), '21:00')
  const r = await f.get(matrix, d.token)
  const cards = r.followupsQueue
  expect(cards.map((x: Row) => x.userId)).toEqual([id, absent.id, grant.id])
  expect(cards[0]).toMatchObject({
    reasons: ['CONSECUTIVE_OVERDUE', 'PAST_TASK_OVERDUE', 'TODAY_CUTOFF_SOON'],
    primaryReason: 'CONSECUTIVE_OVERDUE',
    consecutiveDays: 2,
    overdueCount: 2,
    remainingMinutes: 60,
    followupCount: 1,
    followupStatus: 'FOLLOWING',
  })
  expect(cards[1]).toMatchObject({ reasons: ['OVERDUE_UNSUBMITTED'], overdueMs: 59 * 3600000 })
  expect(cards[2]).toMatchObject({ reasons: ['MAKEUP_EXPIRING'], remainingMinutes: 30 })
  for (const t of [token, absent.token])
    expect(await f.get(matrix, t)).not.toHaveProperty('followupsQueue')
  expect(await f.get(matrix + '?focusWeek=' + plus(7))).not.toHaveProperty('followupsQueue')
  await f.toggle(token, x)
  const report = await f.get(matrix)
  const panel = await f.get(board + '?userId=' + absent.id, d.token)
  expect(JSON.stringify(report)).not.toContain('私密')
  expect(report.rows[0].focusWeek).toMatchObject({
    hasReflection: true,
    latestFollowupStatus: 'FOLLOWING',
    followupCount: 1,
  })
  for (const row of report.rows) {
    const entry = panel.switcher.find((x: Row) => x.id === row.user.id)
    expect(entry).toMatchObject({
      weekProgress: row.focusWeek.weekProgress,
      monthProgress: row.months[0].progress,
      hasReflection: row.user.id === id,
      followupCount: row.user.id === id ? 1 : 0,
    })
  }
  expect(report.followupsQueue[0].reasons).toEqual(['PAST_TASK_OVERDUE', 'TODAY_CUTOFF_SOON'])
  f.set(plus(5))
  expect(await f.get(matrix)).not.toHaveProperty('followupsQueue')
})
test('OPS-04 健康检查不触发补封，校验失效后不显示绿色备份', async () => {
  const { f, token } = await ready()
  const health = '/admin/health'
  await f.get(health, token, 403)
  expect(await f.get(health)).toMatchObject({
    dbStatus: 'ok',
    latestVerifiedBackupAt: null,
    pendingSealWeeksCount: 0,
    failedNotificationsCount: 0,
    reviewNotificationsCount: 0,
    missingDirectorModules: [{ moduleCode: 'career', moduleName: '事业模块' }],
  })
  const d = await f.student('Dir', director)
  await f.get(health, d.token, 403)
  const backup = await f.post('/admin/backups', {})
  expect((await f.get(health)).latestVerifiedBackupAt).toBe(backup.createdAt)
  appendFileSync(join(f.db.backups, backup.filename), 'modified')
  for (const status of ['UNKNOWN', 'FAILED', 'REVIEW'])
    f.db.insert('notification_logs', {
      moduleCode: 'career',
      robotRef: 'test',
      messageKind: 'MARKDOWN',
      partNo: 1,
      notifyType: 'TEST',
      channel: 'STUDENT_GROUP',
      dedupeKey: status,
      payloadJson: '{}',
      status,
      createdAt: f.now,
      updatedAt: f.now,
    })
  f.set(plus(5))
  const result = await f.get(health)
  expect(result).toMatchObject({
    latestVerifiedBackupAt: null,
    pendingSealWeeksCount: 1,
    failedNotificationsCount: 1,
    reviewNotificationsCount: 2,
    missingDirectorModules: [],
  })
  expect(await f.get(health)).toEqual(result)
  await f.read(token)
  expect((await f.get(health)).pendingSealWeeksCount).toBe(0)
})
test('REV-01 本人复盘、未来周、内容限制、并发、封周与版本隔离', async () => {
  const { f, token, id } = await ready()
  const other = await f.student('Bob'),
    d = await f.student('Dir', director)
  const body = { userId: id, summary: '学会取舍', blockers: '计划太多', nextAdjustments: '留出空档' }
  expect(await f.put(reflect, body, token, 409)).toBe('FUTURE_WEEK')
  f.set(start, '08:30')
  await f.toggle(token, await f.submit(token))
  expect(await f.get(review, token)).toEqual({ reflection: null, followups: [] })
  for (const t of [other.token, d.token, f.token]) await f.put(reflect, body, t, 403)
  await f.get(review + '?userId=' + id, other.token, 403)
  for (const invalid of [
    { summary: '  ' },
    { summary: '字'.repeat(2001) },
    { blockers: '字'.repeat(1001) },
    { nextAdjustments: 42 },
  ])
    await f.put(reflect, { ...body, ...invalid }, token, 400)
  f.set(start, '12:00')
  const a = await f.put(reflect, body, token)
  expect(a.reflection).toMatchObject({ revision: 1, summary: body.summary })
  expect(await f.put(reflect, body, token, 409)).toBe('VERSION_CONFLICT')
  expect(await f.get(review + '?userId=' + id, d.token)).toEqual(a)
  f.set(plus(5))
  const sealed = await f.read(token)
  const evidence = () =>
    ['weekly_snapshots', 'daily_tasks', 'week_submissions', 'notification_logs'].map((t) =>
      f.db.all('select * from ' + t),
    )
  const before = evidence()
  const b = await f.put(reflect, { ...body, summary: '封周以后', revision: 1 }, token)
  expect(b.reflection).toMatchObject({ id: a.reflection.id, revision: 2, summary: '封周以后' })
  await f.put(reflect, { ...body, revision: 1 }, token, 409)
  await f.post(comments, { userId: id, content: '收到' }, d.token)
  expect(evidence()).toEqual(before)
  expect((await f.read(token)).progress).toEqual(sealed.progress)
  await f.patch('/admin/users/' + id, { status: 'DISABLED' })
  await f.get(review + '?userId=' + id, d.token, 404)
  await f.post(comments, { userId: id, content: '停用' }, d.token, 404)
})
test('REV-02 教练仅可写跟进、总监仅辖内、留档作者锁定与零外发', async () => {
  const { f, token, id } = await ready()
  await f.config({ isEnabled: true }, '/admin/modules/family')
  const d = await f.student('Dir', director),
    coach = await f.student('Coach', { isCoach: true }),
    cross = await f.student('Other', { isStudent: false, directorModules: ['family'] })
  f.set(start, '08:30')
  const body = { userId: id, content: '请复查', authorId: id, authorRole: 'DIRECTOR' }
  for (const t of [d.token, coach.token, f.token]) await f.get('/today', t, 403)
  for (const t of [token, f.token, cross.token]) await f.post(comments, body, t, 403)
  await f.get(review + '?userId=' + id, cross.token, 403)
  await f.post(second + '/followups', body, coach.token, 409)
  for (const [method, path] of [
    ['POST', '/locks/career'],
    ['POST', '/locks/career/unlock'],
    ['PUT', week],
    ['POST', week + '/submit'],
    ['PUT', reflect],
    ['PUT', base + '/upper-goals'],
    ['PUT', '/roster/order'],
    ['PUT', '/admin/settings'],
    ['PATCH', base + '/daily-tasks/1/toggle'],
    ['POST', apply],
    ['POST', reports + '/snapshots/1/revisions'],
  ])
    await f.request(method, path, {}, 403, coach.token)
  await f.get('/admin/health', coach.token, 403)
  await f.post(comments, { ...body, content: ' ' }, coach.token, 400)
  await f.post(comments, { ...body, followupStatus: 'DONE' }, d.token, 400)
  const a = (await f.post(comments, body, d.token)).followups[0]
  expect(a).toMatchObject({
    authorId: d.id,
    authorRole: 'DIRECTOR',
    authorName: 'Dir',
    canEdit: true,
    revision: 1,
  })
  const list = (await f.post(comments, { ...body, followupStatus: 'FOLLOWING' }, coach.token)).followups
  expect(list[0].canEdit).toBe(false)
  const b = list[1]
  expect(b).toMatchObject({ authorId: coach.id, authorRole: 'COACH', canEdit: true, revision: 1 })
  await f.post(comments.replace('career', 'family'), body, coach.token)
  const patch = { content: '已经完成', revision: 1, followupStatus: 'RESOLVED' }
  for (const t of [token, f.token, d.token]) await f.patch(update + b.id, patch, t, 403)
  await f.patch(update + a.id, patch, coach.token, 403)
  await f.patch(update.replace('career', 'family') + b.id, patch, coach.token, 404)
  await f.patch(update + b.id, patch, coach.token)
  await f.patch(update + a.id, patch, d.token)
  expect(await f.patch(update + b.id, patch, coach.token, 409)).toBe('VERSION_CONFLICT')
  const read = await f.get(review, token)
  expect(read.followups.map((x: Row) => [x.id, x.canEdit, x.followupStatus, x.revision])).toEqual([
    [a.id, false, 'RESOLVED', 2],
    [b.id, false, 'RESOLVED', 2],
  ])
  expect((await f.get('/today', token)).modules[0].reflectionSummary).toMatchObject({
    followupCount: 2,
    latestFollowupStatus: 'RESOLVED',
  })
  expect(() => f.db.run('delete from weekly_followups')).toThrow()
  expect(() => f.db.run('update weekly_followups set author_id=?', id)).toThrow()
  expect(f.db.all('select * from notification_logs')).toEqual([])
  const logs = f.db.all("select * from audit_logs where action like 'FOLLOWUP_%'")
  expect(logs).toHaveLength(5)
  expect(JSON.stringify(logs)).not.toContain('请复查')
  await f.patch('/admin/users/' + d.id, { directorModules: [] })
  await f.patch(update + a.id, { ...patch, revision: 2 }, d.token, 401)
  await f.patch(update + a.id, { ...patch, revision: 2 }, await f.login('Dir', pass + '!'), 403)
})
test('MOB-03 重新参与的免做日、宽限跨日与已过期草稿安全合并', async () => {
  const { f, token, id } = await ready()
  f.set(start, '08:00')
  await f.submit(token)
  f.set(plus(5))
  await f.patch('/admin/users/' + id, { status: 'DISABLED' })
  f.set(plus(8), '12:00')
  await f.patch('/admin/users/' + id, { status: 'ACTIVE' })
  const t = await f.login('Alice', pass + '!')
  const x = await f.get(preview, t)
  expect(x.skippedTasks.map((i: Row) => i.reason)).toEqual(['EXEMPT'])
  const y = await f.post(
    apply,
    { revision: x.revision, previewVersion: x.previewVersion, taskIds: [x.tasksToAdd[0].id] },
    t,
  )
  const old = y.dailyTasks[0]
  const beforeCutoff = await f.get(preview, t)
  f.set(plus(8), '22:00')
  const z = await f.get(preview, t)
  expect(z.revision).toBe(beforeCutoff.revision)
  await rejectStale(f, t, copySelection(beforeCutoff))
  expect(z.skippedTasks.map((i: Row) => i.reason)).toEqual(['EXEMPT', 'EXEMPT'])
  await f.post(
    apply,
    { revision: y.revision, previewVersion: z.previewVersion, taskIds: [x.tasksToAdd[0].id] },
    t,
    400,
  )
  const result = await f.post(
    apply,
    { revision: y.revision, previewVersion: z.previewVersion, taskIds: [z.tasksToAdd[0].id] },
    t,
  )
  expect(result.dailyTasks[0]).toEqual(old)
  expect(result.dailyTasks[1].taskDate).toEqual(plus(9))
  expect(result.submission.unlockKind).toBe('ONBOARDING')
  expect((await f.get('/today', t)).modules[0].nextDeadline).toMatchObject({
    type: 'ONBOARDING',
    missingDates: [plus(10), plus(11)],
  })
})
test('REV 已开展周无计划也能留档，非参与、切走、归档、停用板块写入受限', async () => {
  const { f, id, token } = await ready()
  const d = await f.student('Coach', { isCoach: true })
  f.set(start, '08:00')
  await f.put(reflect, { summary: '起步' }, token)
  const data = await f.post(comments, { userId: id, content: '建议' }, d.token)
  const path = update + data.followups[0].id
  const body = { termId: 1, content: '修改', revision: 1 }
  const terms = '/admin/terms'
  expect(await f.put(terms, { id: 1, startDate: plus(7) }, f.token, 409)).toBe('TERM_READ_ONLY')
  f.set(plus(5))
  const a = await f.student('New')
  expect(await f.post(comments, { userId: a.id, content: '缺席' }, d.token, 409)).toBe(
    'NOT_PARTICIPATING',
  )
  await f.config({ isEnabled: false })
  await f.patch(path, body, d.token, 400)
  await f.config({ isEnabled: true })
  await f.post(terms, { name: '下期', isCurrent: true, startDate: plus(42), endDate: plus(48) })
  await f.patch(path, body, d.token, 409)
  await f.put(terms, { id: 1, isArchived: true })
  await f.put(reflect, { termId: 1, summary: '更新', revision: 1 }, token, 409)
  await f.patch(path, body, d.token, 409)
  const history = await f.get(review + '?termId=1&userId=' + id, d.token)
  expect(history.followups[0]).toMatchObject({ content: '建议', canEdit: false, revision: 1 })
  expect(history.reflection.summary).toBe('起步')
})
test('OPS-02 纯教练无需调序权限即可首次读取巡检栏，显式目标失效不漂移', async () => {
  const { f, id } = await ready()
  const coach = await f.student('Observer', { isCoach: true })
  const other = await f.student('Next')
  await f.get('/roster', coach.token, 403)
  const boardData = await f.get(board, coach.token)
  expect(boardData.targetUser.id).toBe(id)
  expect(boardData.switcher.map((x: Row) => x.id)).toEqual([id, other.id])
  await f.patch('/admin/users/' + id, { status: 'DISABLED' })
  await f.get(board + '?userId=' + id, coach.token, 404)
  expect((await f.get(board, coach.token)).targetUser.id).toBe(other.id)
  await f.patch('/admin/users/' + other.id, { status: 'DISABLED' })
  await f.get(board, coach.token, 404)
})
type Fixture = Awaited<ReturnType<typeof fixture>>
function copySelection(p: Row) {
  return {
    revision: p.revision,
    previewVersion: p.previewVersion,
    goalIds: p.goalsToAdd.map((g: Row) => g.id),
    taskIds: p.tasksToAdd.map((t: Row) => t.id),
  }
}
async function rejectStale(f: Fixture, token: string, body: Row) {
  const evidence = () =>
    ['week_submissions', 'week_goals', 'daily_tasks', 'audit_logs'].map((table) =>
      f.db.all('select * from ' + table + ' order by id'),
    )
  const before = evidence()
  expect(await f.post(apply, body, token, 409)).toBe('VERSION_CONFLICT')
  expect(evidence()).toEqual(before)
}
async function correctSource(f: Fixture, actor: string, x: Row, changes: Row) {
  const path = reports + '/snapshots/' + x.snapshotId + '/revisions'
  const body = { prevRevisionNo: x.revisionNo, reason: '核对上周计划', ...changes }
  const pre = await f.post(path + '/preview', body, actor)
  await f.post(path, { ...body, previewVersion: pre.previewVersion, confirmedTaskIds: [] }, actor)
}
test('C1 来源行动跨窗口改期改文，旧复制预览不得写入', async () => {
  const { f, token } = await ready()
  f.set(start, '08:00')
  const x = await f.put(week, plan(await f.read(token)), token)
  const p = await f.get(preview, token)
  const change = edit(x)
  change.dailyTasks[0].content = '另一窗口修改'
  change.dailyTasks[0].taskDate = plus(2)
  await f.put(week, change, token)
  await rejectStale(f, token, copySelection(p))
  const fresh = await f.get(preview, token)
  expect(fresh.previewVersion).toMatch(/^[a-f0-9]{64}$/)
  expect(fresh.previewVersion).not.toBe(p.previewVersion)
  expect((await f.get(preview, token)).previewVersion).toBe(fresh.previewVersion)
  await rejectStale(f, token, { ...copySelection(fresh), previewVersion: undefined })
  await rejectStale(f, token, { ...copySelection(fresh), previewVersion: 'wrong' })
  const y = await f.post(apply, copySelection(fresh), token)
  expect(y.dailyTasks[0]).toMatchObject({ content: '另一窗口修改', taskDate: plus(9) })
})
test('C2 封周来源总监追加历史修订后必须重做复制预览', async () => {
  const { f, token } = await ready()
  const d = await f.student('Owner', director)
  f.set(start, '08:00')
  await f.submit(token)
  f.set(plus(5))
  const x = await f.read(token),
    p = await f.get(preview, token)
  const { dailyTasks } = edit(x)
  dailyTasks[0].content = '修订后的内容'
  await correctSource(f, d.token, x, { dailyTasks })
  await rejectStale(f, token, copySelection(p))
  const next = await f.get(preview, token)
  expect(next.previewVersion).not.toBe(p.previewVersion)
  expect(next.tasksToAdd[0].content).toBe('修订后的内容')
  await correctSource(f, d.token, await f.read(token), { termGoals: ['仅修改上级目标'] })
  await rejectStale(f, token, copySelection(next))
  const result = await f.post(apply, copySelection(await f.get(preview, token)), token)
  expect(result.dailyTasks[0].content).toBe('修订后的内容')
})
test('C3 补录快照的来源键与真实目标、行动主键独立', async () => {
  const { f, token } = await ready()
  const d = await f.student('Owner', director)
  f.set(plus(5))
  const x = await f.read(token)
  await correctSource(f, d.token, x, {
    termGoals: ['学期'],
    monthGoals: ['月度'],
    weekGoals: [{ clientId: 'goal', content: '补录目标' }],
    dailyTasks: x.participation.requiredDates.map((taskDate: string) => ({
      taskDate,
      content: '补录' + taskDate,
      weekGoalClientId: 'goal',
    })),
  })
  const p = await f.get(preview, token)
  const goalIds = p.goalsToAdd.map((g: Row) => g.sourceKey)
  const taskIds = p.tasksToAdd.map((t: Row) => t.sourceKey)
  expect(new Set([...goalIds, ...taskIds]).size).toBe(6)
  for (const key of [...goalIds, ...taskIds]) expect(key).toMatch(/\D/)
  expect(p.tasksToAdd.every((t: Row) => t.sourceGoalKey === goalIds[0])).toBe(true)
  const body = { ...copySelection(p), goalIds, taskIds }
  await f.post(apply, { ...body, taskIds: goalIds }, token, 400)
  const y = await f.post(apply, body, token)
  expect(y.weekGoals[0].id).toBe(p.goalsToAdd[0].id)
  expect(y.dailyTasks.map((t: Row) => t.id)).toEqual([1, 2, 3, 4, 5])
  for (const t of y.dailyTasks)
    expect(t).toMatchObject({ weekGoalId: y.weekGoals[0].id, isCompleted: false, completedAt: null })
  expect(y.submitted).toBe(false)
})
test('T2 日截止严格向后查找，跳过非执行日，最后一次后回退封周', async () => {
  const { f, token } = await ready()
  await f.config({ isEnabled: true, activeWeekdays: [1, 3, 5] }, '/admin/modules/family')
  f.set(start, '08:00')
  await f.submit(token)
  const family = '/workbench/family'
  await f.post(
    family + '/week/' + start + '/submit',
    plan(await f.get(family + '?weekStart=' + start, token)),
    token,
  )
  async function deadlines() {
    return (await f.get('/today', token)).modules.map((m: Row) => m.nextDeadline)
  }
  const due = (day: number, type = 'DAILY') => {
    const cutoff = at(plus(day), type === 'DAILY' ? '22:00' : '00:00')
    return { type, at: cutoff, remainingMs: cutoff - f.now, missingLevels: [], missingDates: [] }
  }
  f.set(start, '22:00')
  f.advance(-1)
  expect(await deadlines()).toEqual([due(0), due(0)])
  f.advance(1)
  expect(await deadlines()).toEqual([due(1), due(2)])
  f.set(plus(1), '09:00')
  expect(await deadlines()).toEqual([due(1), due(2)])
  f.set(plus(4), '22:00')
  expect(await deadlines()).toEqual([due(5, 'WEEK_LOCK'), due(5, 'WEEK_LOCK')])
  f.set(plus(5))
  expect(await deadlines()).toEqual([null, null])
})
test('R4 入学宽限无执行日免考，原作者能看但不能修改原评语', async () => {
  const { f } = await ready()
  const coach = await f.student('Coach', { isCoach: true })
  f.set(plus(4), '14:00')
  const { token, id } = await f.student('Friday')
  const original = (await f.post(comments, { userId: id, content: '督导留档' }, coach.token))
    .followups[0]
  expect(original.canEdit).toBe(true)
  f.set(plus(4), '22:01')
  const x = await f.submit(token)
  expect(x.participating).toBe(false)
  expect(
    await f.patch(update + original.id, { revision: 1, content: '不得写入' }, coach.token, 409),
  ).toBe('NOT_PARTICIPATING')
  expect((await f.get(review + '?userId=' + id, coach.token)).followups).toEqual([
    { ...original, canEdit: false },
  ])
})
test('R5 关闭板块后原总监优先拒绝，教练仍受板块状态约束', async () => {
  const { f, id } = await ready()
  const d = await f.student('Owner', director),
    coach = await f.student('Coach', { isCoach: true })
  f.set(start, '08:00')
  const body = { userId: id, content: '关闭前' }
  const a = (await f.post(comments, body, d.token)).followups[0]
  const b = (await f.post(comments, body, coach.token)).followups[1]
  const before = f.db.all('select * from weekly_followups')
  await f.config({ isEnabled: false })
  for (const [actor, record, status, code] of [
    [d, a, 403, 'FORBIDDEN'],
    [coach, b, 400, 'MODULE_DISABLED'],
  ] as const) {
    expect(await f.post(comments, body, actor.token, status)).toBe(code)
    expect(
      await f.patch(update + record.id, { revision: 1, content: '关闭后' }, actor.token, status),
    ).toBe(code)
  }
  expect(f.db.all('select * from weekly_followups')).toEqual(before)
})
