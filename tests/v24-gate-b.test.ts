import { submitMessage, futureStatus } from '../src/web/planFeedback'
import { expect, test } from 'vitest'
import { ready, edit, plan, start, base, plus } from './fixture'
const path = base + '/week/' + start
test.each([
  ['B01-A', { status: 'DISABLED' }],
  ['B01-B', { isStudent: false }],
] as const)('%s 不可见学员不能再写入目标、锁控、补交', async (_, change) => {
  const { f, id } = await ready()
  const d = await f.student('Director', { isStudent: false, directorModules: ['career'] })
  const b = await f.student('Other')
  f.set(start, '11:00')
  const other = await f.read(b.token)
  const params = { termId: 1, weekStart: start, reason: '核对目标', targetUserId: id }
  const unlock = '/locks/career/unlock',
    lock = { ...params, targetScope: 'USER', action: 'UNLOCKED', durationHours: 12, levels: ['L3'] }
  const preview = await f.post('/locks/career/preview', lock, d.token)
  expect((await f.post(unlock + '/preview', params, d.token))[0].success).toBe(true)
  await f.patch('/admin/users/' + id, change)
  await f.put(
    base + '/upper-goals',
    { ...params, yearMonth: '2027-01', termGoals: ['误写'] },
    d.token,
    404,
  )
  await f.put(path, { ...params, revision: 0, weekGoals: ['误写'] }, d.token, 404)
  await f.post('/locks/career', { ...lock, previewVersion: preview.previewVersion }, d.token, 404)
  await f.post(unlock, { ...params }, d.token, 404)
  expect(await f.read(b.token)).toEqual(other)
  expect(
    f.db.one(
      "select count(*) n from audit_logs where action in ('LAYER_LOCK','SUBMISSION_UNLOCK','DIRECTOR_CORRECTION')",
    )!.n,
  ).toBe(0)
})
test.each(['B02-A', 'B02-B', '删除行动', '删除周目标解除关联', '总监纠错', '宽限过期'])(
  '%s 确认期间变更周单优先拒绝旧版本且不签发确认令牌',
  async (kind) => {
    const { f, token, id } = await ready()
    f.set(start, '08:00')
    const grace = kind === '宽限过期',
      director = kind === '总监纠错'
    let actor = token,
      url = path
    if (grace) {
      f.set(plus(2), '14:00')
      actor = (await f.student('Grace')).token
      await f.put(path, plan(await f.read(actor)), actor)
      f.set(plus(2), '22:01')
      url += '/submit'
    } else {
      const submitted = await f.submit(token)
      await f.toggle(token, submitted)
      if (director) {
        actor = (await f.student('Owner', { isStudent: false, directorModules: ['career'] })).token
        f.set(start, '11:00')
      }
    }
    const user = grace ? actor : token
    const x = await f.read(user)
    const target = director ? { targetUserId: id, reason: '修订' } : {}
    const first = { ...edit(x), ...target }
    if (kind === '删除行动') first.dailyTasks.shift()
    else if (kind === '删除周目标解除关联') first.weekGoals = []
    else if (!grace) first.dailyTasks[0].content = '窗口甲'
    const method = grace ? 'POST' : 'PUT'
    const pre = await f.confirmation(url, first, actor, method)
    const other = { ...edit(x), ...target }
    if (kind === 'B02-B') other.dailyTasks.push({ taskDate: start, content: '新增丙' })
    else other.dailyTasks[1].content = '窗口乙'
    const saved = await f.put(
      path,
      grace
        ? {
            ...other,
            dailyTasks: other.dailyTasks.slice(1),
            confirmedTaskIds: pre.taskIds,
            confirmationVersion: (
              await f.confirmation(path, { ...other, dailyTasks: other.dailyTasks.slice(1) }, actor)
            ).confirmationVersion,
          }
        : other,
      actor,
    )
    const beforeRetry = await f.read(user)
    expect(beforeRetry.revision).toBe(saved.revision)
    const stale = {
      ...first,
      confirmationVersion: pre.confirmationVersion,
      confirmedTaskIds: pre.taskIds,
    }
    expect(await (grace ? f.post : f.put)(url, stale, actor, 409)).toBe('VERSION_CONFLICT')
    const final = await f.read(user)
    expect(final.dailyTasks).toEqual(beforeRetry.dailyTasks)
    expect(final.weekGoals).toEqual(saved.weekGoals)
    expect(final.revision).toBe(saved.revision)
  },
)
test('B03 周五宽限移除最后的草稿后只提示免考', async () => {
  const { f } = await ready()
  f.set(plus(4), '14:00')
  const { token } = await f.student('Friday')
  await f.put(path, plan(await f.read(token)), token)
  f.set(plus(4), '22:01')
  const body = plan(await f.read(token))
  const pre = await f.confirmation(path + '/submit', body, token, 'POST')
  const x = await f.post(
    path + '/submit',
    { ...body, confirmedTaskIds: pre.taskIds, confirmationVersion: pre.confirmationVersion },
    token,
  )
  expect(x.submission).toMatchObject({ isExempt: true, submittedAt: null })
  expect(submitMessage(x)).toBe('本周已无剩余执行日，已自动免考，不计入个人考核')
})
test('B04 未来空周、仅有目标、仅有行动与正式提交', async () => {
  const { f, token } = await ready()
  const date = plus(21)
  const url = base + '/week/' + date
  const empty = await f.read(token, date)
  expect(futureStatus(empty)).toBe('待编排')
  const goal = await f.put(url, { ...edit(empty), weekGoals: ['目标'] }, token)
  expect(futureStatus(goal)).toBe('草稿')
  const task = await f.put(
    url,
    { ...edit(goal), weekGoals: [], dailyTasks: [{ taskDate: date, content: '行动' }] },
    token,
  )
  expect(futureStatus(task)).toBe('草稿')
  const cleared = await f.put(url, { ...edit(task), dailyTasks: [] }, token)
  expect(futureStatus(cleared)).toBe('待编排')
  const done = await f.submit(token, date)
  expect(futureStatus(done)).toBe('已提交')
  expect(submitMessage(done)).toBe('计划已提前提交，到执行日后可打卡')
})
