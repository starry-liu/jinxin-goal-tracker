import { test, expect, vi } from 'vitest'
import { ready, plan, base, reports, start, plus } from './fixture'
import type { Row } from '../src/server/core'
type F = Awaited<ReturnType<typeof ready>>['f']
const term = '/terms/1',
  admin = '/admin' + term,
  flags = admin + '/features',
  timeline = term + '/growth-timeline',
  summary = term + '/growth-summary',
  vision = '/growth-vision',
  pairs = '/partner-pairs',
  support = '/support-requests',
  moments = term + '/moments',
  week = base + '/week/' + start,
  goals = week + '/goals',
  reflection = week + '/reflection',
  comments = week + '/followups',
  queue = reports + '/support-queue',
  outcome = base + '/outcomes',
  sharing = base + '/sharing'
const director = { isStudent: false, directorModules: ['career'] }
async function flip(f: F, patch: Row) {
  return f.put(flags, { revision: (await f.get(flags)).revision, ...patch })
}
async function change(f: F, userId: number, patch: Row) {
  const body = { userId, ...patch }
  const { previewVersion } = await f.post(admin + '/members/preview', body)
  await f.put(admin + '/members', { ...body, previewVersion })
}
const five = Array.from({ length: 5 }, (_, i) => ({
  clientId: i ? 'g' + i : 'g',
  content: '同名承诺',
  noActionNeeded: i === 1,
}))
const key = (x: Row) => ({ goalLevel: 'L3', periodKey: start, goalId: x.weekGoals[0].id })
test('伙伴关闭时拒绝邀请、接受、读取及所有新增授权，允许原正文编辑、撤权与解除', async () => {
  const { f, token, id } = await ready()
  f.set(start, '08:00')
  const b = await f.student('Buddy'),
    d = await f.student('Third'),
    e = await f.student('Fourth')
  const p = await f.post(pairs, { inviteeId: b.id }, token)
  await f.patch(pairs + '/' + p.id, { action: 'ACCEPT', revision: 1 }, b.token)
  const pending = await f.post(pairs, { inviteeId: e.id }, d.token)
  const w = await f.submit(token, start, { weekGoals: [{ ...five[0], sharedWithPartner: true }] })
  const g = key(w)
  await f.put(vision, { revision: 0, content: '个人', sharedWithPartner: true }, token)
  await f.put(
    outcome,
    { ...g, revision: 0, outcomeStatus: 'PARTIAL', sharedWithPartner: true },
    token,
  )
  expect((await f.get(pairs + '/shared', b.token)).goals).toHaveLength(1)
  expect(await f.get(flags)).toMatchObject({
    journeyEnabled: true,
    supportEnabled: true,
    partnersEnabled: true,
    momentsEnabled: true,
    reflectionsEnabled: true,
  })
  await flip(f, { partnersEnabled: false })
  await f.post(pairs, { inviteeId: e.id }, d.token, 403)
  await f.post('/admin' + pairs, { inviterId: d.id, inviteeId: e.id }, undefined, 403)
  await f.patch(pairs + '/' + pending.id, { action: 'ACCEPT', revision: 1 }, e.token, 403)
  await f.patch(pairs + '/' + pending.id, { action: 'DECLINE', revision: 1 }, e.token)
  await f.get(pairs + '/shared', b.token, 403)
  expect((await f.get(term + '/team', token)).partner).toBeNull()
  const res = await f.put(
    goals,
    { revision: w.revision, weekGoals: [{ id: g.goalId, content: '改正文' }] },
    token,
  )
  expect(res.weekGoals[0].sharedWithPartner).toBe(true)
  await f.put(vision, { revision: 1, content: '新正文' }, token)
  await f.put(outcome, { ...g, revision: 1, actualOutcome: '结果' }, token)
  for (const kind of ['GOAL', 'OUTCOME']) {
    await f.patch(sharing, { ...g, kind, sharedWithPartner: false }, token)
    await f.patch(sharing, { ...g, kind, sharedWithPartner: true }, token, 403)
  }
  await f.put(
    outcome,
    { ...g, revision: 2, actualOutcome: '重开', sharedWithPartner: true },
    token,
    403,
  )
  await f.put(vision, { sharedWithPartner: false, shareRevision: 1 }, token)
  await f.put(vision, { sharedWithPartner: true, shareRevision: 2 }, token, 403)
  await f.put(
    goals,
    {
      revision: res.revision,
      weekGoals: [{ id: g.goalId, content: '新增授权', sharedWithPartner: true }],
    },
    token,
    403,
  )
  await f.put(
    base + '/term-goals',
    {
      termGoalsVersion: w.termGoalsVersion,
      termGoals: [{ content: '新', sharedWithPartner: true }],
    },
    token,
    403,
  )
  await f.patch(pairs + '/' + p.id, { action: 'END', revision: 2 }, token)
  await flip(f, { partnersEnabled: true })
  await f.get(pairs + '/shared', b.token, 403)
  expect((await f.read(token)).weekProgress).toBe(w.weekProgress)
})
test('支持关闭只保留在途事项，动态关闭后作者能撤下，重新开启不复活', async () => {
  const { f, token } = await ready()
  const coach = await f.student('Coach', { isCoach: true })
  const create = { supporterId: coach.id, needText: '私信' }
  const a = await f.post(support, create, token),
    b = await f.post(support, create, token)
  const item = await f.post(moments, { kind: 'MOMENT', outcomeSummary: '突破' }, token)
  expect((await f.get('/today', token)).recentMoments).toHaveLength(1)
  await flip(f, { supportEnabled: false, momentsEnabled: false })
  await f.post(support, create, token, 403)
  expect(await f.get(support + '/candidates', token)).toEqual([])
  expect(await f.get(support, coach.token)).toHaveLength(2)
  expect((await f.get(support + '/' + a.id, coach.token)).needText).toBe('私信')
  await f.patch(
    support + '/' + a.id,
    { revision: 1, action: 'RESPOND', responseKind: 'ASSIST' },
    coach.token,
  )
  await f.patch(support + '/' + a.id, { revision: 2, action: 'CLOSE' }, token)
  await f.patch(support + '/' + b.id, { revision: 1, action: 'WITHDRAW' }, token)
  await f.post(moments, { kind: 'CONTRIBUTION', outcomeSummary: '新' }, token, 403)
  await f.patch(moments + '/' + item.id, { revision: 1, outcomeSummary: '改' }, token, 403)
  expect(await f.get(term + '/team', token)).toMatchObject({
    features: { momentsEnabled: false },
    moments: [],
  })
  expect((await f.get('/today', token)).recentMoments).toEqual([])
  await f.patch(moments + '/' + item.id, { revision: 1, withdraw: true }, token)
  await flip(f, { momentsEnabled: true, supportEnabled: true })
  expect((await f.get(term + '/team', token)).moments).toEqual([])
  expect(f.db.one('select withdrawn_at from team_moments')?.withdrawnAt).toBe(f.now)
  await f.post(support, create, token)
})
test('复盘停写与跟进结项、成长历程停用不影响班级旅程和原记录', async () => {
  const { f, token, id } = await ready()
  const coach = await f.student('Coach', { isCoach: true })
  f.set(start, '08:00')
  await f.put(reflection, { summary: '原复盘' }, token)
  const body = { userId: id, content: '原反馈', followupStatus: 'FOLLOWING' }
  const r = await f.post(comments, body, coach.token)
  const url = base + '/followups/' + r.followups[0].id
  await flip(f, { reflectionsEnabled: false, journeyEnabled: false })
  for (const p of [timeline, summary]) expect(await f.get(p, token, 403)).toBe('FEATURE_DISABLED')
  expect((await f.get('/today', token)).journey.status).toBe('ACTIVE')
  await f.put(reflection, { revision: 1, summary: '改' }, token, 403)
  await f.post(comments, body, coach.token, 403)
  await f.patch(url, { revision: 1, followupStatus: 'RESOLVED', content: '偷改' }, coach.token, 403)
  await f.patch(url, { revision: 1, followupStatus: 'RESOLVED' }, coach.token)
  await f.patch(url, { revision: 2, followupStatus: 'FOLLOWING' }, coach.token, 403)
  for (const t of [token, coach.token])
    expect((await f.get(base + '/reviews?userId=' + id, t))[0]).toMatchObject({
      reflection: { summary: '原复盘' },
      followups: [{ followupStatus: 'RESOLVED', content: '原反馈' }],
    })
  expect((await f.get(queue, coach.token)).find((x: Row) => x.user.id === id)).toMatchObject({
    actionStatus: 'UNSUBMITTED',
    coachFollowupStatus: 'RESOLVED',
    status: 'NEEDS_ACTION',
  })
  await flip(f, { journeyEnabled: true, reflectionsEnabled: true })
  await f.put(reflection, { revision: 1, summary: '改' }, token)
  expect((await f.get(summary, token)).reflectionSummary.followupCount).toBe(1)
})
test('同名五条承诺只按外键统计，免拆省略保留、锁后总监修订、封周与复制', async () => {
  const { f, id, token } = await ready()
  const d = await f.student('Director', director)
  f.set(start, '08:00')
  let w = await f.submit(token, start, { weekGoals: five })
  const rows = w.weekGoals.map(({ id, content }: Row) => ({ id, content }))
  const save = (x: Row, extra: Row = {}, who = token, status = 200) =>
    f.put(goals, { revision: x.revision, weekGoals: rows, ...extra }, who, status)
  w = await save(w)
  await f.toggle(token, w)
  const current = await f.read(token)
  for (const list of [
    current.weekGoals,
    (await f.get('/today', token)).modules[0].weekCommitments,
    (await f.get(base + '/panorama', token)).weeks[0].weekGoals,
  ]) {
    expect(list[0]).toMatchObject({
      actionLinkLabel: '有效行动 1/5',
      effectiveTaskCount: 5,
      doneTaskCount: 1,
      actionLinkState: 'LINKED',
      canArrangeAction: true,
    })
    expect(list[1]).toMatchObject({
      noActionNeeded: true,
      actionLinkLabel: '暂无关联行动',
      needsActionPlan: false,
    })
    expect(
      list
        .slice(2)
        .every((g: Row) => g.needsActionPlan && g.actionLinkLabel === '尚未安排有效行动'),
    ).toBe(true)
  }
  expect(current.weekProgress).toBe(20)
  await f.put(
    base + '/term-goals',
    {
      termGoalsVersion: w.termGoalsVersion,
      termGoals: [{ content: '非法', noActionNeeded: true }],
    },
    token,
    400,
  )
  await f.put(
    goals,
    { revision: current.revision, weekGoals: [{ content: '错', noActionNeeded: 1 }] },
    token,
    400,
  )
  f.set(start, '11:00')
  rows[2].noActionNeeded = true
  await save(current, {}, token, 409)
  await save(current, { targetUserId: id, reason: '仅调整免拆' }, d.token)
  f.set(plus(5))
  w = await f.read(token)
  expect(w.weekGoals[2]).toMatchObject({ noActionNeeded: true, canArrangeAction: false })
  const before = f.db.one('select detail_json from weekly_snapshots where id=?', w.snapshotId)
  expect(JSON.parse(before!.detailJson).weekGoals[2].noActionNeeded).toBe(true)
  const path = reports + '/snapshots/' + w.snapshotId + '/revisions'
  rows[3].noActionNeeded = true
  const body = { prevRevisionNo: 0, reason: '核实免拆', weekGoals: rows }
  const prev = await f.post(path + '/preview', body, d.token)
  await f.post(
    path,
    { ...body, previewVersion: prev.previewVersion, confirmedTaskIds: [] },
    d.token,
  )
  expect((await f.read(token)).weekGoals[3].noActionNeeded).toBe(true)
  expect(f.db.one('select detail_json from weekly_snapshots where id=?', w.snapshotId)).toEqual(
    before,
  )
  const next = base + '/week/' + plus(7)
  const p = await f.get(next + '/copy-preview', token)
  await f.post(
    next + '/copy-apply',
    {
      revision: p.revision,
      previewVersion: p.previewVersion,
      goalIds: p.goalsToAdd.map((g: Row) => g.sourceKey),
      taskIds: [],
    },
    token,
  )
  expect((await f.read(token, plus(7))).weekGoals.map((g: Row) => g.noActionNeeded)).toEqual([
    false,
    true,
    true,
    true,
    false,
  ])
})
test('队列行动、反馈、求助独立，完成后待回应优先且不泄露给其他督导', async () => {
  const { f, id, token } = await ready()
  const coach = await f.student('Coach', { isCoach: true })
  const card = async (t: string) => (await f.get(queue, t)).find((x: Row) => x.user.id === id)
  let w = await f.submit(token, start, { weekGoals: five })
  f.set(start, '08:00')
  expect(await card(coach.token)).toMatchObject({
    unplannedCommitmentCount: 3,
    actionStatus: 'IN_PROGRESS',
    coachFollowupStatus: 'NONE',
  })
  for (let i = 0; i < 5; i++) {
    f.set(plus(i), '12:00')
    await f.toggle(token, w, i)
    w = await f.read(token)
  }
  const req = await f.post(support, { needText: '请帮助', supporterId: coach.id }, token)
  expect(await card(coach.token)).toMatchObject({
    actionStatus: 'COMPLETED',
    status: 'NEEDS_ACTION',
    supportRequestStatus: 'PENDING',
    requests: [{ id: req.id }],
  })
  expect(await card(f.token)).toMatchObject({ requests: [], status: 'COMPLETED' })
  await f.patch(
    support + '/' + req.id,
    { revision: 1, action: 'RESPOND', responseKind: 'ASSIST' },
    coach.token,
  )
  expect(await card(coach.token)).toMatchObject({
    status: 'SUPPORT_ARRANGED',
    supportRequestStatus: 'RESPONDED',
  })
  await f.patch(support + '/' + req.id, { revision: 2, action: 'CLOSE' }, token)
  expect(await card(coach.token)).toMatchObject({
    status: 'COMPLETED',
    supportRequestStatus: 'NONE',
  })
})

test('七类真实历程、同毫秒分页、板块裁剪与跨班拒绝，行动和成果独立按里程碑截取', async () => {
  const { f, token, id } = await ready()
  await f.config({ isEnabled: true }, '/admin/modules/family')
  const coach = await f.student('Coach', { isCoach: true }),
    other = await f.student('Other', { isCoach: true }),
    peer = await f.student('Peer'),
    d = await f.student('Director', director)
  f.set(start, '08:00')
  const w = await f.submit(token, start, { weekGoals: five })
  await f.toggle(token, w)
  const g = key(w)
  await f.put(vision, { revision: 0, content: '本人愿景' }, token)
  await f.put(
    reflection,
    { summary: '实际收获', discoveries: '新发现', nextAdjustments: '调整' },
    token,
  )
  await f.put('/workbench/family/week/' + start + '/reflection', { summary: '家庭秘密' }, token)
  await f.post(comments, { userId: id, observation: '教练观察' }, coach.token)
  await f.post(
    support,
    { supporterId: coach.id, moduleCode: 'career', needText: '两人私信' },
    token,
  )
  await f.post(moments, { kind: 'CONTRIBUTION', outcomeSummary: '团队贡献' }, token)
  await f.put(
    outcome,
    {
      ...g,
      actualOutcome: '已推进',
      revision: 0,
      outcomeStatus: 'PARTIAL',
      nextStepNote: '下一步',
      occurredDate: start,
    },
    token,
  )
  expect(
    (await f.get('/today', token)).modules.find((x: Row) => x.moduleCode === 'career')
      .weekCommitments[0],
  ).toMatchObject({ nextStepNote: '下一步', outcomeStatus: 'PARTIAL' })
  const draft = await f.put(
    base + '/week/' + plus(14) + '/goals',
    { revision: 0, weekGoals: [{ content: '未交草稿' }] },
    token,
  )
  await f.put(
    outcome,
    {
      goalLevel: 'L3',
      periodKey: plus(14),
      goalId: draft.weekGoals[0].id,
      revision: 0,
      actualOutcome: '草稿结果',
    },
    token,
  )
  const all = (await f.get(timeline, token)).items
  expect(new Set(all.map((x: Row) => x.type)).size).toBe(7)
  expect(JSON.stringify(all)).not.toContain('草稿')
  const pages: Row[] = []
  let cursor = ''
  do {
    const page = await f.get(timeline + '?limit=2&cursor=' + cursor, token)
    pages.push(...page.items)
    cursor = page.nextCursor
    expect(pages.length).toBeLessThanOrEqual(all.length)
  } while (cursor)
  expect(pages).toEqual(all)
  expect(
    (
      await f.get(
        timeline + '?moduleCode=career&yearMonth=2027-01&weekStart=' + start + '&type=REFLECTION',
        token,
      )
    ).items,
  ).toMatchObject([{ summary: '实际收获' }])
  expect((await f.get(timeline + '?yearMonth=2027-03', token)).items).toEqual([])
  expect((await f.get(timeline + '?weekStart=' + plus(7), token)).items).toEqual([])
  const query = '?userId=' + id
  for (const path of [summary, timeline]) {
    await f.get(path + query, peer.token, 403)
    await f.get(path + query + '&moduleCode=family', d.token, 403)
    const limited = JSON.stringify(await f.get(path + query, d.token))
    expect(limited).not.toMatch(/本人愿景|两人私信|家庭秘密|未交草稿/)
    for (const who of [other.token, f.token])
      expect(JSON.stringify(await f.get(path + query, who))).not.toMatch(/本人愿景|两人私信/)
  }
  expect(JSON.stringify(await f.get(timeline + query, coach.token))).toContain('两人私信')
  expect((await f.get(summary + query, coach.token)).vision).toBeNull()
  const ms = (
    await f.put(admin + '/culture', {
      milestones: [{ title: '首周', startDate: start, endDate: plus(4) }],
    })
  ).culture.milestones[0]
  f.set(plus(5))
  await f.read(token)
  f.advance(1)
  await f.put(outcome, { ...g, revision: 1, outcomeStatus: 'ACHIEVED' }, token)
  const versions = (await f.get(timeline + '?type=OUTCOME', token)).items
  expect(versions).toMatchObject([
    { revision: 2, sealPhase: 'POST_SEAL', goalTitle: '同名承诺' },
    { revision: 1, sealPhase: 'SEAL_TIME', occurredDate: start },
  ])
  const whole = await f.get(summary, token),
    stage = await f.get(summary + '?milestoneId=' + ms.id, token)
  expect(whole.outcomeSummary[2]).toMatchObject({
    totalGoals: 5,
    achievedCount: 1,
    unrecordedCount: 4,
    postSealCount: 1,
  })
  expect(stage.outcomeSummary[2]).toMatchObject({
    partialCount: 1,
    sealTimeCount: 1,
    postSealCount: 0,
  })
  expect(stage.actionSummary.modules.find((x: Row) => x.moduleCode === 'career')).toMatchObject({
    participatingWeeks: 1,
    total: 5,
    done: 1,
    onTimeWeeks: 1,
    termProgress: 1.7,
  })
  expect(whole.reflectionSummary).toMatchObject({ reflectionWeeks: 1, followupCount: 1 })
  expect(whole.contributionSummary).toHaveLength(1)
  expect(whole.vision.content).toBe('本人愿景')
  await f.post('/admin/terms', {
    name: '另一班',
    startDate: start,
    endDate: plus(27),
    isConfirmed: true,
  })
  await f.get('/terms/2/growth-summary?milestoneId=' + ms.id + '&userId=' + id, token, 403)
  await f.post('/admin/terms/2/members', { userId: id, isStudent: true })
  await f.get('/terms/2/growth-summary?milestoneId=' + ms.id, token, 404)
  expect((await f.get('/terms/2/growth-timeline', token)).items).toEqual([])
})
test.each(['EXITED', 'GRADUATED'])(
  '本人历史入口 %s ，无成果旧档案可读，批量查询不随条目数增加',
  async (memberStatus) => {
    const { f, id, token } = await ready()
    const peer = await f.student('Peer')
    f.set(start, '08:00')
    const counts = async () => {
      const spy = vi.spyOn(f.db.raw, 'prepare')
      const totals = []
      try {
        for (const path of [timeline, summary]) {
          spy.mockClear()
          await f.get(path, token)
          totals.push(spy.mock.calls.length)
        }
      } finally {
        spy.mockRestore()
      }
      return totals
    }
    await f.get(timeline, token)
    const baseline = await counts()
    await f.submit(token, start, { weekGoals: five })
    await f.put(reflection, { summary: '本周' }, token)
    f.set(plus(7), '08:00')
    await f.submit(token, plus(7))
    expect(await counts()).toEqual(baseline)
    f.set(plus(12))
    await f.read(token)
    await change(f, id, { memberStatus })
    if (memberStatus === 'EXITED') {
      for (const path of [timeline, summary]) await f.get(path, token, 403)
      await change(f, id, { allowExitedHistory: true })
    }
    for (const path of [timeline, summary]) await f.get(path + '?userId=' + peer.id, token, 403)
    expect((await f.get(timeline + '?type=COMMITMENT', token)).items.length).toBeGreaterThan(5)
    const s = await f.get(summary, token)
    expect(s.vision).toBeNull()
    expect(s.outcomeSummary[2]).toMatchObject({ unrecordedCount: 6, notYetCount: 0 })
  },
)
test('审计按班、操作者、日期和毫秒过滤，未知归属不推断，敏感正文不回显', async () => {
  const { f, id, token } = await ready()
  f.set(start, '08:30')
  await f.put(vision, { revision: 0, content: '私密内容' }, token)
  await f.put(reflection, { summary: '敏感复盘' }, token)
  const path = '/admin/audit-logs'
  const secret = 'passwordHash JWT https://qyapi.weixin.qq.com 私信'
  f.db.insert('audit_logs', {
    operatorId: id,
    action: 'LEGACY',
    targetType: 'user',
    targetId: String(id),
    createdAt: f.now,
    detailJson: JSON.stringify({ secret }),
  })
  const result = await f.get(
    path + '?termId=1&action=REFLECTION_SAVE&operatorId=' + id + '&from=' + start + '&to=' + start,
  )
  expect(result).toMatchObject([
    { termScope: 'TERM', termId: 1, termName: expect.any(String), operatorId: id },
  ])
  for (const scope of ['unknown', 'global']) {
    expect(
      await f.get(path + '?termId=' + scope + '&action=LEGACY&from=' + f.now + '&to=' + f.now),
    ).toMatchObject([{ termId: null, termScope: 'GLOBAL_OR_UNKNOWN' }])
  }
  expect(await f.get(path + '?termId=1&action=LEGACY')).toEqual([])
  expect(await f.get(path + '?from=' + (f.now + 1))).toEqual([])
  expect(JSON.stringify(await f.get(path))).not.toMatch(
    /私密内容|敏感复盘|私信|passwordHash|JWT|qyapi/,
  )
  await f.get(path, token, 403)
})

test.each([2, 4])('A3 宽限草稿跨日截止后仅关联剩余有效日，入班日偏移 %i', async (offset) => {
  const { f } = await ready()
  f.set(plus(offset), '14:00')
  const { token } = await f.student('Onboarding')
  const body = plan(await f.read(token))
  body.weekGoals.push({ clientId: 'rest', content: '后续承诺' })
  for (const task of body.dailyTasks.slice(1)) task.weekGoalClientId = 'rest'
  const draft = await f.put(week, { ...body, saveUpper: true }, token)
  expect(draft.weekGoals[0].effectiveTaskCount).toBe(1)
  f.set(plus(offset), '22:01')
  const remaining = offset === 2 ? [plus(3), plus(4)] : []
  const current = await f.read(token)
  expect(current.participation.editableDates).toEqual(remaining)
  const today = await f.get('/today', token)
  for (const list of [current.weekGoals, today.modules[0].weekCommitments]) {
    expect(list[0]).toMatchObject({
      effectiveTaskCount: 0,
      needsActionPlan: offset === 2,
      canArrangeAction: offset === 2,
      actionLinkLabel: offset === 2 ? '尚未安排有效行动' : '未参与',
    })
    expect(list[1].effectiveTaskCount).toBe(remaining.length)
  }
  const payload = { revision: current.revision }
  const confirmation = await f.confirmation(week + '/submit', payload, token, 'POST')
  expect(confirmation.taskIds).toEqual([draft.dailyTasks[0].id])
  expect((await f.read(token)).dailyTasks).toHaveLength(body.dailyTasks.length)
  const result = await f.post(
    week + '/submit',
    {
      ...payload,
      confirmedTaskIds: confirmation.taskIds,
      confirmationVersion: confirmation.confirmationVersion,
    },
    token,
  )
  expect(result.submission.isExempt).toBe(offset === 4)
  expect(result.participation.requiredDates).toEqual(remaining)
  if (offset === 2) {
    expect(result.weekGoals[0].needsActionPlan).toBe(true)
    expect(result.weekGoals[1].effectiveTaskCount).toBe(2)
  }
})

test('A3 历程仅给实际翻到正文的受邀教练和伙伴登记首读，过滤、总结及重复查看不改写', async () => {
  const { f, id, token } = await ready()
  f.set(start, '08:00')
  const coach = await f.student('Coach', { isCoach: true })
  const buddy = await f.student('Buddy')
  const pair = await f.post(pairs, { inviteeId: buddy.id }, token)
  await f.patch(pairs + '/' + pair.id, { action: 'ACCEPT', revision: 1 }, buddy.token)
  const send = (supporterId: number, needText: string) =>
    f.post(support, { supporterId, needText, moduleCode: 'career' }, token)
  const a = await send(coach.id, '第一条')
  f.set(start, '08:01')
  const b = await send(coach.id, '第二条')
  const p = await send(buddy.id, '伙伴请求')
  const read = async (x: Row) => f.get(support + '/' + x.id, token)
  const path = timeline + '?userId=' + id
  await f.get(summary + '?userId=' + id, coach.token)
  await f.get(timeline, token)
  for (const filter of ['type=COMMITMENT', 'moduleCode=family', 'weekStart=' + plus(7)])
    expect((await f.get(path + '&' + filter, coach.token)).items).toEqual([])
  for (const x of [a, b, p]) expect((await read(x)).viewedAt).toBeNull()
  const url = path + '&type=SUPPORT&limit=1'
  const first = await f.get(url, coach.token)
  const initial = f.now
  expect(first.items).toMatchObject([{ sourceId: b.id, summary: '第二条', viewedAt: initial }])
  expect((await read(a)).viewedAt).toBeNull()
  expect((await read(p)).viewedAt).toBeNull()
  expect(await read(b)).toMatchObject({ viewedAt: initial, revision: 1 })
  f.set(start, '08:02')
  expect((await f.get(url + '&cursor=' + first.nextCursor, coach.token)).items).toMatchObject([
    { sourceId: a.id, viewedAt: f.now },
  ])
  expect((await read(a)).viewedAt).toBe(f.now)
  expect((await f.get(timeline + '?type=SUPPORT', buddy.token)).items).toMatchObject([
    { sourceId: p.id, viewedAt: f.now },
  ])
  const partnerRead = f.now
  f.set(start, '08:03')
  expect((await f.get(url, coach.token)).items[0].viewedAt).toBe(initial)
  await f.get(pairs + '/shared', buddy.token)
  await f.get(support + '/' + b.id, coach.token)
  expect(await read(p)).toMatchObject({ viewedAt: partnerRead, revision: 1 })
  expect(await read(b)).toMatchObject({ viewedAt: initial, revision: 1 })
})

test('A3 同毫秒成果 11 版按数值倒序，每页三条不重不漏', async () => {
  const { f, token } = await ready()
  f.set(start, '08:00')
  const g = key(await f.submit(token))
  for (let revision = 0; revision < 11; revision++)
    await f.put(
      outcome,
      { ...g, revision, outcomeStatus: 'PARTIAL', actualOutcome: '记录' + revision },
      token,
    )
  const versions: number[] = []
  let cursor = ''
  do {
    const page = await f.get(timeline + '?type=OUTCOME&limit=3&cursor=' + cursor, token)
    versions.push(...page.items.map((x: Row) => x.revision))
    expect(versions.length).toBeLessThanOrEqual(11)
    cursor = page.nextCursor
  } while (cursor)
  expect(versions).toEqual([11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1])
})
