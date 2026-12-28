import { test, expect, vi } from 'vitest'
import { fixture, ready, start, base, plus, reports, edit, pass } from './fixture'
import { rewindV5 } from './legacy'
import type { Row } from '../src/server/core'
import { migrate } from '../src/server/db/migrate'
const week = base + '/week/' + start,
  outcome = base + '/outcomes',
  sharing = base + '/sharing',
  vision = '/growth-vision',
  admin = '/admin/terms',
  culture = admin + '/1/culture'
const director = { isStudent: false, directorModules: ['career'] }
const standard = {
  successCriteria: '签收确认',
  targetValue: 0,
  targetUnit: '次',
  sharedWithPartner: true,
}
const input = { ...standard, content: '推进' }
const locate = (goalId: number, goalLevel = 'L3', periodKey = start) => ({
  termId: 1,
  goalLevel,
  periodKey,
  goalId,
})
const observation = {
  revision: 0,
  outcomeStatus: 'PARTIAL',
  actualValue: 0,
  actualOutcome: '尚待确认',
  actualUnit: '人',
  evidenceNote: '回执',
  nextStepNote: '跟进',
  occurredDate: start,
}
const query = (g: Row) => '?' + new URLSearchParams(g)
test('M1-A v5 TP117 原库升级、复启、失败回滚、无默认文化和虚拟成果', async () => {
  const { f, token, id } = await ready()
  await f.put(admin, { id: 1, name: 'TP117' })
  const d = await f.student('director', director)
  f.set(start, '08:00')
  await f.toggle(token, await f.submit(token))
  await f.put(week + '/reflection', { summary: '心得' }, token)
  await f.post(week + '/followups', { userId: id, content: '肯定' }, d.token)
  await f.post(
    '/locks/career',
    {
      termId: 1,
      targetScope: 'USER',
      targetUserId: id,
      levels: ['L3'],
      action: 'LOCKED',
      weekStart: start,
      reason: '校验',
    },
    d.token,
  )
  f.set(plus(5))
  await f.read(token)
  const db = f.db
  rewindV5(db)
  db.run("update system_settings set value='自定标题' where key='system_title'")
  const tables = [
    'users',
    'terms',
    'module_configs',
    'module_directors',
    'week_rules',
    'participation_periods',
    'week_submissions',
    'daily_tasks',
    'weekly_snapshots',
    'weekly_reflections',
    'weekly_followups',
    'lock_overrides',
    'notification_logs',
  ]
  const read = () => Object.fromEntries(tables.map((t) => [t, db.all('select * from ' + t)]))
  const old = read()
  expect(old.weekly_snapshots).toHaveLength(1)
  // v6 adds only these empty fields to the complete v5 review rows.
  for (const r of old.weekly_reflections) r.discoveries = ''
  for (const r of old.weekly_followups)
    Object.assign(r, {
      observation: '',
      appreciation: '',
      question: '',
      suggestedNextStep: '',
      nextCheckinDate: null,
    })
  db.raw.exec('create table goal_outcomes (x integer)')
  expect(() => migrate(db, f.now)).toThrow()
  expect(db.raw.pragma('user_version', { simple: true })).toBe(5)
  db.raw.exec('drop table goal_outcomes')
  for (let i = 0; i < 2; i++) {
    migrate(db, f.now)
    expect(db.raw.pragma('user_version', { simple: true })).toBe(7)
    expect(read()).toEqual(old)
    expect(db.raw.pragma('foreign_key_check')).toEqual([])
    expect(db.raw.pragma('integrity_check', { simple: true })).toBe('ok')
    for (const name of [
      'term_cultures',
      'term_milestones',
      'goal_outcomes',
      'goal_outcome_revisions',
      'growth_visions',
    ])
      expect(db.all('select * from ' + name)).toEqual([])
    for (const name of ['term_goals', 'month_goals', 'week_goals'])
      expect(db.one('select * from ' + name)).toMatchObject({
        successCriteria: '',
        targetValue: null,
        targetUnit: '',
        sharedWithPartner: false,
      })
  }
  await f.restart()
  const x = await f.get('/auth/bootstrap', token)
  expect(x).toMatchObject({
    systemTitle: '自定标题',
    currentTerm: { name: 'TP117' },
    culture: { teamNickname: '', sharedVision: '', teamManifesto: '', termCode: '', milestones: [] },
  })
  expect(x.modules.filter((m: Row) => m.isEnabled).map((m: Row) => m.moduleCode)).toEqual(['career'])
  expect((await f.read(token)).weekGoals[0].currentOutcome.outcomeStatus).toBe('UNRECORDED')
  expect(() => f.db.run('delete from weekly_snapshots')).toThrow()
})
test('M1-B 品牌、可选提示、学期隔离、自然日及里程碑不更改考核', async () => {
  const f = await fixture()
  await f.init()
  const { token } = await f.student()
  expect(await f.get('/auth/bootstrap', token)).toMatchObject({ culture: null, journey: null })
  await f.term(start, plus(6))
  const calendar = () => f.db.all('select * from week_rules where term_id=1')
  const old = calendar()
  await f.put('/admin/brand', { title: '领袖行动', subtitle: 'LP', slogan: '行动' })
  const p = '/modules/family/prompts'
  expect((await f.get(p, token)).promptsEnabled).toBe(true)
  await f.put('/admin' + p, { goalPrompt: '陪伴', promptsEnabled: false })
  expect(await f.get(p, token)).toMatchObject({ goalPrompt: '陪伴', promptsEnabled: false })
  expect(f.db.one("select is_enabled from module_configs where module_code='family'")?.isEnabled).toBe(
    false,
  )
  const milestone = { title: '首周', startDate: start, endDate: plus(3) }
  for (const ms of [
    [{ ...milestone, startDate: '2027-02-30' }],
    [{ ...milestone, endDate: plus(-1) }],
    Array(21).fill(milestone),
  ])
    await f.put(culture, { milestones: ms }, f.token, 400)
  await f.put(culture, { termCode: 'TP117', teamNickname: '一班', milestones: [milestone] }, token, 403)
  const first = await f.put(culture, {
    termCode: 'TP117',
    teamNickname: '一班',
    milestones: [milestone],
  })
  expect(first.journey).toEqual({ status: 'UPCOMING', currentDay: 0, totalDays: 7 })
  await f.put(culture, { milestones: [{ ...first.culture.milestones[0], title: '第一阶段' }] })
  await f.post(admin, { name: '下期', isConfirmed: true, startDate: plus(7), endDate: plus(13) })
  await f.post('/admin/terms/2/members',{userId:(await f.get('/auth/bootstrap',token)).user.id})
  await f.put(admin + '/2/culture', { teamNickname: '二班', partnerLabel: '死党' })
  expect((await f.get('/auth/bootstrap?termId=2', token)).culture).toMatchObject({
    teamNickname: '二班',
    partnerLabel: '死党',
    milestones: [],
  })
  f.set(plus(1))
  expect(await f.get('/today', token)).toMatchObject({
    brand: { title: '领袖行动' },
    culture: { teamNickname: '一班', partnerLabel: '成长伙伴', milestones: [{ title: '第一阶段' }] },
    journey: { currentDay: 2, status: 'ACTIVE' },
  })
  await f.put(culture, { milestones: [] })
  expect(calendar()).toEqual(old)
  f.set(plus(7))
  expect((await f.get('/terms/1/culture', token)).journey).toEqual({
    currentDay: 7,
    totalDays: 7,
    status: 'ENDED',
  })
})
test('M1-C 愿景仅本人，跨身份隔离、版本与切期只读', async () => {
  const { f, token, id } = await ready()
  const a = await f.student('other'),
    d = await f.student('director', director),
    coach = await f.student('coach', { isCoach: true })
  const saved = await f.put(vision, { termId: 1, content: '私密愿景', revision: 0 }, token)
  expect(saved).toMatchObject({ userId: id, sharedWithPartner: false, revision: 1 })
  expect((await f.get('/today', token)).growthVision).toEqual(saved)
  expect(await f.put(vision, { revision: 0, content: '覆盖' }, token, 409)).toBe('VERSION_CONFLICT')
  for (const t of [a.token, d.token, coach.token, f.token]) {
    await f.get(vision + '?userId=' + id, t, 403)
    await f.put(vision, { targetUserId: id, content: '窥探', revision: 1 }, t, 403)
    expect(JSON.stringify(await f.get('/auth/bootstrap', t))).not.toContain('私密愿景')
    if (t !== a.token)
      expect(JSON.stringify(await f.get(base + '/panorama?userId=' + id, t))).not.toContain('私密愿景')
  }
  await f.post(admin, { name: '新期', isCurrent: true, startDate: plus(7), endDate: plus(13) })
  await f.post('/admin/terms/2/members',{userId:id})
  expect((await f.get(vision, token)).content).toBe('')
  expect(await f.get(vision + '?termId=1', token)).toEqual(saved)
  expect(await f.put(vision, { termId: 1, revision: 1, content: '改' }, token, 409)).toBe(
    'TERM_READ_ONLY',
  )
})
test('M1-D L1/L2/L3 新老契约与四级锁、修订审计、本人独立共享', async () => {
  const { f, token, id } = await ready()
  const d = await f.student('director', director)
  const paths = [base + '/term-goals', base + '/months/2027-01/goals', week + '/goals']
  const fields = ['termGoals', 'monthGoals', 'weekGoals']
  const write = (i: number, x: Row, g: Row) => ({
    [i === 2 ? 'revision' : fields[i] + 'Version']: i === 2 ? x.revision : x[fields[i] + 'Version'],
    [fields[i]]: [g],
  })
  for (const [i, path] of paths.entries()) await f.put(path, write(i, await f.read(token), input), token)
  const x = await f.read(token)
  const legacy = (k: string) => ({ id: x[k][0].id, content: '更新' })
  await f.put(
    base + '/upper-goals',
    {
      termId: 1,
      yearMonth: '2027-01',
      termGoalsVersion: x.termGoalsVersion,
      monthGoalsVersion: x.monthGoalsVersion,
      termGoals: [legacy('termGoals')],
      monthGoals: [legacy('monthGoals')],
    },
    token,
  )
  await f.put(week, { ...edit(x), weekGoals: [legacy('weekGoals')] }, token)
  const old = await f.read(token)
  for (const key of fields) expect(old[key][0]).toMatchObject({ ...standard, content: '更新' })
  for (const level of ['L1', 'L2', 'L3', 'L4'])
    await f.post(
      '/locks/career',
      {
        termId: 1,
        targetScope: 'USER',
        targetUserId: id,
        levels: [level],
        action: 'LOCKED',
        yearMonth: '2027-01',
        weekStart: start,
        reason: '冻结',
      },
      d.token,
    )
  for (const [i, path] of paths.entries()) {
    const current = await f.read(token)
    const payload = write(i, current, { ...legacy(fields[i]), successCriteria: '纠正' })
    expect(await f.put(path, payload, token, 409)).toBe('PLAN_LOCKED')
    await f.put(path, { ...payload, targetUserId: id, reason: '代改' }, f.token, 403)
    await f.put(path, { ...payload, targetUserId: id, reason: '代改' }, d.token)
    expect((await f.read(token))[fields[i]][0].successCriteria).toBe('纠正')
  }
  expect(f.db.all("select * from audit_logs where action='DIRECTOR_CORRECTION'")).toHaveLength(3)
  const g = locate(old.weekGoals[0].id)
  await f.patch(sharing, { ...g, kind: 'GOAL', sharedWithPartner: false }, token)
  expect((await f.read(token)).weekGoals[0].sharedWithPartner).toBe(false)
  await f.patch(sharing, { ...g, kind: 'GOAL', sharedWithPartner: true, content: '偷改' }, token, 400)
  await f.put(outcome, { ...g, ...observation }, token)
  await f.patch(sharing, { ...g, kind: 'OUTCOME', sharedWithPartner: true }, token)
  expect((await f.get(outcome + query(g), token)).currentOutcome.sharedWithPartner).toBe(true)
  await f.put(outcome, { ...g, ...observation, revision: 1, successCriteria: '不可改' }, token, 400)
})
test('M1-E 真实成果与行动独立、督导授权、纠错、版本、复盘引用', async () => {
  const { f, token, id } = await ready()
  const other = await f.student('Other'),
    d = await f.student('Director', director),
    coach = await f.student('Coach', { isCoach: true })
  f.set(start, '08:00')
  const x = await f.submit(token)
  const g = locate(x.weekGoals[0].id)
  const before = await f.read(token)
  expect(before.weekGoals[0].currentOutcome).toMatchObject({
    outcomeStatus: 'UNRECORDED',
    actualValue: null,
    revision: 0,
  })
  await f.put(outcome, { ...g, ...observation, reflectionWeekStart: start }, token, 400)
  await f.put(week + '/reflection', { summary: '心得' }, token)
  await f.put(
    outcome,
    { ...g, ...observation, outcomeStatus: 'ACHIEVED', reflectionWeekStart: start },
    token,
  )
  const achieved = await f.read(token)
  expect(achieved.weekGoals[0].currentOutcome).toMatchObject({
    outcomeStatus: 'ACHIEVED',
    actualValue: 0,
  })
  expect(achieved.weekProgress).toBe(0)
  expect(achieved.submission).toEqual(before.submission)
  expect(achieved.dailyTasks).toEqual(before.dailyTasks)
  expect(await f.put(outcome, { ...g, ...observation }, token, 409)).toBe('VERSION_CONFLICT')
  const behalf = { ...g, ...observation, revision: 1, targetUserId: id }
  for (const t of [f.token, coach.token, other.token])
    await f.put(outcome, { ...behalf, reason: '越权' }, t, 403)
  await f.put(outcome, behalf, d.token, 400)
  await f.put(outcome, { ...behalf, reason: '核对', sharedWithPartner: true }, d.token, 403)
  await f.put(outcome, { ...behalf, reason: '核对' }, d.token)
  expect(
    f.db.one("select detail_json from audit_logs where action='DIRECTOR_CORRECTION'")?.detailJson,
  ).toContain('核对')
  const path = outcome + query({ ...g, userId: id })
  for (const t of [f.token, coach.token, d.token])
    expect((await f.get(path, t)).currentOutcome).toMatchObject({
      authorRole: 'DIRECTOR',
      recordedBy: d.id,
    })
  await f.get(path, other.token, 403)
  await f.put(outcome, { ...g, ...observation }, other.token, 404)
  f.set(plus(4), '20:00')
  for (let i = 0; i < 5; i++) await f.toggle(token, await f.read(token), i)
  const done = await f.read(token)
  expect(done.weekProgress).toBe(100)
  expect(done.weekGoals[0].currentOutcome.outcomeStatus).toBe('PARTIAL')
  await f.put(outcome, { ...g, revision: 2, outcomeStatus: 'NOT_YET' }, token)
  const term = locate(done.termGoals[0].id, 'L1', '')
  await f.put(outcome, { ...term, ...observation }, token)
  const today = await f.get('/today', token)
  expect(today.commitments[0]).toMatchObject({
    moduleCode: 'career',
    currentOutcome: { outcomeStatus: 'PARTIAL' },
  })
  expect((await f.read(token)).submission).toEqual(done.submission)
  await f.config({ isEnabled: false })
  await f.put(outcome, { ...g, revision: 3, outcomeStatus: 'PARTIAL' }, token, 400)
})
test('M1-F 周、月、学期按各自截止冻结；追加、修订与跨周同号不串位', async () => {
  const f = await fixture()
  await f.init()
  const { token } = await f.student()
  const d = await f.student('director', director)
  await f.term(start, plus(6))
  const x = await f.submit(token, start, {
    termGoals: [input],
    monthGoals: [input],
    weekGoals: [{ ...input, clientId: 'g' }],
  })
  const keys = [
    locate(x.termGoals[0].id, 'L1', ''),
    locate(x.monthGoals[0].id, 'L2', '2027-01'),
    locate(x.weekGoals[0].id),
  ]
  for (const g of keys) await f.put(outcome, { ...g, ...observation }, token)
  f.set(plus(5))
  const snap = await f.read(token)
  const originals = () => f.db.all('select * from weekly_snapshots')
  const frozen = originals()
  for (const field of ['termGoals', 'monthGoals', 'weekGoals'])
    expect(JSON.parse(frozen[0].detailJson)[field][0]).toMatchObject(standard)
  await f.patch(sharing, { ...keys[2], kind: 'GOAL', sharedWithPartner: false }, token)
  expect((await f.read(token)).weekGoals[0].sharedWithPartner).toBe(false)
  const seal = f.now
  f.advance(1)
  for (const g of keys) {
    const after = await f.put(outcome, { ...g, revision: 1, outcomeStatus: 'ACHIEVED' }, token)
    expect(after).toMatchObject({
      sealCutoffAt: seal,
      sealedOutcome: { revision: 1, timing: 'SEAL_TIME', outcomeStatus: 'PARTIAL' },
      currentOutcome: {
        revision: 2,
        timing: 'POST_SEAL',
        recordedAt: seal + 1,
        outcomeStatus: 'ACHIEVED',
      },
    })
  }
  const api = reports + '/snapshots/' + snap.snapshotId + '/revisions'
  const body = {
    prevRevisionNo: 0,
    reason: '补录',
    weekGoals: [
      { id: keys[2].goalId, content: '更新' },
      { content: '补录', targetUnit: '次' },
    ],
  }
  const preview = await f.post(api + '/preview', body, d.token)
  expect(preview.after.weekGoals[0]).toMatchObject(standard)
  const added = preview.after.weekGoals[1]
  expect(added.id).toBeGreaterThan(keys[2].goalId)
  await f.post(api, { ...body, previewVersion: preview.previewVersion, confirmedTaskIds: [] }, d.token)
  await f.put(outcome, { ...locate(added.id), ...observation }, token)
  const next = await f.read(token)
  expect(next.weekGoals[0]).toMatchObject({
    currentOutcome: { revision: 2 },
    sealedOutcome: { outcomeStatus: 'PARTIAL' },
  })
  expect(next.weekGoals[1]).toMatchObject({
    targetUnit: '次',
    currentOutcome: { revision: 1, timing: 'POST_SEAL' },
    sealedOutcome: { outcomeStatus: 'UNRECORDED' },
  })
  expect(originals()).toEqual(frozen)
  const remove = {
    prevRevisionNo: 1,
    reason: '核实',
    weekGoals: [{ id: keys[2].goalId, content: '更新' }],
  }
  const p = await f.post(api + '/preview', remove, d.token)
  expect(p.outcomeConfirmation.goalIds).toEqual([added.id])
  const payload = { ...remove, previewVersion: p.previewVersion, confirmedTaskIds: [] }
  expect(await f.post(api, payload, d.token, 409)).toBe('OUTCOME_CHANGE_CONFIRMATION_REQUIRED')
  await f.post(
    api,
    {
      ...payload,
      confirmedGoalIds: [added.id],
      outcomeConfirmationVersion: p.outcomeConfirmation.outcomeConfirmationVersion,
    },
    d.token,
  )
  expect(originals()).toEqual(frozen)
  await f.get(outcome + query(locate(added.id)), token, 404)
  expect((await f.get(outcome + '/history' + query(locate(added.id)), token)).goalDeletedAt).toBe(f.now)
  await f.put(admin, { id: 1, isArchived: true })
  expect(await f.put(outcome, { ...keys[2], revision: 2, outcomeStatus: 'PARTIAL' }, token, 409)).toBe(
    'TERM_READ_ONLY',
  )
  expect((await f.get(outcome + query(keys[2]), token)).sealedOutcome.revision).toBe(1)
})
test.each(['L1', 'L2', 'L3'])(
  'M1-G %s 删除需确认、版本失效、历史只追加与替换目标隔离',
  async (level) => {
    const { f, token } = await ready()
    const x = await f.submit(token)
    const [key, period, url] =
      level === 'L1'
        ? ['termGoals', '', base + '/term-goals']
        : level === 'L2'
          ? ['monthGoals', '2027-01', base + '/months/2027-01/goals']
          : ['weekGoals', start, week + '/goals']
    const g = locate(x[key][0].id, level, period)
    const data = level === 'L3' ? { revision: x.revision } : { [key + 'Version']: x[key + 'Version'] }
    const body = { ...data, [key]: [{ content: '替换' }] }
    await f.put(outcome, { ...g, ...observation }, token)
    const confirm = async () => {
      const r = await f.app.inject({
        method: 'PUT',
        url: '/api/v1' + url,
        headers: { authorization: 'Bearer ' + token },
        payload: body,
      })
      expect(r.statusCode).toBe(409)
      const { code, data } = r.json()
      expect(code).toBe('OUTCOME_CHANGE_CONFIRMATION_REQUIRED')
      expect(data.details[0]).toMatchObject({
        content: x[key][0].content,
        goalId: g.goalId,
        outcomeStatus: 'PARTIAL',
      })
      return {
        ...body,
        confirmedGoalIds: data.goalIds,
        outcomeConfirmationVersion: data.outcomeConfirmationVersion,
      }
    }
    const stale = await confirm()
    await f.put(outcome, { ...g, revision: 1, actualOutcome: '补充' }, token)
    expect(await f.put(url, stale, token, 409)).toBe('OUTCOME_CHANGE_CONFIRMATION_REQUIRED')
    await f.put(url, await confirm(), token)
    const next = (await f.read(token))[key][0]
    expect(next.id).not.toBe(g.goalId)
    expect(next.currentOutcome.outcomeStatus).toBe('UNRECORDED')
    const h = await f.get(outcome + '/history' + query(g), token)
    expect(h.goalDeletedAt).toBe(f.now)
    expect(await f.get(outcome + '/history?archived=1', token)).toEqual([
      {
        goalLevel: level,
        periodKey: period,
        goalId: g.goalId,
        goalContentSnapshot: x[key][0].content,
        goalDeletedAt: f.now,
      },
    ])
    expect(h.versions.map((r: Row) => r.actualOutcome)).toEqual(['尚待确认', '补充'])
    expect(h.versions[0].goalContentSnapshot).toBe(x[key][0].content)
    for (const sql of [
      'update goal_outcome_revisions set actual_value=1',
      'delete from goal_outcome_revisions',
      'insert or replace into goal_outcome_revisions select * from goal_outcome_revisions',
    ])
      expect(() => f.db.run(sql)).toThrow()
    expect(f.db.one("select * from audit_logs where action='OUTCOMES_ARCHIVED'")).toBeTruthy()
  },
)
test('M1-H 复制不带共享与成果，列表查询次数不随目标数增加', async () => {
  const { f, token } = await ready()
  const x = await f.submit(token, start, { weekGoals: [{ ...input, clientId: 'g' }] })
  await f.put(outcome, { ...locate(x.weekGoals[0].id), ...observation, sharedWithPartner: true }, token)
  const next = base + '/week/' + plus(7)
  const p = await f.get(next + '/copy-preview', token)
  const copied = await f.post(
    next + '/copy-apply',
    { revision: 0, previewVersion: p.previewVersion, goalIds: [p.goalsToAdd[0].sourceKey] },
    token,
  )
  expect(copied.weekGoals[0]).toMatchObject({
    sharedWithPartner: false,
    currentOutcome: { outcomeStatus: 'UNRECORDED', sharedWithPartner: false },
  })
  const spy = vi.spyOn(f.db.raw, 'prepare')
  async function counts() {
    const out = []
    for (const path of ['/today', base + '/panorama', outcome]) {
      spy.mockClear()
      await f.get(path, token)
      out.push(spy.mock.calls.length)
    }
    return out
  }
  const before = await counts()
  const many = await f.put(
    next + '/goals',
    {
      revision: copied.revision,
      weekGoals: Array.from({ length: 10 }, (_, i) => ({ content: '目标' + i })),
    },
    token,
  )
  for (const g of many.weekGoals)
    await f.put(outcome, { ...locate(g.id, 'L3', plus(7)), ...observation }, token)
  expect(await counts()).toEqual(before)
  spy.mockRestore()
})
test('M1-I 周与月已封、学期未封，最后一周到点后按记录时点区分', async () => {
  const f = await fixture()
  await f.init()
  const { token } = await f.student()
  const monday = plus(14)
  await f.term(monday, plus(27))
  f.set(monday, '08:00')
  const x = await f.submit(token, monday)
  const a = locate(x.termGoals[0].id, 'L1', ''),
    b = locate(x.monthGoals[0].id, 'L2', '2027-01')
  for (const g of [a, b]) await f.put(outcome, { ...g, ...observation }, token)
  f.set(plus(19))
  await f.read(token, monday)
  const cutoff = f.now
  f.advance(1)
  const month = await f.put(outcome, { ...b, revision: 1, outcomeStatus: 'ACHIEVED' }, token)
  expect(month).toMatchObject({
    sealCutoffAt: cutoff,
    sealedOutcome: { outcomeStatus: 'PARTIAL' },
    currentOutcome: { timing: 'POST_SEAL' },
  })
  expect(await f.put(outcome, { ...a, revision: 1, outcomeStatus: 'ACHIEVED' }, token)).toMatchObject({
    sealCutoffAt: null,
    sealedOutcome: null,
    currentOutcome: { timing: 'SEAL_TIME' },
  })
  f.set(plus(26))
  await f.read(token, monday)
  const equal = await f.put(outcome, { ...a, revision: 2, outcomeStatus: 'PENDING_CONFIRM' }, token)
  expect(equal.sealedOutcome.revision).toBe(3)
  f.advance(1)
  await f.put(outcome, { ...a, revision: 3, outcomeStatus: 'NOT_YET' }, token)
  await f.restart()
  expect(await f.get(outcome + query(a), token)).toMatchObject({
    sealedOutcome: { revision: 3, outcomeStatus: 'PENDING_CONFIRM' },
    currentOutcome: { revision: 4, timing: 'POST_SEAL' },
  })
})
test('M1-J 补录与次周真实 ID 相同，跨周、跨人隔离；旧历史编号不被实时上级目标复用', async () => {
  const { f, token } = await ready()
  const d = await f.student('owner', director)
  f.set(plus(5))
  const x = await f.read(token)
  const api = reports + '/snapshots/' + x.snapshotId + '/revisions'
  const body = {
    prevRevisionNo: 0,
    reason: '补录',
    termGoals: ['期'],
    monthGoals: ['月'],
    weekGoals: ['周'],
    dailyTasks: x.participation.requiredDates.map((taskDate: string) => ({ taskDate, content: '行动' })),
  }
  const p = await f.post(api + '/preview', body, d.token)
  await f.post(api, { ...body, previewVersion: p.previewVersion, confirmedTaskIds: [] }, d.token)
  rewindV5(f.db)
  f.db.run("delete from sqlite_sequence where name in ('term_goals','month_goals')")
  await f.restart()
  const g = locate(p.after.weekGoals[0].id)
  await f.put(outcome, { ...g, ...observation }, token)
  await f.openUpper(x.targetUser.id)
  const next = await f.submit(token, plus(7))
  expect(next.weekGoals[0].id).toBe(g.goalId)
  expect(next.termGoals[0].id).toBeGreaterThan(p.after.termGoals[0].id)
  expect(next.monthGoals[0].id).toBeGreaterThan(p.after.monthGoals[0].id)
  expect(next.weekGoals[0].currentOutcome.outcomeStatus).toBe('UNRECORDED')
  await f.put(
    outcome,
    { ...locate(g.goalId, 'L3', plus(7)), ...observation, outcomeStatus: 'ACHIEVED' },
    token,
  )
  expect((await f.get(outcome + query(g), token)).currentOutcome.outcomeStatus).toBe('PARTIAL')
  const b = await f.student('Other')
  await f.get(outcome + query(g), b.token, 404)
})
test('M1-K 严格字段、失格与无参与区间拒绝，非本板块总监不可读写', async () => {
  const { f, id, token } = await ready()
  const x = await f.submit(token)
  const g = locate(x.weekGoals[0].id)
  const d = await f.student('otherdirector', { isStudent: false, directorModules: ['family'] })
  await f.get(outcome + query({ ...g, userId: id }), d.token, 403)
  await f.put(outcome, { ...g, ...observation, targetUserId: id, reason: '其他板块' }, d.token, 403)
  for (const change of [
    { actualValue: '0' },
    { occurredDate: '2027-02-29' },
    { outcomeStatus: 'FAIL' },
    { content: '绕过锁' },
    { sharedWithPartner: 1 },
  ])
    await f.put(outcome, { ...g, ...observation, ...change }, token, 400)
  await f.put(
    week + '/goals',
    { revision: x.revision, weekGoals: [{ id: g.goalId, content: '周目标', targetValue: '5' }] },
    token,
    400,
  )
  f.advance(1)
  f.db.update('participation_periods', { endsAt: f.now }, 'user_id=?', id)
  expect(await f.put(outcome, { ...g, ...observation }, token, 409)).toBe('NOT_PARTICIPATING')
  await f.patch('/admin/users/' + id, { status: 'DISABLED' })
  await f.get(outcome + query({ ...g, userId: id }), f.token, 404)
  expect(f.db.all('select * from goal_outcomes')).toEqual([])
})

async function sealedPlan() {
  const { f, token, id } = await ready()
  const d = await f.student('owner', director)
  const submitted = await f.submit(token)
  f.set(plus(5))
  const first = await f.read(token)
  const api = reports + '/snapshots/' + first.snapshotId + '/revisions'
  async function replace(changes: Row) {
    const body = { prevRevisionNo: 0, reason: '单周历史修订', ...changes }
    const preview = await f.post(api + '/preview', body, d.token)
    expect(preview.outcomeConfirmation).toBeUndefined()
    await f.post(api, { ...body, previewVersion: preview.previewVersion, confirmedTaskIds: [] }, d.token)
  }
  return { f, token, id, submitted, replace }
}

test('U2 v5 快照局部上级目标与实时目标重号，隔离成果与授权，原件同源仍可见', async () => {
  const { f, token, id, submitted, replace } = await sealedPlan()
  const revised = [{ id: 1, content: '原件目标修订文字' }, { content: '仅快照内新增' }]
  await replace({ termGoals: revised, monthGoals: revised })
  const fields = [
    ['termGoals', 'term_goals', 'L1', ''],
    ['monthGoals', 'month_goals', 'L2', '2027-01'],
  ] as const
  const old = await f.read(token)
  rewindV5(f.db)
  for (const [field, table, level] of fields) {
    expect(old[field][1].id).toBe(2)
    f.db.run('update sqlite_sequence set seq=1 where name=?', table)
    expect(
      f.db.insert(table, {
        termId: 1,
        userId: id,
        moduleCode: 'career',
        ...(level === 'L2' ? { yearMonth: '2027-01' } : {}),
        content: '实时新增',
        sortOrder: 2,
        createdAt: f.now,
        updatedAt: f.now,
      }),
    ).toBe(2)
  }
  const original = f.db.all('select * from weekly_snapshot_revisions')
  await f.restart()
  for (const [field, , level, period] of fields) {
    for (const goalId of [submitted[field][0].id, 2]) {
      const g = locate(goalId, level, period)
      await f.put(outcome, { ...g, ...observation, actualOutcome: '实时记录' + goalId }, token)
      await f.patch(sharing, { ...g, kind: 'GOAL', sharedWithPartner: true }, token)
    }
    const live = (await f.read(token, plus(7)))[field]
    expect(live[1]).toMatchObject({
      id: 2,
      content: '实时新增',
      sharedWithPartner: true,
      currentOutcome: { actualOutcome: '实时记录2' },
    })
    const frozen = (await f.read(token))[field]
    expect(frozen[0]).toMatchObject({
      sharedWithPartner: true,
      currentOutcome: { actualOutcome: '实时记录1' },
    })
    expect(frozen[1]).toMatchObject({
      content: '仅快照内新增',
      sharedWithPartner: false,
      currentOutcome: { outcomeStatus: 'UNRECORDED', revision: 0 },
    })
  }
  expect(f.db.all('select * from weekly_snapshot_revisions')).toEqual(original)
})

test('H1 替换一个快照的上级目标不归档仍在实时表的学期和月成果', async () => {
  const { f, token, submitted, replace } = await sealedPlan()
  const goals = [
    locate(submitted.termGoals[0].id, 'L1', ''),
    locate(submitted.monthGoals[0].id, 'L2', '2027-01'),
    locate(submitted.weekGoals[0].id),
  ]
  for (const g of goals) await f.put(outcome, { ...g, ...observation }, token)
  await replace({ termGoals: ['历史学期'], monthGoals: ['历史月'] })
  expect(f.db.all('select * from goal_outcomes where goal_deleted_at is not null')).toEqual([])
  for (const g of goals) {
    expect((await f.get(outcome + query(g), token)).currentOutcome.revision).toBe(1)
    await f.put(outcome, { ...g, revision: 1, outcomeStatus: 'ACHIEVED' }, token)
  }
  const next = await f.read(token, plus(7))
  for (const k of ['termGoals', 'monthGoals'])
    expect(next[k][0].currentOutcome.outcomeStatus).toBe('ACHIEVED')
})

test('H2 已从有效快照移除的无成果周目标不能列出、录入或授权', async () => {
  const { f, token, submitted, replace } = await sealedPlan()
  const g = locate(submitted.weekGoals[0].id)
  await replace({ weekGoals: ['修订后目标'] })
  expect(f.db.one('select id from week_goals where id=?', g.goalId)).toBeTruthy()
  const list = (await f.get(outcome, token)).filter((x: Row) => x.goalLevel === 'L3')
  expect(list.map((x: Row) => x.content)).toEqual(['修订后目标'])
  await f.get(outcome + query(g), token, 404)
  await f.put(outcome, { ...g, ...observation }, token, 404)
  await f.patch(sharing, { ...g, kind: 'GOAL', sharedWithPartner: true }, token, 404)
  expect(f.db.all('select * from goal_outcomes')).toEqual([])
  await f.put(outcome, { ...locate(list[0].goalId), ...observation }, token)
})

test('H1 实时目标被确认替换后，另一周有效快照仍持有原成果', async () => {
  const { f, token, id, submitted, replace } = await sealedPlan()
  const g = locate(submitted.termGoals[0].id, 'L1', '')
  await f.put(outcome, { ...g, ...observation }, token)
  await f.submit(token, plus(7), {
    termGoals: submitted.termGoals.map(({ id, content }: Row) => ({ id, content })),
    monthGoals: submitted.monthGoals.map(({ id, content }: Row) => ({ id, content })),
  })
  f.set(plus(12))
  const next = await f.read(token, plus(7))
  expect(next.termGoals[0].id).toBe(g.goalId)
  await f.openUpper(id)
  const live = await f.read(token, plus(14))
  const url = base + '/term-goals'
  const payload = { termGoalsVersion: live.termGoalsVersion, termGoals: [{ content: '新承诺' }] }
  const r = await f.app.inject({
    method: 'PUT',
    url: '/api/v1' + url,
    headers: { authorization: 'Bearer ' + (await f.login('Alice', pass + '!')) },
    payload,
  })
  expect(r.json().code).toBe('OUTCOME_CHANGE_CONFIRMATION_REQUIRED')
  const { goalIds, outcomeConfirmationVersion } = r.json().data
  await f.put(url, { ...payload, confirmedGoalIds: goalIds, outcomeConfirmationVersion }, token)
  await replace({ termGoals: ['仅替换第一周'] })
  expect((await f.get(outcome + query(g), token)).currentOutcome.revision).toBe(1)
  expect((await f.read(token, plus(7))).termGoals[0].currentOutcome.revision).toBe(1)
})

const legacyLevels = [
  ['termGoals', 'L1', '', 'term_goals', '/term-goals'],
  ['monthGoals', 'L2', '2027-01', 'month_goals', '/months/2027-01/goals'],
] as const
async function upgradeLocalGoals(twoWeeks: boolean) {
  const { f, token, id } = await ready()
  const d = await f.student('historyOwner', director)
  const submitted = await f.submit(token)
  f.set(plus(5))
  await f.read(token)
  if (twoWeeks) {
    const keep = ({ id, content }: Row) => ({ id, content })
    await f.submit(token, plus(7), {
      termGoals: submitted.termGoals.map(keep),
      monthGoals: submitted.monthGoals.map(keep),
    })
    f.set(plus(12))
    await f.read(token, plus(7))
  }
  rewindV5(f.db)
  const snapshots = () =>
    f.db.all('select * from weekly_snapshots where user_id=? order by week_start_date', id)
  const originals = snapshots()
  expect(originals).toHaveLength(twoWeeks ? 2 : 1)
  for (const [i, r] of originals.entries()) {
    const detail = JSON.parse(r.detailJson)
    for (const [field] of legacyLevels)
      detail[field].push({ id: 2, content: field + '历史' + i, sortOrder: 2 })
    f.db.run(
      `insert into weekly_snapshot_revisions(snapshot_id,source_snapshot_id,revision_no,prev_revision_no,operator_id,revised_at,reason,before_json,after_json,submission_final_status,week_total_tasks,week_done_tasks,week_progress,month_progress,term_progress)
 select id,id,1,0,?,snapshot_at,'v5',detail_json,?,submission_final_status,week_total_tasks,week_done_tasks,week_progress,month_progress,term_progress from weekly_snapshots where id=?`,
      d.id,
      JSON.stringify(detail),
      r.id,
    )
  }
  if (!twoWeeks)
    for (const [, level, , table] of legacyLevels) {
      expect(
        f.db.insert(table, {
          termId: 1,
          moduleCode: 'career',
          userId: id,
          ...(level === 'L2' ? { yearMonth: '2027-01' } : {}),
          content: '实时',
          sortOrder: 2,
          createdAt: f.now,
          updatedAt: f.now,
        }),
      ).toBe(2)
    }
  const oldRevisions = () =>
    f.db.all('select * from weekly_snapshot_revisions where revision_no=1 order by id')
  const frozen = oldRevisions()
  await f.restart()
  const board = async () => (await f.get(base + '/panorama', token)).weeks.slice(0, originals.length)
  const spy = vi.spyOn(f.db.raw, 'prepare')
  const weeks = await board()
  expect(spy.mock.calls.filter(([sql]) => sql.includes('legacy_snapshot_goal_map'))).toHaveLength(1)
  spy.mockClear()
  await f.get(outcome, token)
  expect(spy.mock.calls.filter(([sql]) => sql.includes('legacy_snapshot_goal_map'))).toHaveLength(1)
  spy.mockRestore()
  const ids = weeks.flatMap((w: Row) => legacyLevels.map(([field]) => w[field][1].id))
  expect(new Set(ids).size).toBe(ids.length)
  for (const goalId of ids) expect(goalId).toBeGreaterThan(2)
  for (const [, , , table] of legacyLevels)
    expect(f.db.one('select seq from sqlite_sequence where name=?', table)?.seq).toBeGreaterThanOrEqual(
      Math.max(...ids),
    )
  async function reviseAgain() {
    for (const w of weeks) {
      const api = reports + '/snapshots/' + w.snapshotId + '/revisions'
      const changes: Row = { prevRevisionNo: 1, reason: '升级后修订' }
      for (const [field] of legacyLevels)
        changes[field] = [
          ...w[field].map(({ id, content }: Row) => ({ id, content: content + '修订' })),
          { content: 'v6 新增' },
        ]
      const p = await f.post(api + '/preview', changes, d.token)
      for (const [field] of legacyLevels) expect(p.after[field][1].id).toBe(w[field][1].id)
      await f.post(api, { ...changes, previewVersion: p.previewVersion, confirmedTaskIds: [] }, d.token)
      const h = await f.get(api, d.token)
      for (const [field] of legacyLevels) {
        expect(h.original[field]).toHaveLength(1)
        expect(h.current[field][2].id).toBeGreaterThan(Math.max(...ids))
        for (const detail of [h.versions[0].after, h.versions[1].before, h.versions[1].after, h.current])
          expect(detail[field][1].id).toBe(w[field][1].id)
      }
    }
    await f.restart()
    expect((await board()).flatMap((w: Row) => legacyLevels.map(([field]) => w[field][1].id))).toEqual(
      ids,
    )
    expect(snapshots()).toEqual(originals)
    expect(oldRevisions()).toEqual(frozen)
  }
  return { f, token, id, weeks, reviseAgain }
}
test('P1-01 A 两周 v5 局部同号 L1/L2 升级后独立记录、共享、修订和追溯', async () => {
  const { f, token, weeks, reviseAgain } = await upgradeLocalGoals(true)
  for (const [field, level, period] of legacyLevels) {
    const g = locate(weeks[1][field][1].id, level, period)
    await f.put(outcome, { ...g, ...observation, actualOutcome: level }, token)
    await f.patch(sharing, { ...g, kind: 'GOAL', sharedWithPartner: true }, token)
    expect((await f.read(token))[field][1]).toMatchObject({
      sharedWithPartner: false,
      currentOutcome: { revision: 0 },
    })
    const first = locate(weeks[0][field][1].id, level, period)
    await f.put(outcome, { ...first, ...observation, actualOutcome: '第一周' }, token)
  }
  await reviseAgain()
  const list = await f.get(outcome, token)
  for (const [field, level, period] of legacyLevels) {
    for (const [i, w] of weeks.entries()) {
      const g = locate(w[field][1].id, level, period)
      const actualOutcome = i === 0 ? '第一周' : level
      const expected = { sharedWithPartner: i === 1, currentOutcome: { actualOutcome } }
      expect(list.filter((x: Row) => x.goalLevel === level && x.goalId === g.goalId)).toMatchObject([
        expected,
      ])
      expect((await f.read(token, w.weekStart))[field][1]).toMatchObject(expected)
      expect((await f.get(outcome + '/history' + query(g), token)).versions).toMatchObject([
        { actualOutcome },
      ])
    }
  }
})
test('P1-01 B 实时 L1/L2 删除后旧表单不能写入同号历史目标', async () => {
  const { f, token, id, weeks, reviseAgain } = await upgradeLocalGoals(false)
  await f.openUpper(id)
  for (const [field, level, period, , url] of legacyLevels) {
    const stale = locate(2, level, period)
    expect((await f.get(outcome + query(stale), token)).currentOutcome.revision).toBe(0)
    const live = await f.read(token, plus(7))
    await f.put(
      base + url,
      {
        [field + 'Version']: live[field + 'Version'],
        [field]: [{ id: 1, content: live[field][0].content }, { content: '新实时目标' }],
      },
      token,
    )
    expect((await f.read(token, plus(7)))[field][1].id).toBeGreaterThan(
      Math.max(...legacyLevels.map(([name]) => weeks[0][name][1].id)),
    )
    expect(await f.put(outcome, { ...stale, ...observation }, token, 404)).toBe('NOT_FOUND')
    await f.patch(sharing, { ...stale, kind: 'GOAL', sharedWithPartner: true }, token, 404)
    const g = locate(weeks[0][field][1].id, level, period)
    expect((await f.get(outcome + query(g), token)).currentOutcome.revision).toBe(0)
    await f.put(outcome, { ...g, ...observation }, token)
  }
  await reviseAgain()
})
