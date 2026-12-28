import { test, expect, vi } from 'vitest'
import { base, reports, start, plus, ready, fixture, hook, pass } from './fixture'
import { rewindV5 } from './legacy'
import type { Row } from '../src/server/core'

const week = base + '/week/' + start,
  reflection = week + '/reflection',
  follow = week + '/followups',
  reviews = base + '/reviews'
const pairs = '/partner-pairs',
  shared = pairs + '/shared',
  support = '/support-requests',
  team = '/terms/1/team',
  moments = '/terms/1/moments'
const progress = reports + '/outcomes',
  queue = reports + '/support-queue',
  outcomes = base + '/outcomes'
const director = { isStudent: false, directorModules: ['career'] }
async function paired() {
  const a = await ready()
  const b = await a.f.student('Bob', { mobile: '13800000001' })
  const p = await a.f.post(pairs, { inviteeId: b.id }, a.token)
  const pair = await a.f.patch(pairs + '/' + p.id, { action: 'ACCEPT', revision: 1 }, b.token)
  return { ...a, b, pair }
}
test('M2 真实 v5 复盘和反馈升级，原数据与快照不变，重启幂等', async () => {
  const { f, id, token } = await ready()
  const d = await f.student('Director', director)
  await f.submit(token)
  f.set(start)
  await f.put(reflection, { summary: '原总结' }, token)
  await f.post(follow, { userId: id, content: '原反馈' }, d.token)
  f.set(plus(5))
  await f.read(token)
  rewindV5(f.db)
  const snapshot = () =>
    [
      'weekly_snapshots',
      'weekly_snapshot_revisions',
      'participation_periods',
      'daily_tasks',
      'module_configs',
      'users',
      'terms',
    ].map((k) => f.db.all('select * from ' + k))
  const old = snapshot()
  expect(f.db.raw.pragma('user_version', { simple: true })).toBe(5)
  for (let i = 0; i < 2; i++) {
    await f.restart()
    expect(f.db.raw.pragma('user_version', { simple: true })).toBe(7)
    expect(snapshot()).toEqual(old)
    expect(f.db.one('select * from weekly_reflections')).toMatchObject({
      summary: '原总结',
      discoveries: '',
    })
    expect(f.db.one('select * from weekly_followups')).toMatchObject({
      content: '原反馈',
      question: '',
      nextCheckinDate: null,
    })
    for (const table of ['partner_pairs', 'support_requests', 'team_moments'])
      expect(f.db.all('select * from ' + table)).toEqual([])
    expect(f.db.raw.pragma('foreign_key_check')).toEqual([])
  }
})
test('M2 复盘四问、结构化反馈、作者版本、仅本人列表、已跟进不消除欠项', async () => {
  const { f, token, id, b } = await paired()
  const coach = await f.student('Coach', { isCoach: true })
  const sub = await f.submit(token)
  f.set(plus(1), '09:00')
  const facts = () => f.db.all('select * from daily_tasks')
  const before = facts()
  await f.put(reflection, { summary: '独立', discoveries: '新发现' }, token)
  await f.put(reflection, { summary: '更新', revision: 1 }, token)
  await f.put(reflection, { summary: '更新', revision: 2, discoveries: '长'.repeat(1001) }, token, 400)
  await f.put(
    outcomes,
    {
      goalLevel: 'L1',
      periodKey: '',
      goalId: sub.termGoals[0].id,
      revision: 0,
      outcomeStatus: 'PARTIAL',
      reflectionWeekStart: start,
    },
    token,
  )
  const body = {
    userId: id,
    observation: '客观',
    appreciation: '肯定',
    question: '下一步？',
    suggestedNextStep: '尝试',
    nextCheckinDate: plus(2),
    followupStatus: 'FOLLOWING',
  }
  await f.post(follow, { userId: id, question: ' ' }, coach.token, 400)
  await f.post(follow, { ...body, nextCheckinDate: '2027-02-30' }, coach.token, 400)
  const x = (await f.post(follow, body, coach.token)).followups[0]
  expect(x.content).toContain('客观')
  const list = await f.get(reviews, token)
  expect(list).toHaveLength(1)
  expect(list[0].outcomes.some((r: Row) => r.outcomeStatus === 'PARTIAL')).toBe(true)
  expect(list[0].reflection.discoveries).toBe('新发现')
  expect(list[0].followups[0]).toMatchObject({ ...body, canEdit: false })
  await f.get(reviews + '?userId=' + id, b.token, 403)
  await f.get(week + '/review?userId=' + id, b.token, 403)
  expect((await f.get(queue, coach.token)).find((r: Row) => r.user.id === id).status).toBe(
    'SUPPORT_ARRANGED',
  )
  const url = base + '/followups/' + x.id
  await f.patch(url, { revision: 1, followupStatus: 'RESOLVED' }, coach.token)
  await f.patch(url, { revision: 1, question: '并发' }, coach.token, 409)
  expect((await f.get(queue, coach.token)).find((r: Row) => r.user.id === id)).toMatchObject({
    status: 'NEEDS_ACTION',
    overdue: 1,
  })
  expect(facts()).toEqual(before)
  await f.post(week + '/submit', {}, coach.token, 403)
})
test('M2 自邀、双确认、重复、冲突邀请自动失效、单伙伴、拒绝与撤回', async () => {
  const { f, id, token } = await ready()
  const b = await f.student('Bob'),
    d = await f.student('Dir', director),
    e = await f.student('Third')
  await f.post(pairs, { inviteeId: id }, token, 400)
  for (const bad of [1, d.id]) await f.post(pairs, { inviteeId: bad }, token, 403)
  const p = await f.post(pairs, { inviteeId: id }, e.token)
  expect((await f.post(pairs, { inviteeId: id }, e.token)).id).toBe(p.id)
  await f.patch(pairs + '/' + p.id, { action: 'ACCEPT', revision: 1 }, e.token, 403)
  const q = await f.post('/admin' + pairs, { inviterId: id, inviteeId: b.id })
  const url = pairs + '/' + q.id
  await f.patch(url, { action: 'ACCEPT', revision: 1 }, f.token, 404)
  expect((await f.patch(url, { action: 'ACCEPT', revision: 1 }, b.token)).status).toBe('PENDING')
  await f.get(shared, b.token, 403)
  await f.patch(url, { action: 'ACCEPT', revision: 1 }, token, 409)
  expect((await f.patch(url, { action: 'ACCEPT', revision: 2 }, token)).status).toBe('ACTIVE')
  expect((await f.get(pairs, e.token))[0].status).toBe('DECLINED')
  await f.post(pairs, { inviteeId: b.id }, e.token, 409)
  await f.patch(url, { action: 'END', revision: 3 }, b.token)
  for (const action of ['DECLINE', 'WITHDRAW']) {
    const x = await f.post(pairs, { inviteeId: b.id }, token)
    const result = await f.patch(
      pairs + '/' + x.id,
      { action, revision: 1 },
      action === 'DECLINE' ? b.token : token,
    )
    expect(result.status).toBe(action === 'DECLINE' ? 'DECLINED' : 'WITHDRAWN')
  }
  expect(f.db.all("select * from audit_logs where action like 'PAIR_%'").length).toBeGreaterThan(6)
})

test('M2 伙伴只读授权摘要，双方支持与解除后重配隔离', async () => {
  const { f, token, id, b, pair } = await paired()
  const x = await f.submit(b.token, start, {
    termGoals: [{ content: '共同承诺', successCriteria: '公开标准', sharedWithPartner: true }],
    monthGoals: ['秘密目标'],
  })
  await f.put('/growth-vision', { revision: 0, content: '领袖愿景' }, b.token)
  expect((await f.get(shared, token)).growthVision).toBeNull()
  await f.put('/growth-vision', { revision: 1, sharedWithPartner: true }, b.token)
  await f.put(
    outcomes,
    {
      goalLevel: 'L2',
      periodKey: '2027-01',
      goalId: x.monthGoals[0].id,
      revision: 0,
      actualOutcome: '开放成果',
      evidenceNote: '秘密证据',
      sharedWithPartner: true,
    },
    b.token,
  )
  f.set(start)
  await f.put(reflection, { summary: '秘密心得' }, b.token)
  const coach = await f.student('Tutor', { isCoach: true })
  await f.post(follow, { userId: b.id, content: '秘密评语' }, coach.token)
  const s = await f.post(support, { supporterId: id, needText: '双方请求' }, b.token)
  const view = await f.get(shared, token)
  expect((await f.get(team, token)).partner).toHaveProperty('title')
  expect((await f.get(support, token)).find((r: Row) => r.id === s.id)).toMatchObject({
    requesterName: 'Bob',
    supporterName: 'Alice',
  })
  expect(view.growthVision).toBe('领袖愿景')
  expect(view.goals).toMatchObject([{ content: '共同承诺', successCriteria: '公开标准' }])
  expect(view.outcomes).toMatchObject([{ actualOutcome: '开放成果' }])
  expect(JSON.stringify(view)).not.toMatch(/秘密|138000|dailyTasks|行动2027/)
  expect(JSON.stringify(await f.get('/admin' + pairs))).not.toMatch(
    /双方请求|领袖愿景|共同承诺|开放成果|138000/,
  )
  await f.get(shared + '?userId=' + id, token, 403)
  await f.get(shared, f.token, 403)
  await f.get(base + '?userId=' + b.id, token, 403)
  await f.patch(
    base + '/sharing',
    {
      goalLevel: 'L1',
      periodKey: '',
      goalId: x.termGoals[0].id,
      kind: 'GOAL',
      sharedWithPartner: false,
    },
    b.token,
  )
  expect((await f.get(shared, token)).goals).toEqual([])
  await f.patch(pairs + '/' + pair.id, { action: 'END', revision: pair.revision }, token)
  await f.get(shared, token, 403)
  await f.get(support + '/' + s.id, token, 404)
  await f.patch(
    support + '/' + s.id,
    { action: 'RESPOND', revision: 1, responseKind: 'ASSIST' },
    token,
    404,
  )
  const next = await f.post(pairs, { inviteeId: b.id }, token)
  await f.patch(pairs + '/' + next.id, { action: 'ACCEPT', revision: 1 }, b.token)
  expect((await f.get(shared, token)).requests).toEqual([])
})
test.each(['DISABLED', 'ROLE', 'EXIT', 'ARCHIVE'])('M2 即时撤权 %s', async (reason) => {
  const { f, token, b } = await paired()
  const x = await f.post(support, { supporterId: b.id, needText: '私密' }, token)
  await f.get(shared, token)
  f.advance(1000)
  if (reason === 'EXIT')
    f.db.run(
      'update participation_periods set ends_at=? where user_id=?',
      new Date(f.now).toISOString(),
      b.id,
    )
  else if (reason === 'ARCHIVE') await f.put('/admin/terms', { id: 1, isArchived: true })
  else
    await f.patch(
      '/admin/users/' + b.id,
      reason === 'ROLE' ? { isStudent: false, isAdmin: true } : { status: 'DISABLED' },
    )
  const code = reason === 'ARCHIVE' ? 409 : 403
  await f.get(shared + '?termId=1', token, code)
  await f.get(support + '/' + x.id + '?termId=1', token, reason === 'ARCHIVE' ? 409 : 404)
  expect(f.db.one('select need_text from support_requests where id=?', x.id)?.needText).toBe('私密')
})
test('M2 支持资格、首读、同意、回应、拒绝、结束、撤回，无通知及成绩影响', async () => {
  const { f, token, id, b } = await paired()
  const coach = await f.student('Coach', { isCoach: true }),
    d = await f.student('Director', director),
    other = await f.student('Other')
  f.set(start, '10:30')
  const before = await f.read(token)
  const list = await f.get(support + '/candidates', token)
  expect(list.map((x: Row) => x.id).sort()).toEqual([b.id, coach.id, d.id].sort())
  expect(Object.keys(list[0]).sort()).toEqual(['avatarBg', 'displayName', 'id', 'roleLabel'])
  const create = {
    supporterId: coach.id,
    needText: '支持隐私',
    preferredTime: '晚上',
    moduleCode: 'career',
  }
  await f.post(support, { ...create, supporterId: other.id }, token, 403)
  await f.post(support, { ...create, moduleCode: 'health' }, token, 403)
  const x = await f.post(support, create, token)
  const url = support + '/' + x.id
  expect((await f.get(url, token)).viewedAt).toBeNull()
  for (const outsider of [f.token, b.token, d.token]) await f.get(url, outsider, 404)
  const seen = await f.get(url, coach.token)
  expect(seen.viewedAt).toBe(f.now)
  f.advance(100)
  expect((await f.get(url, coach.token)).viewedAt).toBe(seen.viewedAt)
  const respond = { action: 'RESPOND', responseKind: 'ASSIST', revision: 1 }
  await f.patch(url, respond, token, 403)
  await f.patch(url, respond, coach.token)
  await f.patch(url, respond, coach.token, 409)
  const card = async (t: string) => (await f.get(queue, t)).find((r: Row) => r.user.id === id)
  expect((await card(coach.token)).status).toBe('SUPPORT_ARRANGED')
  expect((await card(d.token)).requests).toEqual([])
  await f.patch(
    url,
    { ...respond, revision: 2, responseKind: 'REPLY', responseText: '回应' },
    coach.token,
  )
  await f.patch(url, { ...respond, revision: 3, responseKind: 'DECLINE' }, coach.token)
  await f.patch(url, { revision: 4, action: 'WITHDRAW' }, token, 400)
  expect((await f.patch(url, { revision: 4, action: 'CLOSE' }, token)).status).toBe('CLOSED')
  expect((await card(coach.token)).status).toBe('NEEDS_ACTION')
  const y = await f.post(support, { ...create, supporterId: b.id }, token)
  expect((await f.get('/today', b.token)).supportSummary.pendingIncoming).toBe(1)
  await f.patch(support + '/' + y.id, { revision: 1, action: 'WITHDRAW' }, token)
  await f.get(support + '/' + y.id, b.token, 404)
  const z = await f.post(support, { ...create, supporterId: d.id }, token)
  await f.patch('/admin/users/' + d.id, { directorModules: [], isAdmin: true })
  await f.patch(support + '/' + z.id, respond, d.token, 401)
  await f.patch(support + '/' + z.id, respond, await f.login('Director', pass + '!'), 404)
  expect((await f.read(token)).submission).toEqual(before.submission)
  expect(f.db.all('select * from notification_logs')).toEqual([])
})

test('M2 团队仅限本班、成员自愿贡献、修订版本、撤下、集体行动与原报表一致', async () => {
  const { f, token, b } = await paired()
  const coach = await f.student('Coach', { isCoach: true })
  const v = await f.submit(token)
  f.set(start, '08:00')
  await f.toggle(token, v)
  const csv = await f.get(reports + '/export.csv')
  const body = {
    kind: 'CONTRIBUTION',
    moduleCode: 'career',
    goal: { goalLevel: 'L3', goalId: v.weekGoals[0].id, periodKey: start },
    outcomeSummary: '公开成果',
    helpToOthers: '分享方法',
  }
  await f.post(moments, body, b.token, 404)
  const x = await f.post(moments, body, token)
  const data = await f.get(team, b.token)
  expect(data.actions).toEqual({ total: 5, done: 1, progress: 20 })
  expect(data.moments[0]).toMatchObject({ goal: { content: '周目标' }, helpToOthers: '分享方法' })
  expect(data.partner.displayName).toBe('Alice')
  const url = moments + '/' + x.id
  await f.patch(url, { revision: 1, withdraw: true }, b.token, 404)
  await f.patch(url, { revision: 1, outcomeSummary: '新的说明' }, token)
  await f.patch(url, { revision: 1, withdraw: true }, token, 409)
  expect((await f.get(team, coach.token)).moments[0].outcomeSummary).toBe('新的说明')
  await f.patch(url, { revision: 2, withdraw: true }, token)
  expect((await f.get(team)).moments).toEqual([])
  expect(await f.get(reports + '/export.csv')).toBe(csv)
  await f.post('/admin/terms', {
    name: '另一期',
    isConfirmed: true,
    startDate: plus(100),
    endDate: plus(145),
  })
  await f.get('/terms/2/team', token, 403)
  await f.post('/admin/terms/2/members',{userId:coach.id,isCoach:true})
  await f.get('/terms/2/team', coach.token)
})
test('M2 成果层级分开、多人多周去重、原 CSV 与成绩不变、导出隐私及封存时点', async () => {
  const { f, token, id } = await ready()
  const b = await f.student('Bob', { directorModules: ['career'] }),
    coach = await f.student('Coach', { isCoach: true }),
    peer = await f.student('Other')
  const x = await f.submit(token)
  await f.submit(b.token)
  f.set(start, '08:00')
  const original = await f.get(reports + '/export.csv')
  const p = await f.post(pairs, { inviteeId: b.id }, token)
  await f.patch(pairs + '/' + p.id, { action: 'ACCEPT', revision: 1 }, b.token)
  await f.put(reflection, { summary: '秘密心得' }, token)
  await f.put('/growth-vision', { revision: 0, content: '秘密愿景' }, token)
  await f.post(support, { supporterId: b.id, needText: '秘密交流' }, token)
  const obs = {
    goalLevel: 'L3',
    periodKey: start,
    goalId: x.weekGoals[0].id,
    revision: 0,
    actualOutcome: '成果长文',
    evidenceNote: '秘密证据',
    outcomeStatus: 'PARTIAL',
  }
  await f.put(outcomes, obs, token)
  expect(await f.get(reports + '/export.csv')).toBe(original)
  const summary = await f.get(progress, peer.token)
  expect(JSON.stringify(summary)).not.toContain('成果长文')
  const group = (l: string, k: string) =>
    summary.groups.find((g: Row) => g.goalLevel === l && g.periodKey === k)
  expect(group('L1', '')).toMatchObject({ totalGoals: 2, unrecordedCount: 2 })
  expect(group('L2', '2027-01').totalGoals).toBe(2)
  expect(group('L3', start)).toMatchObject({
    totalGoals: 2,
    partialCount: 1,
    recordedCount: 1,
    sealTimeCount: 1,
    unrecordedCount: 1,
  })
  await f.get(progress + '?userId=' + id, peer.token, 403)
  await f.get(progress + '/export', peer.token, 403)
  await f.get(queue, peer.token, 403)
  expect(JSON.stringify(await f.get(progress + '?userId=' + id, coach.token))).toContain('成果长文')
  const readCounts = async () => {
    const spy = vi.spyOn(f.db.raw, 'prepare')
    const counts = []
    for (const path of [progress, progress + '/export', queue, team, reviews]) {
      spy.mockClear()
      await f.get(path, path === reviews ? token : coach.token)
      counts.push(spy.mock.calls.length)
    }
    spy.mockRestore()
    return counts
  }
  const counts = await readCounts()
  const another = await f.student('Another')
  await f.submit(another.token)
  expect(await readCounts()).toEqual(counts)
  f.set(plus(5))
  await f.read(token)
  f.advance(1)
  await f.put(outcomes, { ...obs, revision: 1, outcomeStatus: 'ACHIEVED' }, token)
  const next = await f.get(progress)
  expect(next.groups.find((g: Row) => g.periodKey === start)).toMatchObject({
    postSealCount: 1,
    achievedCount: 1,
    sealTimeCount: 0,
  })
  const csv = await f.get(progress + '/export', b.token)
  expect(csv).toContain('封存后补充')
  expect(csv).toContain('当前启用学员')
  expect(csv).not.toContain('秘密')
  expect(next.groups[0].totalGoals).toBe(3)
})
test('M2 全周实际完成才标为完成，关闭跟进和请求不能代打卡', async () => {
  const { f, token, id } = await ready()
  const coach = await f.student('Coach', { isCoach: true })
  let x = await f.submit(token)
  for (let i = 0; i < 5; i++) {
    f.set(plus(i), '12:00')
    await f.toggle(token, x, i)
    x = await f.read(token)
  }
  expect((await f.get(queue, coach.token)).find((r: Row) => r.user.id === id).status).toBe('COMPLETED')
})
test('M2 模拟双群承诺引导，保留名单、真实数字、@ 与去重，隔离私密文本', async () => {
  const sent: Row[] = []
  const f = await fixture(async (_, p) => {
    sent.push(p as Row)
    return 'SUCCESS'
  })
  await f.init()
  const a = await f.student('Alice', { mobile: '13800000001' })
  const d = await f.student('Director', { ...director, mobile: '13800000002' })
  await f.config({ studentWebhookUrl: hook, directorWebhookUrl: hook + '2' })
  await f.term()
  f.set(start, '08:00')
  await f.put(reflection, { summary: '秘密心得' }, a.token)
  await f.post(support, { supporterId: d.id, needText: '秘密交流' }, a.token)
  for (const time of ['09:00', '10:00', '22:00']) {
    f.set(start, time)
    await f.get(reports + '/panorama')
    await f.scheduler.queue.drain()
  }
  f.set(plus(5))
  await f.get(reports + '/panorama')
  await f.scheduler.queue.drain()
  const count = sent.length
  await f.get(reports + '/panorama')
  await f.scheduler.queue.drain()
  expect(sent.length).toBe(count)
  const bodies = sent.filter((x) => x.markdown).map((x) => x.markdown.content)
  for (const title of ['本周承诺提醒', '本周承诺截止检核', '今日行动检核', '本周承诺与行动封存总结'])
    expect(bodies.filter((x) => x.includes(title))).toHaveLength(2)
  expect(bodies.join('')).toContain('Alice 逾期未交')
  expect(bodies.join('')).toContain('请对应支持者')
  expect(bodies.join('')).toContain('请回到今日行动')
  expect(JSON.stringify(sent)).not.toContain('秘密')
  for (const mobile of ['13800000001', '13800000002'])
    expect(sent.some((x) => x.text?.mentioned_mobile_list.includes(mobile))).toBe(true)
})

test('M2 多周封存读有效修订，目标与成果单独授权、撤权，跨周同名上级目标去重', async () => {
  const { f, token, id, b } = await paired()
  const d = await f.student('Director', director)
  const x = await f.submit(token)
  const g = { goalLevel: 'L3', periodKey: start, goalId: x.weekGoals[0].id }
  await f.put(
    outcomes,
    { ...g, revision: 0, outcomeStatus: 'NOT_YET', actualOutcome: '未共享记录' },
    token,
  )
  await f.patch(base + '/sharing', { ...g, kind: 'GOAL', sharedWithPartner: true }, token)
  f.set(plus(5))
  const w = await f.read(token)
  expect((await f.get(shared, b.token)).outcomes).toEqual([])
  await f.patch(base + '/sharing', { ...g, kind: 'OUTCOME', sharedWithPartner: true }, token)
  expect((await f.get(shared, b.token)).outcomes[0].actualOutcome).toBe('未共享记录')
  await f.patch(base + '/sharing', { ...g, kind: 'OUTCOME', sharedWithPartner: false }, token)
  await f.patch(base + '/sharing', { ...g, kind: 'GOAL', sharedWithPartner: false }, token)
  const keep = ({ id, content }: Row) => ({ id, content })
  await f.submit(token, plus(7), {
    termGoals: x.termGoals.map(keep),
    monthGoals: x.monthGoals.map(keep),
  })
  f.set(plus(12))
  expect((await f.read(token, plus(7))).isSealed).toBe(true)
  const api = reports + '/snapshots/' + w.snapshotId + '/revisions'
  const body = {
    prevRevisionNo: 0,
    reason: '核对',
    weekGoals: [...x.weekGoals.map(keep), { content: '补录历史' }],
  }
  const preview = await f.post(api + '/preview', body, d.token)
  await f.post(api, { ...body, previewVersion: preview.previewVersion, confirmedTaskIds: [] }, d.token)
  const summary = await f.get(progress + '?userId=' + id, d.token)
  expect(summary.groups.find((x: Row) => x.goalLevel === 'L1').totalGoals).toBe(1)
  expect(summary.groups.find((x: Row) => x.periodKey === '2027-01').totalGoals).toBe(1)
  expect(summary.groups.find((x: Row) => x.periodKey === start)).toMatchObject({
    totalGoals: 2,
    notYetCount: 1,
    unrecordedCount: 1,
  })
  expect(summary.goals.some((x: Row) => x.content === '补录历史')).toBe(true)
  expect(await f.get(shared, b.token)).toMatchObject({ goals: [], outcomes: [] })
})
test('M2 已关闭板块停止共享，发起、待回应与跨班访问即时复核', async () => {
  const { f, token, id, b } = await paired()
  await f.config({ isEnabled: true }, '/admin/modules/family')
  const x = await f.read(token)
  await f.put(
    base + '/term-goals',
    { termGoalsVersion: x.termGoalsVersion, termGoals: [{ content: '事业', sharedWithPartner: true }] },
    token,
  )
  expect((await f.get(shared, b.token)).goals).toHaveLength(1)
  const r = await f.post(support, { moduleCode: 'career', supporterId: b.id, needText: '帮助' }, token)
  await f.config({ isEnabled: false })
  expect((await f.get(shared, b.token)).goals).toEqual([])
  await f.patch(
    support + '/' + r.id,
    { revision: 1, action: 'RESPOND', responseKind: 'ASSIST' },
    b.token,
    404,
  )
  await f.post(support, { moduleCode: 'career', supporterId: id, needText: '帮助' }, b.token, 403)
  await f.get(shared + '?termId=9999', token, 404)
})

test.each([
  ['L1', 'termGoals', '', base + '/term-goals'],
  ['L2', 'monthGoals', '2027-01', base + '/months/2027-01/goals'],
  ['L3', 'weekGoals', start, week + '/goals'],
])('P1-01 %s 双窗口撤权、仅改正文、主动重授权与流水隔离', async (goalLevel, field, periodKey, url) => {
  const { f, token, b } = await paired()
  const x = await f.submit(token, start, {
    [field]: [
      { content: '原目标', sharedWithPartner: true, ...(goalLevel === 'L3' ? { clientId: 'g' } : {}) },
    ],
  })
  const goal = x[field][0]
  const locator = { goalLevel, periodKey, goalId: goal.id }
  const first = (
    await f.put(
      outcomes,
      { ...locator, revision: 0, actualOutcome: '原成果', sharedWithPartner: true },
      token,
    )
  ).currentOutcome
  const editGoal = (w: Row, auth: Row) => ({
    ...(goalLevel === 'L3' ? { revision: w.revision } : { [field + 'Version']: w[field + 'Version'] }),
    [field]: [{ id: goal.id, content: '新目标', ...auth }],
  })
  const editOutcome = { ...locator, revision: first.revision, actualOutcome: '新成果' }
  const toggle = (kind: string, sharedWithPartner: boolean, shareRevision?: number, status = 200) =>
    f.patch(base + '/sharing', { ...locator, kind, sharedWithPartner, shareRevision }, token, status)
  const hidden = async () =>
    expect(await f.get(shared, b.token)).toMatchObject({ goals: [], outcomes: [] })
  const before = await f.get(shared, b.token)
  expect(before.goals).toHaveLength(1)
  expect(before.outcomes).toHaveLength(1)
  const revoked = await toggle('GOAL', false)
  const revokedResult = await toggle('OUTCOME', false, first.shareRevision)
  await hidden()
  for (const legacy of [true, false]) {
    const stale = editGoal(x, {
      sharedWithPartner: true,
      ...(legacy ? {} : { shareRevision: goal.shareRevision }),
    })
    expect(await f.put(url, stale, token, 409)).toBe('VERSION_CONFLICT')
    expect(
      await f.put(
        outcomes,
        {
          ...editOutcome,
          sharedWithPartner: true,
          ...(legacy ? {} : { shareRevision: first.shareRevision }),
        },
        token,
        409,
      ),
    ).toBe('VERSION_CONFLICT')
    const combined =
      goalLevel === 'L3'
        ? stale
        : {
            ...stale,
            termId: 1,
            yearMonth: '2027-01',
            termGoalsVersion: x.termGoalsVersion,
            monthGoalsVersion: x.monthGoalsVersion,
          }
    expect(await f.put(goalLevel === 'L3' ? week : base + '/upper-goals', combined, token, 409)).toBe(
      'VERSION_CONFLICT',
    )
    await hidden()
  }
  expect(revoked.shareRevision).toBe(goal.shareRevision + 1)
  expect(revokedResult.shareRevision).toBe(first.shareRevision + 1)
  for (const grant of [revoked, revokedResult]) {
    const res = await f.app.inject({
      method: 'PATCH',
      url: '/api/v1' + base + '/sharing',
      headers: { authorization: 'Bearer ' + token },
      payload: {
        ...locator,
        kind: grant.kind,
        shareRevision: grant.shareRevision - 1,
        sharedWithPartner: true,
      },
    })
    expect(res.statusCode).toBe(409)
    expect(res.json()).toMatchObject({
      code: 'VERSION_CONFLICT',
      data: { sharedWithPartner: false, shareRevision: grant.shareRevision },
    })
  }
  const saved = await f.put(url, editGoal(x, {}), token)
  expect(saved[field][0]).toMatchObject({
    content: '新目标',
    sharedWithPartner: false,
    shareRevision: revoked.shareRevision,
  })
  const result = (await f.put(outcomes, editOutcome, token)).currentOutcome
  expect(result).toMatchObject({
    actualOutcome: '新成果',
    sharedWithPartner: false,
    shareRevision: revokedResult.shareRevision,
  })
  await hidden()
  const history = () => f.db.all('select * from goal_outcome_revisions')
  const log = history()
  expect(log).toHaveLength(2)
  for (const [grant, old] of [
    [revoked, goal],
    [revokedResult, first],
  ]) {
    expect(await toggle(grant.kind, true, old.shareRevision, 409)).toBe('VERSION_CONFLICT')
    expect(await toggle(grant.kind, true, grant.shareRevision)).toMatchObject({
      sharedWithPartner: true,
      shareRevision: grant.shareRevision + 1,
    })
  }
  expect(history()).toEqual(log)
  expect(await f.get(shared, b.token)).toMatchObject({
    goals: [{ content: '新目标' }],
    outcomes: [{ actualOutcome: '新成果' }],
  })
  const fresh = await f.read(token)
  const current = fresh[field][0]
  const viaPut = await f.put(
    url,
    editGoal(fresh, { sharedWithPartner: false, shareRevision: current.shareRevision }),
    token,
  )
  expect(viaPut[field][0].shareRevision).toBe(current.shareRevision + 1)
  const last = await f.put(
    outcomes,
    {
      ...editOutcome,
      revision: result.revision,
      actualOutcome: '再次记录',
      sharedWithPartner: false,
      shareRevision: current.currentOutcome.shareRevision,
    },
    token,
  )
  expect(last.currentOutcome.shareRevision).toBe(current.currentOutcome.shareRevision + 1)
  await hidden()
})
test('P1-01 成长愿景撤权仅阻止过期授权，另一窗口仍可保存正文', async () => {
  const { f, token, b } = await paired()
  const path = '/growth-vision'
  const old = await f.put(path, { revision: 0, content: '原愿景', sharedWithPartner: true }, token)
  const revoked = await f.put(path, { revision: old.revision, sharedWithPartner: false }, token)
  expect(
    await f.put(
      path,
      { revision: old.revision, content: '旧窗口', sharedWithPartner: true },
      token,
      409,
    ),
  ).toBe('VERSION_CONFLICT')
  expect((await f.get(shared, b.token)).growthVision).toBeNull()
  expect(revoked.shareRevision).toBe(old.shareRevision + 1)
  expect(revoked.revision).toBe(old.revision)
  const stale = { revision: old.revision, content: '新愿景文字', sharedWithPartner: true }
  expect(await f.put(path, { ...stale, shareRevision: old.shareRevision }, token, 409)).toBe(
    'VERSION_CONFLICT',
  )
  expect(await f.get(path, token)).toEqual(revoked)
  const edited = await f.put(path, { revision: old.revision, content: stale.content }, token)
  expect(edited).toMatchObject({
    content: stale.content,
    revision: old.revision + 1,
    sharedWithPartner: false,
    shareRevision: revoked.shareRevision,
  })
  expect((await f.get(shared, b.token)).growthVision).toBeNull()
  expect(await f.put(path, { ...stale, revision: edited.revision }, token, 409)).toBe('VERSION_CONFLICT')
  const latest = await f.get(path, token)
  const granted = await f.put(
    path,
    { shareRevision: latest.shareRevision, sharedWithPartner: true },
    token,
  )
  expect(granted).toMatchObject({
    revision: edited.revision,
    sharedWithPartner: true,
    shareRevision: latest.shareRevision + 1,
  })
  expect((await f.get(shared, b.token)).growthVision).toBe(edited.content)
  const closed = await f.put(
    path,
    {
      content: edited.content,
      revision: old.revision,
      shareRevision: granted.shareRevision,
      sharedWithPartner: false,
    },
    token,
  )
  expect(closed).toMatchObject({
    revision: edited.revision,
    shareRevision: granted.shareRevision + 1,
    sharedWithPartner: false,
  })
  expect(
    await f.put(
      path,
      {
        revision: old.revision,
        content: '过期正文',
        shareRevision: closed.shareRevision,
        sharedWithPartner: true,
      },
      token,
      409,
    ),
  ).toBe('VERSION_CONFLICT')
  expect(await f.get(path, token)).toEqual(closed)
})

test('成长愿景可先授权，首份正文仍从版本 0 开始', async () => {
  const { f, token } = await ready()
  const path = '/growth-vision'
  const granted = await f.put(path, { shareRevision: 0, sharedWithPartner: true }, token)
  expect(granted).toMatchObject({ revision: 0, shareRevision: 1, content: '' })
  expect(await f.put(path, { shareRevision: 0, sharedWithPartner: false }, token, 409)).toBe(
    'VERSION_CONFLICT',
  )
  const saved = await f.put(path, { revision: 0, content: '我的愿景' }, token)
  expect(saved).toMatchObject({ revision: 1, shareRevision: 1, sharedWithPartner: true })
  expect(await f.put(path, { revision: 1, content: saved.content }, token)).toEqual(saved)
})

test('P1-01 快照独有的历史目标撤权后，重启仍拒绝旧授权版本', async () => {
  const { f, token, b } = await paired()
  const d = await f.student('Director', director)
  await f.submit(token)
  f.set(plus(5))
  const w = await f.read(token)
  const api = reports + '/snapshots/' + w.snapshotId + '/revisions'
  const body = {
    prevRevisionNo: 0,
    reason: '补录历史',
    weekGoals: [
      ...w.weekGoals.map(({ id, content }: Row) => ({ id, content })),
      { content: '历史独有' },
    ],
  }
  const preview = await f.post(api + '/preview', body, d.token)
  await f.post(api, { ...body, previewVersion: preview.previewVersion, confirmedTaskIds: [] }, d.token)
  const read = async () => (await f.read(token)).weekGoals.find((g: Row) => g.content === '历史独有')
  const g = await read()
  expect(g.shareRevision).toBe(0)
  const url = base + '/sharing'
  const grant = {
    kind: 'GOAL',
    goalLevel: 'L3',
    periodKey: start,
    goalId: g.id,
    sharedWithPartner: true,
    shareRevision: 0,
  }
  await f.patch(url, grant, token)
  const stale = { ...grant, shareRevision: 1 }
  await f.patch(url, { ...stale, sharedWithPartner: false }, token)
  await f.restart()
  expect(await read()).toMatchObject({ shareRevision: 2, sharedWithPartner: false })
  expect(await f.patch(url, stale, token, 409)).toBe('VERSION_CONFLICT')
  expect((await f.get(shared, b.token)).goals).toEqual([])
  expect((await f.get(outcomes, token)).find((r: Row) => r.content === '历史独有')).toMatchObject({
    shareRevision: 2,
    sharedWithPartner: false,
  })
})
