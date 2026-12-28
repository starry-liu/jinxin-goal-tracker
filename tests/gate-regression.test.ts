import { test, expect, vi } from 'vitest'
import { fixture, ready, start, plus, base, reports, admin, hook } from './fixture'
import { weeks } from '../src/server/services/participation.service'
import { at } from '../src/server/services/calendar.service'
import type { Row } from '../src/server/core'
test('P0 仅激活学期启动考核，切走后补封已开展周，后续周不追罚', async () => {
  const { f, token } = await ready()
  const waiting = await f.post(admin + '/terms', {
    name: '已确认待切换',
    startDate: start,
    endDate: plus(27),
    isConfirmed: true,
  })
  await f.post('/admin/terms/'+waiting.id+'/members',{userId:(await f.get('/auth/bootstrap',token)).user.id})
  expect(waiting.lifecycle).toBe('READY')
  const next = await f.post(admin + '/terms', {
    name: '另一学期',
    startDate: plus(7),
    endDate: plus(27),
    isConfirmed: true,
  })
  await f.config({ studentWebhookUrl: hook })
  const stale = weeks(f.ctx, waiting.id, 'career')[0]
  await f.submit(token)
  f.set(start, '11:00')
  f.scheduler.fire(stale)
  const old = await f.put(admin + '/terms', { id: 1, isArchived: true }, f.token, 409)
  expect(old).toBe('TERM_READ_ONLY')
  await f.put(admin + '/terms', { id: next.id, isCurrent: true })
  f.set(plus(18))
  await f.restart()
  expect(f.db.all('select * from weekly_snapshots where term_id=1')).toMatchObject([
    { submissionFinalStatus: 'ON_TIME', termWeekCount: 12 },
  ])
  expect(f.db.all('select * from week_submissions where term_id=?', waiting.id)).toHaveLength(0)
  expect(f.db.all('select * from notification_logs where term_id=?', waiting.id)).toHaveLength(0)
  const t = await f.put(admin + '/terms', { id: waiting.id, isCurrent: true })
  expect(t.lifecycle).toBe('ACTIVE')
  const x = await f.get(base + '/panorama?termId=' + waiting.id, token)
  expect(x.weeks[0].participating).toBe(false)
  expect(x.weeks[2].submission.unlockKind).toBe('ONBOARDING')
  expect(x.targetUser.joinWeekNo).toBe(3)
  expect(x.targetUser.exemptDates).toHaveLength(4)
  expect((await f.get(admin + '/terms')).find((r: Row) => r.id === 1).lifecycle).toBe('SWITCHED')
})
test.each([1000, 5000, 30000])('P1 正常延迟 %i ms 保留截止时点统计', async (delay) => {
  const sent: any[] = []
  const f = await fixture(async (_, p) => {
    sent.push(p)
    return 'SUCCESS'
  })
  await f.init()
  const a = await f.student()
  await f.student('B')
  await f.config({ studentWebhookUrl: hook })
  await f.term()
  const x = await f.submit(a.token)
  const w = weeks(f.ctx, 1, 'career')[0]
  for (const h of ['09:00', '10:00', '22:00']) {
    f.set(start, h)
    f.advance(delay)
    if (h === '22:00') await f.toggle(a.token, x)
    f.scheduler.fire(w)
    await f.scheduler.queue.drain()
  }
  expect(sent).toHaveLength(3)
  expect(sent[2].markdown.content).toContain('Alice 0/1')
  expect((await f.read(a.token)).dailyTasks[0].isCompleted).toBe(true)
})
test('P1 重启时有效催填可发，跨日日报等待核对且不可补造数据', async () => {
  const sent: any[] = []
  const f = await fixture(async (_, p) => {
    sent.push(p)
    return 'SUCCESS'
  })
  await f.init()
  await f.student()
  await f.config({ studentWebhookUrl: hook })
  await f.term()
  f.set(start, '09:30')
  await f.restart()
  await f.scheduler.queue.drain()
  expect(sent[0].markdown.content).toContain('本周承诺提醒')
  f.set(plus(1), '08:00')
  await f.restart()
  const daily = f.db.one("select * from notification_logs where notify_type='DAILY_REPORT'")!
  expect(daily.status).toBe('REVIEW')
  expect(
    await f.post(
      admin + '/notifications/' + daily.id + '/retry',
      { conclusion: 'NOT_DELIVERED' },
      f.token,
      409,
    ),
  ).toBe('NOT_RETRYABLE')
})
test('P1 延期后过时通报即使重新进入待发也会被拦截', async () => {
  const sent: any[] = []
  const f = await fixture(async (_, p) => {
    sent.push(p)
    return 'FAILED'
  })
  await f.init()
  await f.student()
  await f.config({ studentWebhookUrl: hook })
  await f.term()
  f.set(start, '10:00')
  await f.get(reports + '/summary')
  await f.scheduler.queue.drain()
  const stale = f.db.one("select * from notification_logs where status='FAILED'")!
  await f.config({ applyToCurrentWeek: true, deadlineAt: at(start, '15:00') })
  expect(f.db.one('select * from notification_logs where id=?', stale.id)).toMatchObject({
    status: 'FAILED',
    invalidatedAt: f.now,
    responseJson: stale.responseJson,
  })
  expect(await f.post(admin + '/notifications/' + stale.id + '/retry', {}, f.token, 409)).toBe(
    'NOT_RETRYABLE',
  )
  f.db.run("update notification_logs set status='PENDING' where id=?", stale.id)
  await f.scheduler.queue.drain()
  expect(sent).toHaveLength(1)
  expect(f.db.one('select status from notification_logs where id=?', stale.id)?.status).toBe('SKIPPED')
})
test('P1 双通道独立，失败正文阻止同群提醒，核对重试成功后再提醒', async () => {
  const sent: string[] = []
  const f = await fixture(async (url, p: any) => {
    sent.push(url.slice(-1) + p.msgtype)
    return sent.length === 1 ? 'FAILED' : 'SUCCESS'
  })
  await f.init()
  await f.student('A', { directorModules: ['career'], mobile: '13800000001' })
  await f.config({ studentWebhookUrl: hook, directorWebhookUrl: hook + '2' })
  await f.term()
  f.set(start, '09:00')
  await f.get(reports + '/summary')
  await f.scheduler.queue.drain()
  expect(sent).toEqual(['1markdown', '2markdown', '2text'])
  const r = f.db.one("select id from notification_logs where status='FAILED'")!
  await f.post(admin + '/notifications/' + r.id + '/retry', {})
  await f.scheduler.queue.drain()
  expect(sent.slice(3)).toEqual(['1markdown', '1text'])
})
test('P1 取消全部正文会取消关联提醒，日志不回显原始敏感数据', async () => {
  const sent: any[] = []
  const f = await fixture(async (_, p) => {
    sent.push(p)
    return 'SUCCESS'
  })
  await f.init()
  const a = await f.student('私有姓名', { mobile: '13800000001' })
  await f.config({ studentWebhookUrl: hook })
  await f.term()
  f.set(start, '09:00')
  await f.patch(admin + '/users/' + a.id, { status: 'DISABLED' })
  await f.scheduler.queue.drain()
  expect(sent).toHaveLength(0)
  const logs = await f.get(admin + '/notifications')
  expect(logs.map((x: Row) => x.status)).toEqual(['SKIPPED', 'SKIPPED'])
  const audit = await f.get(admin + '/audit-logs')
  for (const s of [hook, '13800000001', '私有姓名', 'passwordHash', 'detailJson', 'payloadJson'])
    expect(JSON.stringify([logs, audit])).not.toContain(s)
  const b = await f.db.backup(f.now, 'SCHEDULED')
  await f.restart()
  expect((await f.get(admin + '/backups'))[0]).toEqual(b)
  expect(b.type).toBe('SCHEDULED')
})
test('P2 SQL 读取次数不随学员数量增长，CSV 区分未参与、已开展、待开启', async () => {
  const { f, token, id } = await ready()
  await f.submit(token)
  f.set(plus(7), '08:00')
  await f.get(reports + '/panorama')
  const spy = vi.spyOn(f.db.raw, 'prepare')
  async function count(path: string) {
    spy.mockClear()
    await f.get(path)
    return spy.mock.calls.filter(([sql]) => /^\s*select/i.test(String(sql))).length
  }
  const paths = [reports + '/panorama', base + '/panorama?userId=' + id]
  const before = []
  for (const p of paths) before.push(await count(p))
  for (let i = 0; i < 50; i++) {
    const uid = f.db.insert('users', {
      username: 'mock' + i,
      displayName: '入学' + i,
      passwordHash: 'test',
      createdAt: f.now,
      updatedAt: f.now,
    })
    f.db.insert('term_members',{termId:1,userId:uid,isStudent:true,createdAt:f.now,updatedAt:f.now})
    f.db.insert('participation_periods', {
      termId: 1,
      moduleCode: 'career',
      userId: uid,
      startsAt: f.now,
    })
  }
  const after = []
  for (const p of paths) after.push(await count(p))
  spy.mockRestore()
  expect(after).toEqual(before)
  expect(Math.max(...after)).toBeLessThan(40)
  console.log('SQL SELECT counts for 1 / 51 learners', before, after)
  const csv = await f.get(reports + '/export.csv?keyword=' + encodeURIComponent('入学0'))
  expect(csv).toContain('"未参与","0.0%","待开启(0%)"')
})
