import { test, expect } from 'vitest'
import { fixture, ready, admin, mod, base, reports, pass, plan, hook, plus, start } from './fixture.js'
import { at, calendar } from '../src/server/services/calendar.service.js'
import { migrate } from '../src/server/db/migrate.js'
import { Store } from '../src/server/db/connection.js'
import { legacy } from './legacy.js'
import { join } from 'node:path'
import { copyFileSync, readFileSync } from 'node:fs'
import type { Row } from '../src/server/core.js'
const matrix = reports + '/panorama',
  locks = '/locks/career',
  terms = admin + '/terms',
  snap = reports + '/snapshots'
test('V24-09 A10/11/12/18 跨月追加修订，原件、冻结分母、回滚、重放、导出与归档', async () => {
  const { f, token, id } = await ready()
  const d = await f.student('Director', { isStudent: false, directorModules: ['career'] })
  const b = await f.student('Other')
  await f.config({ studentWebhookUrl: hook })
  await f.config({ isEnabled: true }, admin + '/modules/family')
  const first = await f.submit(token)
  f.set(start, '08:00')
  await f.toggle(token, first)
  f.set(plus(6))
  const user = admin + '/users/' + id
  await f.patch(user, { displayName: '更名', status: 'DISABLED' })
  f.set(plus(13))
  await f.patch(user, { status: 'ACTIVE' })
  f.set(plus(26))
  const t = await f.login('Alice', pass + '!')
  await f.get(matrix)
  const originals = () => f.db.all('select * from weekly_snapshots order by id')
  const original = originals(),
    rows = original.filter((r) => r.moduleCode === 'career' && r.userId === id)
  expect(rows.map((x) => x.weekStartDate)).toEqual([start, plus(14), plus(21)])
  const messages = f.db.all('select * from notification_logs')
  const api = snap + '/' + rows[0].id + '/revisions'
  const history = await f.get(api, d.token)
  expect(history.current.user.displayName).toBe('Alice')
  expect(history.revisionNo).toBe(0)
  const dailyTasks = history.current.dailyTasks.slice(1)
  dailyTasks.push({ taskDate: start, content: '替换已完成' })
  const body = { prevRevisionNo: 0, reason: '修订第一周', dailyTasks }
  await f.post(api + '/preview', body, f.token, 403)
  await f.get(api, b.token, 403)
  const pre = await f.post(api + '/preview', body, d.token)
  expect(pre.impacts).toHaveLength(3)
  expect(pre.impacts.every((x: Row) => x.termProgress === 0)).toBe(true)
  expect(pre.resets).toHaveLength(1)
  const input = { ...body, previewVersion: pre.previewVersion, confirmedTaskIds: [pre.resets[0].id] }
  await f.post(api, { ...input, confirmedTaskIds: [] }, d.token, 409)
  await f.post(api, { ...input, reason: '其他' }, d.token, 409)
  f.db.raw.exec(
    `CREATE TRIGGER simulate_failure BEFORE INSERT ON weekly_snapshot_revisions WHEN NEW.snapshot_id!=NEW.source_snapshot_id BEGIN SELECT RAISE(ABORT,'rollback');END;`,
  )
  await f.post(api, input, d.token, 400)
  expect(f.db.all('select * from weekly_snapshot_revisions')).toHaveLength(0)
  f.db.raw.exec('DROP TRIGGER simulate_failure')
  await f.post(api, input, d.token)
  expect(await f.post(api, input, d.token, 409)).toBe('VERSION_CONFLICT')
  const next = { prevRevisionNo: 1, reason: '校对', weekGoals: ['校对目标'] }
  const second = await f.post(api + '/preview', next, d.token)
  await f.post(api, { ...next, confirmedTaskIds: [], previewVersion: second.previewVersion }, d.token)
  const latest = await f.get(api, d.token)
  expect(latest.versions).toHaveLength(2)
  expect(latest.original).toEqual(history.original)
  expect(latest.current.weekGoals[0].content).toBe('校对目标')
  const effective = f.db.all(
    "select * from effective_snapshots where user_id=? and module_code='career' order by week_start_date",
    id,
  )
  expect(effective.map((x) => [x.revisionNo, x.termWeekCount, x.termProgress])).toEqual(
    rows.map((x, i) => [i ? 1 : 2, x.termWeekCount, 0]),
  )
  expect(
    f.db.one(
      "select count(*) n from effective_snapshots where revision_no>0 and (user_id<>? or module_code<>'career')",
      id,
    )?.n,
  ).toBe(0)
  const wk = (await f.get(base + '/panorama', t)).weeks[0]
  expect([wk.revisionNo, wk.weekProgress, wk.dailyTasks.every((x: Row) => !x.isCompleted)]).toEqual([
    2,
    0,
    true,
  ])
  expect((await f.get(matrix)).charts.weekly[0].avgWeekProgress).toBe(0)
  expect(
    (await f.get(snap + '?weekStart=' + start)).rows.find((r: Row) => r.userId === id).revisionNo,
  ).toBe(2)
  expect(await f.get(snap + '?weekStart=' + start + '&format=csv')).toContain(
    '"Alice","销售","ON_TIME","0.0%"',
  )
  expect(await f.get(reports + '/export.csv')).toContain('"更名","销售","未交","0.0%"')
  const missing = snap + '/' + rows[1].id + '/revisions'
  const fill = {
    prevRevisionNo: 1,
    reason: '核准补录',
    termGoals: ['历史学期'],
    monthGoals: ['历史月'],
    weekGoals: ['历史周'],
    dailyTasks: Array.from({ length: 5 }, (_, i) => ({ taskDate: plus(14 + i), content: '未完成' })),
  }
  const preview = await f.post(missing + '/preview', fill, d.token)
  await f.post(
    missing,
    { ...fill, confirmedTaskIds: [], previewVersion: preview.previewVersion },
    d.token,
  )
  expect(
    (await f.get(snap + '?weekStart=' + plus(14))).rows.find((r: Row) => r.userId === id),
  ).toMatchObject({ submissionFinalStatus: 'LATE_MAKEUP', weekProgress: 0 })
  expect(
    f.db.one(
      'select status from week_submissions where user_id=? and week_start_date=? and module_code=?',
      id,
      plus(14),
      'career',
    )?.status,
  ).toBe('FINAL_LOCKED')
  expect(originals()).toEqual(original)
  expect(f.db.all('select * from notification_logs')).toEqual(messages)
  for (const table of ['weekly_snapshots', 'weekly_snapshot_revisions']) {
    expect(() => f.db.run('delete from ' + table)).toThrow()
    expect(() => f.db.run('update ' + table + ' set term_progress=1')).toThrow()
  }
  await f.patch(user, { status: 'DISABLED' })
  await f.post(api + '/preview', body, d.token, 404)
  await f.patch(user, { status: 'ACTIVE' })
  await f.config({ isEnabled: false })
  await f.post(api + '/preview', body, d.token, 403)
  await f.config({ isEnabled: true })
  await f.post(terms, { name: '下期', isCurrent: true, startDate: plus(42), endDate: plus(48) })
  expect(await f.post(api + '/preview', body, d.token, 409)).toBe('TERM_READ_ONLY')
  await f.put(terms, { id: 1, isArchived: true })
  expect(await f.post(api + '/preview', body, d.token, 409)).toBe('TERM_READ_ONLY')
})
test('V24-14 A16 带真实业务记录的 v3 升级到 v6 对账，状态和消息不变', async () => {
  const { f, token, id } = await ready()
  const b = await f.student('Makeup'),
    c = await f.student('Draft')
  await f.config({ studentWebhookUrl: hook })
  await f.submit(token)
  f.set(plus(6))
  await f.submit(token, plus(7))
  await f.put(base + '/week/' + plus(7), plan(await f.read(c.token, plus(7))), c.token)
  f.set(plus(7), '11:00')
  await f.authorize({ termId: 1, weekStart: plus(7), userId: b.id })
  await f.put(base + '/week/' + plus(14), { termId: 1, revision: 0, weekGoals: ['草稿'] }, c.token)
  const logs = f.db.all('select id from notification_logs')
  expect(logs.length).toBeGreaterThanOrEqual(3)
  for (const [i, status] of ['SUCCESS', 'SENDING', 'PENDING'].entries())
    f.db.update('notification_logs', { status }, 'id=?', logs[i].id)
  legacy(f.db)
  const backup = await f.db.backup(f.now, 'SCHEDULED')
  expect(backup.verified).toBe(true)
  const copy = new Store(join(f.dir, 'restore-v3'))
  copy.close()
  copyFileSync(join(f.db.backups, backup.filename), join(copy.dir, 'goal-tracker.db'))
  const restored = new Store(copy.dir)
  try {
    migrate(restored, f.now)
    expect(restored.raw.pragma('user_version', { simple: true })).toBe(6)
    expect(restored.all('select * from weekly_snapshots')).toEqual(
      f.db.all('select * from weekly_snapshots'),
    )
    expect(restored.all('select * from notification_logs')).toEqual(
      f.db.all('select * from notification_logs'),
    )
  } finally {
    restored.close()
  }
  const tables = [
    'week_submissions',
    'daily_tasks',
    'week_goals',
    'weekly_snapshots',
    'participation_periods',
    'notification_logs',
    'audit_logs',
  ]
  const records = () =>
    tables.map((t) =>
      f.db.all(
        'select ' +
          (t === 'week_goals' ? 'id,submission_id,content,sort_order,created_at,updated_at' : '*') +
          ' from ' +
          t +
          ' order by id',
      ),
    )
  const before = records()
  expect(before[0].map((x) => x.status)).toEqual(
    expect.arrayContaining(['FINAL_LOCKED', 'DRAFT', 'SUBMITTED', 'UNLOCKED']),
  )
  for (let i = 0; i < 2; i++) {
    migrate(f.db, f.now)
    expect(f.db.raw.pragma('user_version', { simple: true })).toBe(6)
    expect(records()).toEqual(before)
    expect(f.db.one('select * from users where id=?', id)).toMatchObject({
      sortOrder: id * 10,
      isCoach: false,
    })
    expect(
      f.db.one(
        'select count(*) n from week_rules where week_goal_lock_at is null or week_goal_lock_at<>deadline_at',
      )?.n,
    ).toBe(0)
    expect(f.db.one('select * from period_lock_rules')?.isTransition).toBe(true)
    expect(f.db.raw.pragma('foreign_key_check')).toEqual([])
  }
  expect(() => f.db.run('delete from weekly_snapshots')).toThrow()
  expect((await f.read(b.token, plus(7))).submission.status).toBe('UNLOCKED')
})
test.each([0, 1, 2, 3])('A16 从 v%i 连续升级、失败回滚、不支持版本', async (v) => {
  const f = await fixture()
  const db = new Store(join(f.dir, 'old'))
  try {
    for (const name of ['001_init', '002_lifecycle', '003_review'].slice(0, v))
      db.raw.exec(readFileSync('src/server/db/sql/' + name + '.sql', 'utf8'))
    db.raw.pragma('user_version=' + v)
    db.raw.exec('create table period_lock_rules(x integer)')
    expect(() => migrate(db, f.now)).toThrow()
    expect(db.raw.pragma('user_version', { simple: true })).toBe(v)
    expect(db.one("select 1 from pragma_table_info('users') where name='is_coach'")).toBeUndefined()
    db.raw.exec('drop table period_lock_rules')
    migrate(db, f.now)
    migrate(db, f.now)
    expect(db.raw.pragma('user_version', { simple: true })).toBe(6)
    expect(db.raw.pragma('foreign_key_check')).toEqual([])
    expect(db.one('select count(*) n from users')?.n).toBe(1)
    db.raw.pragma('user_version=7')
    expect(() => migrate(db, f.now)).toThrow()
  } finally {
    db.raw.close()
  }
})
test('A04/05 V24-13 首次启用、四人延期、早锁及手动锁不清除', async () => {
  const f = await fixture()
  await f.init()
  await f.config({ weekGoalLockTime: '09:00' })
  const a = await f.student(),
    b = await f.student('B'),
    c = await f.student('C')
  const d = await f.student('Dir', { isStudent: false, directorModules: ['career'] })
  await f.term()
  f.set(start, '08:00')
  const x = await f.submit(a.token)
  await f.toggle(a.token, x)
  f.set(start, '10:30')
  const newcomer = await f.student('New')
  const grant = { termId: 1, userId: b.id, weekStart: start, reason: '补交' }
  await f.post(locks + '/unlock', grant, d.token)
  await f.submit(b.token)
  const before = await Promise.all([a, b].map((u) => f.read(u.token)))
  await f.post(
    locks,
    {
      termId: 1,
      targetScope: 'USER',
      targetUserId: c.id,
      action: 'LOCKED',
      reason: '锁控',
      levels: ['L4'],
      weekStart: start,
    },
    d.token,
  )
  const extend = { applyToCurrentWeek: true, deadlineAt: at(start, '15:00') }
  const pre = await f.post(mod + '/preview', extend)
  expect(pre.people.find((p: Row) => p.userId === c.id).blockedLevels).toEqual(['L1', 'L2', 'L3', 'L4'])
  await f.config(extend)
  expect(
    await Promise.all([a, b].map((u) => f.read(u.token)).map(async (p) => (await p).submission)),
  ).toEqual(before.map((p) => p.submission))
  expect((await f.read(a.token)).dailyTasks[0].isCompleted).toBe(true)
  const blocked = await f.read(c.token)
  expect(blocked.locks.L3.source).toBe('AUTO_LOCK')
  expect(blocked.locks.L4.source).toBe('MANUAL_LOCK')
  expect((await f.read(newcomer.token)).submission.deadlineAt).toBe(at(plus(1), '10:30'))
  f.set(plus(1), '08:30')
  const lateJoin = await f.submit(newcomer.token)
  expect(lateJoin.participation.requiredDates).not.toContain(start)
  expect(lateJoin.submission.isLate).toBe(false)
  await f.config({ isEnabled: true }, admin + '/modules/health')
  const health = await f.get('/workbench/health/panorama', a.token)
  expect(health.weeks[0].locks.L1.canEdit).toBe(true)
})
test('A15 跨年、单周月及周日24点封周，按周一定位文件和事件', async () => {
  const f = await fixture()
  await f.init()
  const a = await f.student()
  await f.config({ weekLockDay: 7, weekLockTime: '24:00', studentWebhookUrl: hook })
  await f.term('2027-01-25', '2027-02-07')
  const monday = '2027-01-25'
  await f.submit(a.token, monday)
  f.set('2027-02-01')
  const t = await f.login('admin', pass)
  const r = await f.app.inject({
    method: 'GET',
    url: '/api/v1' + snap + '?weekStart=' + monday + '&format=csv',
    headers: { authorization: 'Bearer ' + t },
  })
  expect(decodeURIComponent(String(r.headers['content-disposition']))).toContain(
    '2027年1月第4周-2027-01-25.csv',
  )
  expect(
    f.db.one("select event_key from processed_events where event_key like '%WEEKLY_LOCK%'")?.eventKey,
  ).toBe('1|career|' + monday + '|WEEKLY_LOCK|' + f.now)
  expect(calendar('2029-12-31', '2030-01-13', f.now).weeks.map((w) => w.weekLabel)).toEqual([
    '2029年12月第5周',
    '2030年1月第1周',
  ])
})
test('A18 生成及出队复核锁控，教练不收提醒', async () => {
  const sent: string[] = []
  const f = await fixture(async (_, p: any) => {
    sent.push(p.markdown.content)
    return 'SUCCESS'
  })
  await f.init()
  const a = await f.student(),
    b = await f.student('BecomeCoach'),
    c = await f.student('CannotEdit'),
    d = await f.student('Dir', { isStudent: false, directorModules: ['career'] })
  await f.config({ studentWebhookUrl: hook })
  await f.term()
  f.set(start, '08:30')
  const lock = {
    termId: 1,
    targetScope: 'USER',
    targetUserId: a.id,
    action: 'LOCKED',
    reason: '锁定',
    levels: ['L3'],
    weekStart: start,
  }
  await f.post(locks, { ...lock, targetUserId: c.id }, d.token)
  f.set(start, '09:00')
  await f.post(locks, lock, d.token)
  const log = JSON.parse(
    f.db.one("select payload_json from notification_logs where notify_type='PLAN_REMIND'")!.payloadJson,
  )
  expect(log.rows.map((r: Row) => r.userId)).toEqual([a.id, b.id])
  const url = admin + '/users/' + b.id
  const { roleVersion } = await f.patch(url, { isCoach: true, previewOnly: true })
  await f.patch(url, { isCoach: true, confirmRoleChange: true, roleVersion })
  await f.scheduler.queue.drain()
  expect(sent).toEqual([])
  f.set(start, '10:00')
  await f.get(matrix)
  const grant = { termId: 1, userId: a.id, weekStart: start, reason: '确认' }
  expect((await f.post(locks + '/unlock/preview', grant, d.token))[0].conflicts).toEqual(['L3'])
  await f.post(locks + '/unlock', grant, d.token, 409)
  await f.post(locks + '/unlock', { ...grant, openLockedLevels: true }, d.token)
  await f.scheduler.queue.drain()
  expect(sent).toHaveLength(1)
  expect(sent[0]).toContain('CannotEdit')
  expect(sent[0]).not.toContain('Alice')
  await f.submit(a.token)
  expect((await f.read(a.token)).locks.L3.source).toBe('MANUAL_LOCK')
})
