import { test, expect } from 'vitest'
import { fixture, ready, start, plus, base, reports, pass, admin, mod, plan, hook } from './fixture'
import { at } from '../src/server/services/calendar.service'
import { migrate, issueAdmin } from '../src/server/db/migrate'
import { splitLines, webhook } from '../src/server/services/wecom.service'
import { weeks } from '../src/server/services/participation.service'

import type { Row } from '../src/server/core'
test('E01 幂等空库、数据库强约束、切换失败回滚、区间不重叠', async () => {
  const f = await fixture(),
    db = f.db
  migrate(db, f.now)
  expect(db.all('select * from users')).toHaveLength(1)
  expect(db.all('select * from module_configs where is_enabled=1')).toHaveLength(1)
  expect(db.all('select * from terms')).toMatchObject([{ isConfirmed: false, isCurrent: false }])
  expect(db.all('select * from week_rules')).toHaveLength(0)
  await f.init()
  const a = await f.student()
  await f.term()
  await f.post(admin + '/terms', { name: '候选', startDate: plus(100), endDate: plus(120) })
  expect(() => db.run('update terms set is_confirmed=1,is_current=1 where id=2')).toThrow()
  expect(() => db.run('update terms set is_archived=1 where id=1')).toThrow()
  await f.put(admin + '/terms', { id: 2, isCurrent: true, isArchived: true }, f.token, 400)
  expect(db.one('select id from terms where is_current=1')?.id).toBe(1)
  const p = db.one('select * from participation_periods')!
  expect(() => db.insert('participation_periods', { ...p, id: 100, startsAt: f.now + 1 })).toThrow()
  f.advance(5000)
  await f.patch(admin + '/users/' + a.id, { status: 'DISABLED' })
  f.advance(1)
  await f.patch(admin + '/users/' + a.id, { status: 'ACTIVE' })
  expect(db.all('select * from participation_periods')).toHaveLength(2)
  expect(() =>
    db.insert('participation_periods', {
      ...p,
      id: 99,
      startsAt: p.startsAt + 1,
      endsAt: p.startsAt + 3,
    }),
  ).toThrow()
})
test('E02 同单目标、解除关联、跨单外键和不可变快照', async () => {
  const { f, token } = await ready(),
    b = await f.student('B')
  const x = await f.submit(token),
    y = await f.submit(b.token)
  const sql = 'update daily_tasks set week_goal_id=? where id=?'
  expect(() => f.db.run(sql, y.weekGoals[0].id, x.dailyTasks[0].id)).toThrow()
  f.db.run(sql, null, x.dailyTasks[0].id)
  f.db.run(sql, x.weekGoals[0].id, x.dailyTasks[0].id)
  f.db.run('delete from week_goals where id=?', x.weekGoals[0].id)
  expect(f.db.one('select * from daily_tasks where id=?', x.dailyTasks[0].id)).toMatchObject({
    weekGoalId: null,
    submissionId: 1,
  })
  f.set(plus(5))
  await f.get(reports + '/snapshots')
  for (const q of [
    'delete from weekly_snapshots',
    'update weekly_snapshots set week_progress=50',
    'insert or replace into weekly_snapshots select * from weekly_snapshots',
  ])
    expect(() => f.db.run(q)).toThrow(/READ_ONLY/)
})
test('E03 全员汇总、身份和跨模块隔离、防代勾、防自锁和批量授权', async () => {
  const { f, token, id } = await ready()
  const b = await f.student('B', { directorModules: ['career'] }),
    d = await f.student('D', { isStudent: false, directorModules: ['career'] })
  const path = base + '/panorama?userId=' + id
  for (const t of [token, b.token, d.token, f.token])
    expect((await f.get(path, t)).targetUser.id).toBe(id)
  expect(await f.get(base + '/panorama?userId=' + b.id, token, 403)).toBe('FORBIDDEN')
  expect(await f.get(reports + '/students/' + d.id + '/detail', f.token, 404)).toBe('NOT_FOUND')
  expect((await f.get(reports + '/panorama', d.token)).rows).toHaveLength(2)
  expect(await f.patch(admin + '/users/1', { isAdmin: false }, f.token, 403)).toBe('FORBIDDEN')
  const x = await f.submit(token)
  for (const t of [b.token, d.token, f.token]) expect(await f.toggle(t, x, 0, 403)).toBe('FORBIDDEN')
  expect(await f.put('/workbench/family/week/' + start, plan(x), token, 400)).toBe('MODULE_DISABLED')
  await f.config({ isEnabled: true }, admin + '/modules/family')
  expect(await f.get('/workbench/family/panorama?userId=' + id, d.token, 403)).toBe('FORBIDDEN')
  expect((await f.get('/workbench/family?weekStart=' + start, token)).dailyTasks).toHaveLength(0)
  expect(await f.post(admin + '/submissions/unlock', {}, d.token, 403)).toBe('FORBIDDEN')
  await f.put(mod + '/directors', { userIds: [id] })
  expect(await f.get('/auth/bootstrap', b.token, 401)).toBe('UNAUTHORIZED')
  expect(await f.get('/auth/bootstrap', token, 401)).toBe('UNAUTHORIZED')
})
test('E04 跨模块共用限频，重启、单片重试和响应不明', async () => {
  const sent: Row[] = []
  const f = await fixture(async (_, body) => {
    sent.push(body as Row)
    // First channel succeeds. Second channel retries its body. The independent test remains UNKNOWN.
    return sent.length === 3 ? 'TEMP' : sent.length === 4 ? 'UNKNOWN' : 'SUCCESS'
  })
  await f.init()
  await f.student('A', { mobile: '13800000001' })
  await f.config({ studentWebhookUrl: hook })
  await f.config({ isEnabled: true, studentWebhookUrl: hook }, admin + '/modules/family')
  await f.term()
  f.set(start, '09:00')
  await f.get(reports + '/summary')
  for (let i = 0; i < 17; i++) await f.post(mod + '/test-webhook', { channel: 'STUDENT_GROUP' })
  await f.scheduler.queue.drain()
  expect(sent).toHaveLength(20)
  expect(sent.some((x) => x.msgtype === 'text')).toBe(true)
  await f.restart()
  f.advance(59999)
  await f.scheduler.queue.drain()
  expect(sent).toHaveLength(20)
  f.advance(1)
  await f.scheduler.queue.drain()
  expect(sent).toHaveLength(22)
  const logs = await f.get(admin + '/notifications')
  expect(logs.filter((x: Row) => x.status === 'UNKNOWN')).toHaveLength(1)
  expect(logs.filter((x: Row) => x.attempts.length === 2)).toHaveLength(1)
  const unknown = logs.find((x: Row) => x.status === 'UNKNOWN')
  const retry = admin + '/notifications/' + unknown.id + '/retry'
  await f.post(retry, {}, f.token, 400)
  await f.post(retry, { conclusion: 'NOT_DELIVERED' })
  await f.scheduler.queue.drain()
  expect(sent).toHaveLength(23)
  await f.post(retry, {}, f.token, 409)
  const long = '中文🚀'.repeat(3000)
  const pieces = splitLines([{ text: long }])
  expect(
    pieces
      .flat()
      .map((x) => x.text)
      .join(''),
  ).toBe(long)
  for (const p of pieces) expect(Buffer.byteLength(p[0].text) + 296).toBeLessThanOrEqual(4096)
  for (const url of [
    hook + '&key=1',
    hook.replace('https', 'http'),
    hook.replace('.com', '.com.fake'),
    hook + '#x',
  ])
    expect(() => webhook(url)).toThrow()
})
test('E05 同群合并、实际发送前过滤停用、变更地址、独立总监群与故障隔离', async () => {
  const sent: any[] = []
  const f = await fixture(async (url, payload) => {
    sent.push({ url, payload })
    throw Error('模拟超时')
  })
  await f.init()
  const a = await f.student('A学员', { mobile: '13800000001' }),
    b = await f.student('B学员', { mobile: '13800000002', directorModules: ['career'] })
  await f.config({ studentWebhookUrl: hook, directorWebhookUrl: hook })
  await f.term()
  f.set(start, '09:00')
  await f.patch(admin + '/users/' + a.id, { status: 'DISABLED' })
  await f.scheduler.queue.drain()
  expect(sent).toHaveLength(1)
  expect(sent[0].payload.msgtype).toBe('markdown')
  const unknown = (await f.get(admin + '/notifications')).find((x: Row) => x.status === 'UNKNOWN')
  expect(unknown.messageKind).toBe('MARKDOWN')
  await f.post(admin + '/notifications/' + unknown.id + '/retry', { conclusion: 'DELIVERED' })
  await f.scheduler.queue.drain()
  expect(sent).toHaveLength(2)
  expect(JSON.stringify(sent)).not.toContain('A学员')
  expect(sent[1].payload.text.mentioned_mobile_list).toEqual(['13800000002'])
  await f.submit(b.token)
  await f.post(mod + '/test-webhook', { channel: 'STUDENT_GROUP' })
  await f.config({ studentWebhookUrl: '', directorWebhookUrl: hook + '2' })
  await f.scheduler.queue.drain()
  expect(sent).toHaveLength(2)
  f.set(start, '22:00')
  await f.get(reports + '/summary')
  await f.scheduler.queue.drain()
  expect(sent.at(-1).url).toBe(hook + '2')
  f.set(plus(5))
  expect((await f.get(reports + '/snapshots')).rows).toHaveLength(1)
  expect(JSON.stringify(await f.get(mod))).not.toContain(hook)
})
test('E06 热更新、名单失效、过期回调、四类事件', async () => {
  const { f, token } = await ready()
  await f.config({ studentWebhookUrl: hook })
  const change = { dailyCutoffTime: '20:30' }
  const pre = await f.post(mod + '/preview', change)
  await f.student('B')
  expect(await f.put(mod, { ...change, previewVersion: pre.previewVersion }, f.token, 409)).toBe(
    'VERSION_CONFLICT',
  )
  await f.config(change)
  const old = weeks(f.ctx, 1, 'career')[0]
  expect(old.dailyCutoffTime).toBe('22:00')
  expect(weeks(f.ctx, 1, 'career')[1].dailyCutoffTime).toBe('20:30')
  f.set(start, '09:00')
  f.scheduler.fire(old)
  await f.config({ applyToCurrentWeek: true, deadlineAt: at(start, '12:00') })
  f.set(start, '10:00')
  f.scheduler.fire(old)
  expect((await f.read(token)).submission.status).toBe('DRAFT')
  const current = weeks(f.ctx, 1, 'career')[0]
  for (const time of ['12:00', '22:00']) {
    f.set(start, time)
    f.scheduler.fire(current)
  }
  f.set(plus(5))
  f.scheduler.fire(current)
  f.scheduler.fire(current)
  expect(
    f.db
      .all('select distinct notify_type from notification_logs')
      .map((x) => x.notifyType)
      .sort(),
  ).toEqual(['DAILY_REPORT', 'PLAN_DEADLINE', 'PLAN_REMIND', 'WEEKLY_LOCK'])
})
test('E07 实例独立，过期、消费、重签、改密、重启及密码重置', async () => {
  const f = await fixture(),
    g = await fixture()
  const first = issueAdmin(f.db, f.now)
  expect(first).not.toBe(issueAdmin(g.db, g.now))
  f.advance(900000)
  const login = (password: string, status = 401) =>
    f.post('/auth/login', { username: 'admin', password }, '', status)
  await login(first)
  const second = issueAdmin(f.db, f.now),
    t = (await login(second, 200)).token
  await login(second)
  expect(await f.get(admin + '/users', t, 403)).toBe('MUST_CHANGE_PASSWORD')
  expect((await f.get('/auth/bootstrap', t)).modules).toBeUndefined()
  await f.init()
  expect(await f.get('/auth/bootstrap', t, 401)).toBe('UNAUTHORIZED')
  expect(() => issueAdmin(f.db, f.now)).toThrow()
  const a = await f.student()
  await f.restart()
  expect((await f.get('/auth/bootstrap', a.token)).currentUser.id).toBe(a.id)
  await f.post(admin + '/users/' + a.id + '/reset-password', { newPassword: pass + '2' })
  expect(await f.get('/auth/bootstrap', a.token, 401)).toBe('UNAUTHORIZED')
  expect(await f.get(admin + '/users', await f.login('Alice', pass + '2'), 403)).toBe(
    'MUST_CHANGE_PASSWORD',
  )
})
