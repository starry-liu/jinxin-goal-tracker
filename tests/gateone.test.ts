import { test, expect } from 'vitest'
import { fixture, ready, start, mod, base, reports, admin, hook, plan, plus, edit } from './fixture.js'
import { at } from '../src/server/services/calendar.service.js'
import { weeks } from '../src/server/services/participation.service.js'
const show = (s: string, r: any) => console.log(s, JSON.stringify(r))
test('A01 one healthy schedule callback with 1.2s delay', async () => {
  const sent: any[] = []
  const f = await fixture(async (_, p) => {
    sent.push(p)
    return 'SUCCESS'
  })
  await f.init()
  await f.student()
  await f.config({ studentWebhookUrl: hook })
  await f.term()
  const w = weeks(f.ctx, 1, 'career')[0]
  for (const hh of ['09:00', '10:00', '22:00']) {
    f.set(start, hh)
    f.advance(1200)
    f.scheduler.fire(w)
    await f.scheduler.queue.drain()
  }
  show('A01', {
    sent: sent.length,
    logs: f.db.all('select notify_type,status,error_msg from notification_logs'),
  })
  expect(sent.length).toBeGreaterThan(0)
  expect(sent).toHaveLength(3)
})
test('A02 previous deadline unknown retried after extension', async () => {
  const sent: any[] = []
  const f = await fixture(async (_, p) => {
    sent.push(p)
    return sent.length === 1 ? 'UNKNOWN' : 'SUCCESS'
  })
  await f.init()
  await f.student()
  await f.config({ studentWebhookUrl: hook })
  await f.term()
  f.set(start, '10:00')
  await f.get(reports + '/summary')
  await f.scheduler.queue.drain()
  const log = (await f.get(admin + '/notifications')).find((x: any) => x.status === 'UNKNOWN')
  f.set(start, '10:05')
  await f.config({ applyToCurrentWeek: true, deadlineAt: at(start, '15:00') })
  const row = (await f.get(reports + '/summary')).rows[0]
  const r = await f.post('/admin/notifications/' + log.id + '/retry', { conclusion: 'NOT_DELIVERED' })
  await f.scheduler.queue.drain()
  show('A02', {
    current: row.status,
    retry: r.status,
    sent: sent.length,
    second: sent[1]?.markdown?.content,
  })
  expect(sent).toHaveLength(1)
})
test('A03 do not @ before successful body', async () => {
  const out: any[] = []
  const f = await fixture(async (_, p: any) => {
    out.push(p.msgtype)
    return out.length === 1 ? 'TEMP' : 'SUCCESS'
  })
  await f.init()
  await f.student('QA', { mobile: '13800000001' })
  await f.config({ studentWebhookUrl: hook })
  await f.term()
  f.set(start, '09:00')
  await f.get(reports + '/summary')
  await f.scheduler.queue.drain()
  f.advance(1000)
  await f.scheduler.queue.drain()
  show('A03', out)
  expect(out).toEqual(['markdown', 'markdown', 'text'])
})
test('A04 activated vs non-current term', async () => {
  const out: any[] = []
  const f = await fixture(async (_, p: any) => {
    out.push(p.msgtype)
    return 'SUCCESS'
  })
  await f.init()
  const a = await f.student()
  await f.config({ studentWebhookUrl: hook })
  const t = await f.post('/admin/terms', {
    name: '待切换',
    startDate: start,
    endDate: plus(6),
    isConfirmed: true,
    isCurrent: false,
  })
  await f.post('/admin/terms/'+t.id+'/members',{userId:a.id})
  await f.config({termId:t.id,studentWebhookUrl:hook})
  f.set(start, '10:01')
  const w = await f.get(base + '?termId=' + t.id, a.token)
  const r = await f.put(base + '/week/' + start, { ...plan(w), termId: t.id }, a.token, 409)
  f.set(start, '22:00')
  await f.get(reports + '/summary?termId=' + t.id)
  await f.scheduler.queue.drain()
  f.set(plus(5))
  await f.get('/admin/terms')
  await f.scheduler.queue.drain()
  show('A04', {
    isCurrent: t.isCurrent,
    write: r,
    locks: w.submission.status,
    delivery: out,
    records: f.db.all(
      'select submission_final_status as verdict from weekly_snapshots where term_id=?',
      t.id,
    ),
  })
  expect(out.length).toBe(0)
  expect(w.submission.status).not.toBe('LATE_LOCKED')
  for (const table of [
    'participation_periods',
    'week_submissions',
    'notification_logs',
    'weekly_snapshots',
  ])
    expect(f.db.all('select * from ' + table + ' where term_id=?', t.id)).toHaveLength(0)
})
test('A05 archive keeps historical denominator', async () => {
  const f = await fixture()
  await f.init()
  const a = await f.student()
  await f.config({ weekLockTime: '22:00' })
  await f.term()
  f.set(start, '08:45')
  const w = await f.submit(a.token)
  await f.toggle(a.token, w)
  f.set(plus(4), '22:01')
  const pre = (await f.get(reports + '/panorama')).rows[0]
  await f.put('/admin/terms', { id: 1, isArchived: true })
  const post = (await f.get(reports + '/panorama?termId=1')).rows[0]
  const snap = (await f.get(reports + '/snapshots?termId=1')).rows[0]
  const csv = await f.get(reports + '/export.csv?termId=1')
  show('A05', {
    pre: pre.termStat,
    post: post.termStat,
    snap: [snap.termProgress, snap.termWeekCount],
    csv: csv.split('\n')[1],
  })
  expect(post.termStat).toEqual(pre.termStat)
  expect(post.termStat).toMatchObject({ totalWeeks: 12, progress: 1.7 })
  expect(post.weeks).toHaveLength(12)
  expect(post.months).toEqual(pre.months.map((m: any) => ({ ...m, canEdit: false })))
  expect(csv).toContain('"1.7%","12"')
  expect(csv).toContain('待开启(0%)')
  f.set(plus(100))
  await f.restart()
  const archive = await f.get(reports + '/panorama?termId=1')
  const board = await f.get(base + '/panorama?termId=1', a.token)
  expect(archive.kpi.avgTermProgress).toBe(1.7)
  expect(archive.charts.monthly[0].progress).toBe(6.7)
  expect(board.termStat).toEqual(pre.termStat)
  expect(board.weeks[0].progress.termProgress).toBe(1.7)
  expect(board.months[0].progress).toBe(6.7)
  expect(f.db.all('select * from weekly_snapshots')).toHaveLength(1)
})
test('A06 prototype data fields, future month and director changes', async () => {
  const { f, token, id } = await ready()
  const x = await f.get(base + '/panorama', token)
  const feb = x.months.find((m: any) => m.yearMonth === '2027-02')
  const res = await f.put(
    base + '/upper-goals',
    {
      termId: 1,
      yearMonth: '2027-02',
      termGoals: ['T'],
      monthGoals: ['FEB'],
      monthGoalsVersion: feb.monthGoalsVersion,
      termGoalsVersion: x.termGoalsVersion,
    },
    token,
  )
  expect((await f.get(base + '/panorama', token)).monthGoals['2027-02'][0].content).toBe('FEB')
  const d = await f.put(mod + '/directors', { userIds: [id] })
  expect(d.userIds).toEqual([id])
  await f.config({ studentWebhookUrl: hook })
  await f.post(mod + '/test-webhook', { channel: 'STUDENT_GROUP' })
  await f.scheduler.queue.drain()
  const n = (await f.get('/admin/notifications'))[0]
  await f.post('/admin/backups', {})
  const b = (await f.get('/admin/backups'))[0],
    a = (await f.get('/admin/audit-logs'))[0]
  show('A06', {
    notification: Object.keys(n),
    audit: Object.keys(a),
    backup: Object.keys(b),
    member: Object.keys(x.targetUser),
    futureGoal: res.monthGoals[0].content,
    directors: d.userIds,
  })
  expect.soft(a.detail).toBeDefined()
  expect(x.targetUser).toMatchObject({
    joinWeekNo: 1,
    joinedAt: f.now,
    unlockKind: 'NONE',
    exemptDates: [],
  })
  expect(x.targetUser.joinNote).toContain('12')
  expect(b).toMatchObject({ type: 'MANUAL', verified: true, verifiedAt: f.now })
  expect(n).toMatchObject({ partNo: 1, partTotal: 1 })
  expect(JSON.stringify([n, a])).not.toContain(hook)
  expect(a).not.toHaveProperty('detailJson')
  expect(n).not.toHaveProperty('payloadJson')
  expect.soft(b.type).toBeDefined()
  expect.soft(n.detail).toBeDefined()
})
test('A07 daily optional days without tasks', async () => {
  const f = await fixture()
  await f.init()
  const a = await f.student()
  await f.config({ requireDailyEachDay: false })
  await f.term()
  f.set(start, '08:30')
  await f.submit(a.token, start, { dailyTasks: [{ content: 'Action', taskDate: start }] })
  const row = (await f.get(reports + '/panorama')).rows[0]
  show('A07', row.focusWeek.daily[1])
  expect(row.focusWeek.daily[1].status).not.toBe('DONE')
  expect(row.focusWeek.daily[1].status).toBe('NO_TASKS')
})
test('A08 deadline extension leaves completed task and results unchanged', async () => {
  const { f, token } = await ready()
  const b = await f.student('NormalB')
  f.set(start, '09:00')
  const x = await f.submit(token)
  await f.toggle(token, x)
  f.set(start, '10:01')
  await f.authorize({
    termId: 1,
    moduleCode: 'career',
    weekStart: start,
    userId: b.id,
  })
  const y = await f.submit(b.token)
  await f.toggle(b.token, y)
  const rows = () =>
    f.db.all(
      'select s.user_id, s.status, s.revision, s.deadline_at,s.structure_lock_at,s.is_late,t.id, t.is_completed,t.completed_at from week_submissions s join daily_tasks t on t.submission_id=s.id where t.is_completed=1 order by t.id',
    )
  const before = rows()
  await f.config({ applyToCurrentWeek: true, deadlineAt: at(start, '16:00') })
  const after = rows()
  show('A08', after)
  expect(after).toEqual(before)
  expect(after).toHaveLength(2)
})
test('A09 identity and actual queue double check after membership changes', async () => {
  const out: any[] = []
  const f = await fixture(async (_, p: any) => {
    out.push(p)
    return 'SUCCESS'
  })
  await f.init()
  const one = await f.student('GoneOne', { mobile: '13800000001' })
  const two = await f.student('GoneTwo', { mobile: '13800000002' })
  const ok = await f.student('VisibleThree', { mobile: '13800000003' })
  await f.config({ studentWebhookUrl: hook })
  await f.term()
  f.set(start, '09:00')
  await f.patch(admin + '/users/' + one.id, { status: 'DISABLED' })
  await f.patch(admin + '/users/' + two.id, { isStudent: false })
  await f.scheduler.queue.drain()
  expect(out).toHaveLength(2)
  expect(out[1].text.mentioned_mobile_list).toEqual(['13800000003'])
  expect(JSON.stringify(out)).not.toContain('Gone')
  f.set(plus(5))
  const paths = [
    reports + '/panorama',
    reports + '/summary',
    reports + '/snapshots',
    reports + '/snapshots?format=csv',
    reports + '/export.csv',
    base + '/panorama?userId=' + ok.id,
  ]
  for (const path of paths) {
    const s = JSON.stringify(await f.get(path))
    expect(s).not.toContain('Gone')
    expect(s).toContain('VisibleThree')
  }
  for (const uid of [one.id, two.id, 1])
    for (const path of [base + '/panorama?userId=' + uid, reports + '/students/' + uid + '/detail'])
      expect(await f.get(path, f.token, 404)).toEqual('NOT_FOUND')
  show('A09', { checked: paths, admin404: 6, onlyActiveReminder: true })
})
test('A10 workbench version fields and read model when earlier week sealed', async () => {
  const { f, token } = await ready()
  await f.submit(token)
  f.set(plus(5))
  const x = await f.read(token)
  show('A10', {
    canEditUpperGoals: x.permissions.canEditUpperGoals,
    isSealed: x.isSealed,
    hasTermVersion: !!x.termGoalsVersion,
    hasMonthVersion: !!x.monthGoalsVersion,
  })
  expect(x.permissions.canEditUpperGoals).toBe(false)
  const m = (await f.get(base + '/panorama', token)).months[0]
  expect(m.canEdit).toBe(false)
  expect(m.monthGoalsVersion).toBeTruthy()
  expect(m.termGoalsVersion).toBeTruthy()
  expect(x.permissions.canEditUpperGoals && (!x.termGoalsVersion || !x.monthGoalsVersion)).toBe(false)
})
test('A11 transactional completion and version conflicts', async () => {
  const { f, token } = await ready()
  f.set(start, '08:30')
  const x = await f.submit(token)
  await f.toggle(token, x)
  const cur = await f.read(token)
  const args = edit(cur)
  args.dailyTasks[0].content = 'new action'
  const path = base + '/week/' + start
  expect(await f.put(path, args, token, 409)).toBe('TASK_CHANGE_CONFIRMATION_REQUIRED')
  const y = await f.put(
    path,
    {
      ...args,
      confirmationVersion: (await f.confirmation(path, args, token)).confirmationVersion,
      confirmedTaskIds: [args.dailyTasks[0].id],
    },
    token,
  )
  expect(y.dailyTasks[0]).toMatchObject({ isCompleted: false, completedAt: null })
  expect(await f.put(path, args, token, 409)).toBe('VERSION_CONFLICT')
  const audit = f.db.one("select action,detail_json from audit_logs where action='TASK_RESET'")
  show('A11', audit)
  expect(JSON.parse(audit!.detailJson).taskIds).toContain(args.dailyTasks[0].id)
})
test('A12 queue checks combined utf8 title, lines and link', async () => {
  const sent: any[] = []
  const f = await fixture(async (_, p: any) => {
    sent.push(p)
    return 'SUCCESS'
  })
  await f.init()
  await f.student('Test')
  await f.config({ studentWebhookUrl: hook })
  await f.put('/admin/settings', { appBaseUrl: 'https://example.test/' + 'a'.repeat(122) })
  await f.term()
  for (let i = 0; i < 22; i++) {
    const now = f.now
    const uid = f.db.insert('users', {
      username: 'fixture' + i,
      displayName: '测试姓名'.repeat(18) + i,
      passwordHash: 'TEST',
      isStudent: true,
      createdAt: now,
      updatedAt: now,
    })
    f.db.insert('term_members',{termId:1,userId:uid,isStudent:true,createdAt:now,updatedAt:now})
    f.db.insert('participation_periods', {
      termId: 1,
      moduleCode: 'career',
      userId: uid,
      startsAt: now,
    })
  }
  f.set(start, '09:00')
  await f.get(reports + '/summary')
  await f.scheduler.queue.drain()
  const lens = sent.map((p) => Buffer.byteLength(p.markdown.content))
  const parts = f.db
    .all("select payload_json from notification_logs where message_kind='MARKDOWN'")
    .map((p: any) =>
      Buffer.byteLength(
        JSON.parse(p.payloadJson)
          .rows.map((r: any) => r.text)
          .join('\n'),
      ),
    )
  show('A12', { lens, parts })
  expect(lens.length).toBeGreaterThan(1)
  expect(Math.max(...lens)).toBeLessThanOrEqual(4096)
  expect(Math.max(...parts)).toBeLessThanOrEqual(3800)
})
test('A13 grace reporting and final sealed numbers', async () => {
  const { f, token } = await ready()
  const b = await f.student('B')
  await f.student('C')
  f.set(start, '08:00')
  await f.submit(token)
  f.set(start, '11:00')
  await f.authorize({
    termId: 1,
    moduleCode: 'career',
    weekStart: start,
    userId: b.id,
  })
  await f.submit(b.token)
  f.set(plus(2), '14:00')
  const d = await f.student('D')
  f.set(plus(3), '09:00')
  const y = await f.submit(d.token)
  const kpi = async () => {
    const k = (await f.get(reports + '/panorama')).kpi
    return [k.onTime, k.due, k.onTimeRate, k.lateMakeup]
  }
  const before = await kpi()
  f.set(plus(3), '14:00')
  const after = await kpi()
  show('A13', { before, after, required: y.participation.requiredDates })
  expect(before).toEqual([1, 3, 33.3, 1])
  expect(after).toEqual([2, 4, 50, 1])
})
test('A14 reactivation at original deadline after a short pause', async () => {
  const { f, token, id } = await ready()
  f.set(start, '08:00')
  await f.put(base + '/week/' + start, plan(await f.read(token)), token)
  f.set(start, '10:05')
  await f.patch(admin + '/users/' + id, { status: 'DISABLED' })
  f.set(plus(2), '09:00')
  await f.patch(admin + '/users/' + id, { status: 'ACTIVE' })
  const w = await f.get(base + '/panorama?userId=' + id)
  show('A14', {
    kind: w.weeks[0].submission.unlockKind,
    required: w.weeks[0].participation.requiredDates,
  })
  expect(w.weeks[0].submission.isLate).toBe(true)
})
