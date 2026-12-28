import { afterEach, expect } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from '../src/server/app.js'
import { issueAdmin } from '../src/server/db/migrate.js'
import { at, add } from '../src/server/services/calendar.service.js'
import { system, type Row } from '../src/server/core.js'
import type { Transport } from '../src/server/services/wecom.service.js'
export const start = '2027-01-11',
  base = '/workbench/career',
  reports = '/reports/career',
  admin = '/admin',
  mod = admin + '/modules/career',
  pass = 'password-2027'
export const hook = 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=mock-01'
const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!()
})
export async function fixture(transport: Transport = async () => 'SUCCESS', live = false) {
  const dir = mkdtempSync(join(tmpdir(), 'lp-stage1-'))
  let now = at('2027-01-09'),
    token = ''
  const clock = { now: () => now }
  const renewed = new Map<string, string>()
  const accounts = new Map<string, [string, string, number]>()
  const open = () => createApp({ dir, clock, live, transport })
  let instance = await open()
  cleanups.push(async () => {
    await instance.app.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
  })
  async function request(
    method: string,
    path: string,
    body?: any,
    expected = 200,
    auth = token,
    confirmation = false,
  ) {
    auth = renewed.get(auth) ?? auth
    const account = accounts.get(auth)
    if (account && now >= account[2] + 86400000 && path !== '/auth/login') {
      const fresh = await login(account[0], account[1])
      accounts.set(fresh, [account[0], account[1], now])
      for (const [k, v] of renewed) if (v === auth) renewed.set(k, fresh)
      renewed.set(auth, fresh)
      auth = fresh
    }
    const res = await instance.app.inject({
      method: method as any,
      url: '/api/v1' + path,
      headers: { authorization: 'Bearer ' + auth },
      payload: body,
    })
    expect(res.statusCode, path + ' ' + res.body.slice(0, 400)).toBe(expected)
    if (confirmation) {
      const { code, data } = res.json()
      expect(code).toBe('TASK_CHANGE_CONFIRMATION_REQUIRED')
      expect(data.confirmationVersion).toEqual(expect.any(String))
      return data
    }
    if (res.headers['content-type']?.includes('csv')) return res.body
    return expected === 200 ? res.json().data : res.json().code
  }
  const get = (p: string, t = token, status = 200) => request('GET', p, undefined, status, t)
  const post = (p: string, b: any, t = token, status = 200) => request('POST', p, b, status, t)
  const put = (p: string, b: any, t = token, status = 200) => request('PUT', p, b, status, t)
  const patch = (p: string, b: any, t = token, status = 200) => request('PATCH', p, b, status, t)
  const login = async (username: string, password: string): Promise<string> =>
    (await post('/auth/login', { username, password })).token
  const init = async () => {
    const password = issueAdmin(instance.db, now)
    token = (await post('/auth/change-password', { newPassword: pass }, await login('admin', password)))
      .token
    accounts.set(token, ['admin', pass, now])
    return token
  }
  const student = async (username = 'Alice', extra: Row = {}) => {
    const { isStudent, isCoach = false, directorModules = [], termId = 1, ...profile } = extra
    const { id } = await post(admin + '/accounts', {
      username,
      displayName: username,
      title: '销售',
      password: pass,
      ...profile,
    })
    await post(admin + '/terms/' + termId + '/members', {
      userId: id,
      isStudent: isStudent ?? !isCoach,
      isCoach,
      directorModules,
    })
    const t = await login(username, pass)
    const userToken = (
      await post('/auth/change-password', { oldPassword: pass, newPassword: pass + '!' }, t)
    ).token
    accounts.set(userToken, [username, pass + '!', now])
    return { id, token: userToken }
  }
  const term = async (startDate = start, endDate = '2027-04-04') =>
    put(admin + '/terms', { id: 1, startDate, endDate, isConfirmed: true, isCurrent: true })
  const read = (t: string, w = start) => get(base + '?termId=1&weekStart=' + w, t)
  const submit = async (t: string, w = start, extra: Row = {}, status = 200) => {
    const x = await read(t, w)
    return post(base + '/week/' + w + '/submit', { ...plan(x), ...extra }, t, status)
  }
  const toggle = (t: string, x: any, index = 0, status = 200, completed = true) =>
    patch(
      base + '/daily-tasks/' + x.dailyTasks[index].id + '/toggle',
      { completed, revision: x.revision },
      t,
      status,
    )
  const config = async (b: Row, m = mod) => {
    const { previewVersion } = await post(m + '/preview', b)
    return put(m, { ...b, previewVersion })
  }
  let director: string | undefined
  async function openUpper(targetUserId: number) {
    director ??= (await student('UnlockDirector', { isStudent: false, directorModules: ['career'] }))
      .token
    for (const level of ['L1', 'L2'])
      await post(
        '/locks/career',
        {
          termId: 1,
          targetScope: 'USER',
          targetUserId,
          yearMonth: '2027-01',
          levels: [level],
          action: 'UNLOCKED',
          durationHours: 12,
          reason: '开放上级目标维护',
        },
        director,
      )
  }
  async function authorize(b: Row) {
    director ??= (await student('UnlockDirector', { isStudent: false, directorModules: ['career'] }))
      .token
    return post('/locks/career/unlock', { ...b, reason: b.reason || '核准补交' }, director)
  }
  return {
    openUpper,
    authorize,
    get db() {
      return instance.db
    },
    get app() {
      return instance.app
    },
    get scheduler() {
      return instance.scheduler
    },
    get now() {
      return now
    },
    get token() {
      return token
    },
    get ctx() {
      return { db: instance.db, now, actor: system }
    },
    clock,
    dir,
    request,
    confirmation: (p: string, b: Row, t: string, method = 'PUT') => request(method, p, b, 409, t, true),
    get,
    post,
    put,
    patch,
    init,
    login,
    student,
    term,
    submit,
    read,
    toggle,
    config,
    set: (d: string, time = '00:00') => (now = at(d, time)),
    advance: (ms: number) => (now += ms),
    restart: async () => {
      await instance.app.close()
      instance = await open()
    },
  }
}
export function plan(x: Row) {
  return {
    termId: 1,
    revision: x.revision,
    termGoalsVersion: x.termGoalsVersion,
    monthGoalsVersion: x.monthGoalsVersion,
    termGoals: ['学期目标'],
    monthGoals: ['月目标'],
    weekGoals: [{ clientId: 'g', content: '周目标' }],
    dailyTasks: x.participation.editableDates.map((taskDate: string) => ({
      taskDate,
      content: '行动' + taskDate,
      weekGoalClientId: 'g',
    })),
  }
}
export function edit(x: Row) {
  return {
    termId: 1,
    revision: x.revision,
    weekGoals: x.weekGoals,
    dailyTasks: x.dailyTasks.map(({ id, taskDate, content, weekGoalId }: Row) => ({
      id,
      taskDate,
      content,
      weekGoalId,
    })),
  }
}
export async function ready() {
  const f = await fixture()
  await f.init()
  const a = await f.student()
  await f.term()
  return { ...a, f }
}
export const plus = (n: number) => add(start, n)
