import { legacy } from './legacy.js'
import { test, expect, expectTypeOf } from 'vitest'
import { fixture, ready, start, plus, base, admin, reports, hook, plan } from './fixture'
import { at } from '../src/server/services/calendar.service'
import { weeks } from '../src/server/services/participation.service'
import type {
  NotificationLogDTO,
  ReportPanoramaDTO,
  WorkbenchPanoramaDTO,
  WorkbenchWeekDTO,
} from '../src/shared/types'
const terms = admin + '/terms'
const other = { name: 'B', startDate: plus(28), endDate: plus(41), isCurrent: true }
test('R1 模块关闭期间无成绩，恢复后仅对实际参与周判定归档', async () => {
  const f = await fixture()
  await f.init()
  await f.student()
  await f.term(start, plus(20))
  f.set(plus(7), '08:00')
  await f.config({ isEnabled: false })
  f.set(plus(14), '08:00')
  await f.config({ isEnabled: true })
  f.set(plus(21))
  await f.restart()
  const list = () => f.db.all('select * from weekly_snapshots order by week_start_date')
  const before = list()
  expect(before.map((x) => x.weekStartDate)).toEqual([start, plus(14)])
  expect((await f.put(terms, { id: 1, isArchived: true })).lifecycle).toBe('ARCHIVED')
  expect(list()).toEqual(before)
})
test('R1 应考快照缺失时归档仍须被拒绝，不补造快照', async () => {
  const f = await fixture()
  await f.init()
  await f.student()
  await f.term(start, plus(6))
  f.set(plus(7))
  // Simulate an incomplete historical import, leaving immutable snapshots untouched.
  f.db.update('week_rules', { sealedAt: f.now }, 'term_id=?', 1)
  expect(await f.put(terms, { id: 1, isArchived: true }, f.token, 409)).toBe('TERM_READ_ONLY')
  expect(f.db.one('select is_current from terms where id=1')?.isCurrent).toBe(true)
  expect(f.db.all('select * from weekly_snapshots')).toHaveLength(0)
})
test('R2 重新启用只更新未开放周，历史、预填提交和版本均保留', async () => {
  const { f, token } = await ready()
  await f.submit(token)
  f.set(plus(5), '09:30')
  await f.submit(token, plus(7))
  const saved = weeks(f.ctx, 1, 'career')
  await f.post(terms, other)
  await f.config({ termId:1,planDeadlineTime: '11:00' })
  await f.put(terms, { id: 1, isCurrent: true })
  const after = weeks(f.ctx, 1, 'career')
  expect(after.slice(0, 2)).toEqual(saved.slice(0, 2))
  expect(after[2].deadlineAt).toBe(at(plus(14), '11:00'))
})
test.each(['draft', 'monday'])('R3 切换前已存草稿或已到周一必须补封 %s', async (mode) => {
  const { f, token } = await ready()
  f.set(plus(mode === 'draft' ? 5 : 7))
  const w = plus(7)
  if (mode === 'draft') await f.put(base + '/week/' + w, plan(await f.read(token, w)), token)
  const b = await f.post(terms, other)
  expect(b.affected.map((x: { weekStartDate: string }) => x.weekStartDate)).toEqual([w])
  f.set(plus(14))
  await f.restart()
  expect(
    f.db.one(
      'select submission_final_status from weekly_snapshots where term_id=1 and week_start_date=?',
      w,
    )?.submissionFinalStatus,
  ).toBe('MISSING')
})
test('R4 日报按时点冻结，事后补勾和更名不改变摘要，延期只计未交者', async () => {
  const { f, token } = await ready()
  await f.config({ studentWebhookUrl: hook })
  const x = await f.submit(token)
  const second = await f.student('Second')
  f.set(start, '10:10')
  await f.config({ applyToCurrentWeek: true, deadlineAt: at(start, '14:00') })
  const detail = (await f.get(admin + '/audit-logs')).find(
    (r: { action: string }) => r.action === 'MODULE_CONFIG_UPDATE',
  ).detail
  expect(detail).toContain('影响 1 人')
  await f.openUpper(second.id)
  await f.submit(second.token)
  await f.toggle(second.token, await f.read(second.token))
  f.set(start, '22:00')
  const daily = async () =>
    ((await f.get(admin + '/notifications')) as NotificationLogDTO[]).find(
      (n) => n.notifyType === 'DAILY_REPORT' && n.messageKind === 'MARKDOWN',
    )!
  const before = await daily()
  expect(before.detail).toContain('2027年1月第2周今日行动检核（01-11 · 1人未完成）')
  expect(before.detail).not.toMatch(/Alice|Second|key=|138000/)
  f.advance(2000)
  await f.toggle(token, x)
  await f.patch(admin + '/users/' + second.id, { displayName: '更新' })
  await f.restart()
  expect((await daily()).detail).toBe(before.detail)
})
test('R5 重复切回不改变区间或人工许可，过期按原时间回锁', async () => {
  const { f, token, id } = await ready()
  f.set(start, '11:00')
  await f.authorize({
    termId: 1,
    moduleCode: 'career',
    weekStart: start,
    userId: id,
    durationHours: 12,
    reason: '原许可',
  })
  const periods = () => f.db.all('select * from participation_periods where term_id=1')
  const original = periods()
  const before = (await f.read(token)).submission
  const b = await f.post(terms, other)
  f.advance(60000)
  await f.put(terms, { id: 1, isCurrent: true })
  expect((await f.read(token)).submission).toEqual(before)
  await f.put(terms, { id: b.id, isCurrent: true })
  f.set(start, '23:00')
  await f.put(terms, { id: 1, isCurrent: true })
  const late = (await f.read(token)).submission
  expect(late).toMatchObject({
    status: 'LATE_LOCKED',
    unlockKind: 'ADMIN',
    unlockReason: '原许可',
    unlockExpiresAt: at(start, '23:00'),
  })
  expect(periods()).toEqual(original)
})
test('R7 工作台与报表真实 HTTP JSON 及共享类型的空值约定', async () => {
  const { f, token } = await ready()
  expectTypeOf<WorkbenchWeekDTO['submission']['unlockReason']>().toEqualTypeOf<string | undefined>()
  expectTypeOf<WorkbenchWeekDTO['submission']['unlockExpiresAt']>().toEqualTypeOf<number | null>()
  const address = await f.app.listen({ host: '127.0.0.1', port: 0 })
  async function read<T>(path: string): Promise<T> {
    const res = await fetch(address + '/api/v1' + path + '/panorama', {
      headers: { authorization: 'Bearer ' + token },
    })
    expect(res.status).toBe(200)
    return ((await res.json()) as { data: T }).data
  }
  const board = await read<WorkbenchPanoramaDTO>(base)
  expect(board.weeks[0].submission).not.toHaveProperty('unlockReason')
  expect(board.weeks[0].submission).toMatchObject({
    unlockExpiresAt: null,
    structureLockAt: null,
    submittedAt: null,
    submissionFinalStatus: null,
  })
  expect(board.weeks[0].rule.sealedAt).toBeNull()
  expect(board.term.switchedAt).toBeNull()
  expect(board.weeks[0].permissions.lockReason).toBeNull()
  expect(board.weeks[0].participation.exemptReason).toBeNull()
  expect(board.months[0].activeAvg).toBeNull()
  const report = await read<ReportPanoramaDTO>(reports)
  expect(report.kpi.onTimeRate).toBeNull()
  expect(report.rows[0].weeks[0]).toMatchObject({ submissionFinalStatus: null, reasonCode: null })
  expect(report.rows[0].weeks[0]).not.toHaveProperty('unlockReason')
})
test('v2 迁移保留封周记录并区分未执行日历，重复启动不改历史', async () => {
  const { f } = await ready()
  f.set(plus(5), '09:00')
  await f.post(terms, other)
  f.set(plus(14))
  await f.put(terms, { id: 1, isCurrent: true })
  const before = f.db.all('select * from weekly_snapshots')
  expect(before).toHaveLength(1)
  legacy(f.db)
  f.db.raw.exec(`ALTER TABLE week_rules DROP COLUMN is_assessed;
 ALTER TABLE notification_logs DROP COLUMN event_detail;
 ALTER TABLE notification_logs DROP COLUMN invalidated_at;
 ALTER TABLE notification_logs DROP COLUMN review_conclusion;
 PRAGMA user_version=2;`)
  for (let i = 0; i < 2; i++) {
    await f.restart()
    expect(f.db.raw.pragma('user_version', { simple: true })).toBe(7)
    expect(
      weeks(f.ctx, 1, 'career')
        .slice(0, 3)
        .map((w) => w.isAssessed),
    ).toEqual([true, false, true])
    expect(f.db.all('select * from weekly_snapshots')).toEqual(before)
    expect(f.db.raw.pragma('foreign_key_check')).toEqual([])
  }
})
