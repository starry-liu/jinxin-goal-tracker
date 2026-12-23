import { test, expect } from 'vitest'
import { at } from '../src/server/services/calendar.service.js'
import { fixture, start, plus, hook, reports } from './fixture.js'
import { createApp } from '../src/server/app.js'
import { mkdirSync, copyFileSync } from 'node:fs'
import { join } from 'node:path'
test('Restored copy keeps business records, scheduler and external sending isolated', async () => {
  const f = await fixture()
  await f.init()
  const u = await f.student('Alice', { directorModules: ['career'] })
  await f.config({ studentWebhookUrl: hook })
  await f.term()
  await f.config({ termId: 1, monthLockOverrides: { '2027-02': at(plus(22)) } })
  await f.post(
    '/locks/career',
    {
      termId: 1,
      targetScope: 'USER',
      targetUserId: u.id,
      levels: ['L3'],
      weekStart: plus(14),
      action: 'LOCKED',
      reason: '恢复核验',
    },
    u.token,
  )
  f.set(start, '09:00')
  const x = await f.submit(u.token)
  await f.toggle(u.token, x)
  f.set(plus(5))
  await f.get(reports + '/summary')
  const path = reports + '/snapshots/1/revisions'
  const body = { prevRevisionNo: 0, reason: '修订历史文字', termGoals: ['更正'] }
  const { previewVersion } = await f.post(path + '/preview', body, u.token)
  await f.post(path, { ...body, previewVersion, confirmedTaskIds: [] }, u.token)
  const review = '/workbench/career/week/' + start
  await f.put(review + '/reflection', { summary: '备份心得' }, u.token)
  await f.post(review + '/followups', { userId: u.id, content: '备份评语' }, u.token)
  const tables = [
    'weekly_reflections',
    'weekly_followups',
    'users',
    'week_submissions',
    'daily_tasks',
    'weekly_snapshots',
    'notification_logs',
    'participation_periods',
    'week_rules',
    'processed_events',
    'period_lock_rules',
    'lock_overrides',
    'weekly_snapshot_revisions',
  ]
  const counts = (db: any) => tables.map((t) => db.one('select count(*) n from ' + t).n)
  const before = counts(f.db)
  expect(before.slice(0, 2)).toEqual([1, 1])
  expect(before.slice(-3)).toEqual([1, 1, 1])
  const { filename } = await f.post('/admin/backups', {})
  const dir = join(f.dir, 'restore-check')
  mkdirSync(dir)
  copyFileSync(join(f.db.backups, filename), join(dir, 'goal-tracker.db'))
  let calls = 0
  const copy = await createApp({
    dir,
    clock: f.clock,
    live: false,
    transport: async () => {
      calls++
      return 'FAILED'
    },
  })
  try {
    expect(counts(copy.db)).toEqual(before)
    for (const name of tables)
      expect(copy.db.all('select * from ' + name)).toEqual(f.db.all('select * from ' + name))
    expect(copy.db.raw.pragma('user_version', { simple: true })).toBe(5)
    expect(copy.db.raw.pragma('integrity_check', { simple: true })).toBe('ok')
    expect(copy.db.raw.pragma('foreign_key_check')).toEqual([])
    expect(copy.db.one('select week_progress,week_done_tasks from weekly_snapshots')).toEqual({
      weekProgress: 20,
      weekDoneTasks: 1,
    })
    expect(copy.db.one('select count(*) n from daily_tasks where is_completed=1')?.n).toBe(1)
    expect(calls).toEqual(0)
    console.log('Restore', JSON.stringify({ before, after: counts(copy.db), outbound: calls }))
  } finally {
    await copy.app.close()
  }
})
