import { test, expect } from 'vitest'
import { ready, fixture, base, reports, mod, start, plus, plan, edit } from './fixture'
import { at } from '../src/server/services/calendar.service'
test('截止后首个操作是只读预览，保存与试算一致', async () => {
  const { f, token } = await ready()
  f.set(start, '11:00')
  const b = { applyToCurrentWeek: true, deadlineAt: at(start, '15:00') }
  const pre = await f.post(mod + '/preview', b)
  expect(pre.people[0].status).toBe('LATE_LOCKED')
  expect(f.db.all('select * from week_submissions')).toHaveLength(0)
  await f.put(mod, { ...b, previewVersion: pre.previewVersion })
  expect(pre.people[0].blockedLevels).toEqual(['L1', 'L2'])
  const x = await f.read(token)
  expect(x.permissions.canSubmitWeek).toBe(false)
  expect(x.locks.L4.canEdit).toBe(true)
  await f.openUpper(x.targetUser.id)
  expect((await f.read(token)).permissions.canSubmitWeek).toBe(true)
})
test('到期写入被拒也不能回滚已补封旧周', async () => {
  const { f, token } = await ready()
  const x = await f.submit(token)
  f.set(plus(5))
  expect(await f.toggle(token, x, 0, 409)).toBe('WEEK_FINAL_LOCKED')
  expect(f.db.all('select * from weekly_snapshots')).toHaveLength(1)
})
test('跨日宽限草稿明确提示免填项，不得静默删除', async () => {
  const { f } = await ready()
  f.set(plus(2), '14:00')
  const { token } = await f.student('A')
  const draft = await f.put(base + '/week/' + start, plan(await f.read(token)), token)
  f.set(plus(3), '09:00')
  expect(await f.submit(token, start, {}, 409)).toBe('TASK_CHANGE_CONFIRMATION_REQUIRED')
  const { confirmationVersion } = await f.confirmation(
    base + '/week/' + start + '/submit',
    plan(await f.read(token)),
    token,
    'POST',
  )
  const x = await f.submit(token, start, {
    confirmationVersion,
    confirmedTaskIds: [draft.dailyTasks[0].id],
  })
  expect(x.dailyTasks).toHaveLength(2)
})
test('移除周目标解除任务关联，打卡清除须确认', async () => {
  const { f, token } = await ready()
  f.set(start, '08:00')
  const x = await f.submit(token)
  await f.toggle(token, x)
  const req = edit(await f.read(token))
  const path = base + '/week/' + start
  req.weekGoals = [{ clientId: 'new', content: '替换' }]
  // Keep the old reference in the request to exercise automatic unlinking.
  expect(await f.put(path, req, token, 409)).toBe('TASK_CHANGE_CONFIRMATION_REQUIRED')
  const y = await f.put(
    path,
    {
      ...req,
      confirmationVersion: (await f.confirmation(path, req, token)).confirmationVersion,
      confirmedTaskIds: [x.dailyTasks[0].id],
    },
    token,
  )
  expect(y.dailyTasks[0]).toMatchObject({ isCompleted: false, completedAt: null, weekGoalId: null })
})
test('日截止与封周同刻，先日报再封存，重复补偿不重建', async () => {
  const f = await fixture()
  await f.init()
  await f.student()
  await f.config({
    weekLockTime: '22:00',
    studentWebhookUrl: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=test',
  })
  await f.term()
  f.set(plus(4), '22:00')
  await f.get(reports + '/snapshots')
  await f.get(reports + '/snapshots')
  const logs = f.db.all("select * from notification_logs where message_kind='MARKDOWN' order by id")
  expect(logs.slice(-2).map((x) => x.notifyType)).toEqual(['DAILY_REPORT', 'WEEKLY_LOCK'])
  expect(logs.some((x) => x.status === 'REVIEW' && x.notifyType === 'DAILY_REPORT')).toBe(true)
  expect(logs.some((x) => x.status === 'SKIPPED' && x.notifyType === 'PLAN_REMIND')).toBe(true)
})
