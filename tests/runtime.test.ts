import { test, expect } from 'vitest'
import { fixture, ready, pass, admin, reports } from './fixture'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createApp } from '../src/server/app'
import { at } from '../src/server/services/calendar.service'
test('热备在线生成、限权、管理员二次验密及完整性校验', async () => {
  const { f, token } = await ready()
  const backup = await f.post(admin + '/backups', {})
  const path = admin + '/backups/' + backup.filename + '/download'
  expect((await f.get(admin + '/backups'))[0].filename).toBe(backup.filename)
  expect(await f.get(path, token, 403)).toBe('FORBIDDEN')
  expect(await f.get(path, f.token, 401)).toBe('UNAUTHORIZED')
  const r = await f.app.inject({
    url: '/api/v1' + path,
    headers: { authorization: 'Bearer ' + f.token, 'x-admin-password': pass },
  })
  expect(r.statusCode).toBe(200)
  expect(r.rawPayload.subarray(0, 15).toString()).toBe('SQLite format 3')
  const dir = mkdtempSync(join(f.dir, 'isolated-'))
  writeFileSync(join(dir, 'goal-tracker.db'), r.rawPayload)
  const copy = await createApp({
    dir,
    clock: f.clock,
    transport: async () => {
      throw Error('禁止外发')
    },
  })
  try {
    expect(copy.db.all('select * from users')).toHaveLength(2)
  } finally {
    await copy.app.close()
  }
  f.advance(15 * 86400000)
  await f.db.backup(f.now)
  expect(f.db.list()).toHaveLength(1)
})
test('健康检查、未知 API JSON、SPA 刷新、登录限流', async () => {
  const f = await fixture()
  const web = mkdtempSync(join(f.dir, 'web-'))
  writeFileSync(join(web, 'index.html'), '<html>ok</html>')
  const instance = await createApp({ dir: join(f.dir, 'checks'), web })
  const app = instance.app
  try {
    expect((await app.inject('/api/health')).json()).toEqual({ status: 'ok' })
    expect((await app.inject('/api/bad')).json().code).toBe('NOT_FOUND')
    expect((await app.inject('/reports')).body).toContain('<html>')
    for (let i = 0; i < 16; i++) {
      const r = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: { username: 'unregistered', password: 'test' },
      })
      expect(r.statusCode).toBe(i < 15 ? 401 : 429)
    }
  } finally {
    await app.close()
  }
})
test('实际 Croner 注册、停止旧回调、个人截止与新时间生效', async () => {
  const f = await fixture(async () => 'SUCCESS', true)
  await f.init()
  await f.student()
  await f.term('2037-01-05', '2037-01-17')
  const old = [...f.scheduler.jobs]
  expect(old.length).toBeGreaterThan(0)
  await f.config({ planDeadlineTime: '11:00' })
  expect(old.every((j) => !j.isRunning())).toBe(true)
  expect(f.scheduler.jobs.some((j) => j.nextRun()?.getTime() === at('2037-01-05', '11:00'))).toBe(true)
})
test('全景筛选、督导、CSV 字节和敏感字段隔离', async () => {
  const { f, token, id } = await ready()
  await f.submit(token)
  const result = await f.get(reports + '/panorama?keyword=' + encodeURIComponent('销售'))
  expect(result.rows[0].user.id).toBe(id)
  expect(result.charts.weekly).toHaveLength(12)
  expect(result.charts.monthly).toHaveLength(3)
  expect(JSON.stringify(result)).not.toContain('学期目标')
  const r = await f.app.inject({
    url: '/api/v1' + reports + '/export.csv?termId=1',
    headers: { authorization: 'Bearer ' + token },
  })
  expect(r.rawPayload.subarray(0, 3).toString('hex')).toBe('efbbbf')
  expect(r.body).toContain('2027年3月第5周 2027-03-29')
  expect(r.body).not.toContain('周目标')
})
