import { test, expect } from 'vitest'
import { fixture, start, plus, hook, reports } from './fixture.js'
import { createApp } from '../src/server/app.js'
import { mkdirSync, copyFileSync } from 'node:fs'
import { join } from 'node:path'
test('Restored copy keeps business records, scheduler and external sending isolated', async () => {
  const f = await fixture()
  await f.init()
  const u = await f.student()
  await f.config({ studentWebhookUrl: hook })
  await f.term()
  f.set(start, '09:00')
  const x = await f.submit(u.token)
  await f.toggle(u.token, x)
  f.set(plus(5))
  await f.get(reports + '/summary')
  const tables = [
    'users',
    'week_submissions',
    'daily_tasks',
    'weekly_snapshots',
    'notification_logs',
    'participation_periods',
    'week_rules',
    'processed_events',
  ]
  const counts = (db: any) => tables.map((t) => db.one('select count(*) n from ' + t).n)
  const before = counts(f.db)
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
