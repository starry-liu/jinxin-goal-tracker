import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { createApp } from '../dist/server/app.js'
import { issueAdmin } from '../dist/server/db/migrate.js'

const browser = await chromium.launch({
  headless: true,
  channel:
    process.env.PLAYWRIGHT_CHANNEL || (existsSync(chromium.executablePath()) ? 'chromium' : 'chrome'),
})
try {
  for (const width of [1440, 375]) await verify(width)
} finally {
  await browser.close()
}

async function verify(width) {
  const dir = mkdtempSync(join(tmpdir(), 'lp-v25-'))
  const time = (d) => Date.parse(d + 'T08:30:00+08:00')
  const first = '2027-01-18',
    current = '2027-01-25',
    future = '2027-02-01'
  let now = time(first)
  const { app, db } = await createApp({
    dir,
    live: false,
    clock: { now: () => now },
    transport: async () => {
      throw Error('unexpected send')
    },
  })
  const page = await browser.newPage({
    viewport: { width, height: width === 375 ? 812 : 1000 },
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
  })
  page.setDefaultTimeout(9000)
  const errors = [],
    requests = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text())
  })
  page.on('request', (r) => requests.push(r.url()))
  try {
    const base = await app.listen({ host: '127.0.0.1', port: 0 })
    const pass = 'Start-2500',
      fresh = 'Fresh-2500!'
    async function api(token, path, payload, method = payload ? 'POST' : 'GET', expected = 200) {
      const res = await app.inject({
        url: '/api/v1' + path,
        method,
        payload,
        headers: { authorization: 'Bearer ' + token },
      })
      assert.equal(res.statusCode, expected, path + ' ' + res.body.slice(0, 150))
      return res.json().data
    }
    const token = async (username, password = fresh) =>
      (await api('', '/auth/login', { username, password })).token
    const admin = (
      await api(await token('admin', issueAdmin(db, now)), '/auth/change-password', {
        newPassword: fresh,
      })
    ).token
    const url = '/admin/modules/family'
    const config = { isEnabled: true }
    const { previewVersion } = await api(admin, url + '/preview', config)
    await api(admin, url, { ...config, previewVersion }, 'PUT')
    await api(
      admin,
      '/admin/terms',
      { id: 1, startDate: first, endDate: '2027-02-14', isConfirmed: true, isCurrent: true },
      'PUT',
    )
    async function create(username, extra = {}) {
      const { id } = await api(admin, '/admin/users', {
        username,
        displayName: username,
        password: pass,
        ...extra,
      })
      await api(await token(username, pass), '/auth/change-password', {
        oldPassword: pass,
        newPassword: fresh,
      })
      return id
    }
    const id = await create('alice')
    await create('other')
    await create('owner', { isStudent: false, directorModules: ['career'] })
    await create('coach', { isCoach: true })
    const wb = '/workbench/career',
      week = wb + '/week/',
      read = (auth, d) => api(auth, wb + '?termId=1&weekStart=' + d)
    for (const d of [first, current]) {
      now = time(d)
      const auth = await token('alice'),
        x = await read(auth, d)
      await api(auth, week + d + '/submit', {
        termId: 1,
        revision: x.revision,
        termGoalsVersion: x.termGoalsVersion,
        monthGoalsVersion: x.monthGoalsVersion,
        ...(d === first ? { termGoals: ['学期目标'], monthGoals: ['月目标'] } : {}),
        weekGoals: [{ clientId: 'g', content: '推进签约' }],
        dailyTasks: x.participation.editableDates.map((taskDate, i) => ({
          taskDate,
          content: ['拜访客户', '整理方案', '确认合同', '核对报价', '周会汇报'][i],
          weekGoalClientId: 'g',
        })),
      })
    }
    now = time('2027-01-26')
    const student = await token('alice')
    await api(
      student,
      week + future,
      {
        termId: 1,
        revision: (await read(student, future)).revision,
        weekGoals: [],
        dailyTasks: [{ taskDate: future, content: '拜访客户' }],
      },
      'PUT',
    )
    const button = (name, root = page) =>
      root.getByRole('button', { name, exact: typeof name === 'string' })
    const click = (name, root) => button(name, root).click()
    const seen = (text, root = page) => root.getByText(text).first().waitFor()
    const dialog = page.getByRole('dialog')
    const close = async () => {
      await click('关闭', dialog)
      await dialog.waitFor({ state: 'hidden' })
    }
    const layout = async () =>
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    async function login(name) {
      await page.goto(base + '/login?redirect=/today')
      await page.getByLabel('登录账号').fill(name)
      await page.getByLabel('密码', { exact: true }).fill(fresh)
      await click('登录')
      await page.waitForURL('**/' + (name === 'alice' || name === 'other' ? 'today' : 'reports'))
      await button('退出登录').waitFor()
    }
    async function logout() {
      await click('退出登录')
      await page.waitForURL('**/login')
    }
    const go = (path) => page.goto(base + path)
    const career = page.locator('[data-module=career]')
    console.log(width, '今日行动、往日欠项与复盘')
    await login('alice')
    await seen('往日未完成欠项', career)
    await seen(/日检核截止.*剩余/, career)
    const family = page.locator('[data-module=family]')
    await seen(/L1 总目标.*L4 每日行动/, family)
    await seen('缺失日期', family)
    await layout()
    const tick = async (name) => {
      const updated = page.waitForResponse('**/api/v1/today')
      await career.getByLabel('打卡 ' + name).click()
      assert((await updated).ok())
    }
    await tick('整理方案')
    await seen('1 / 1')
    await tick('拜访客户')
    await seen('已到期 100.0% (1/1)', career)
    assert.equal(await career.getByText(/往日未完成/).count(), 0)
    await layout()
    const reflect = async (text) => {
      const input = dialog.getByLabel('本周收获与心得')
      for (const value of [text, text + '更新']) {
        await input.fill(value)
        await dialog.getByLabel('卡点与未完成原因').fill('时间不足')
        await dialog.getByLabel('下周改进与行动调整').fill('提前预约')
        const saved = page.waitForResponse('**/reflection')
        await click('保存心得复盘', dialog)
        const r = (await (await saved).json()).data.reflection
        assert.equal(r.summary, value)
        assert.equal(r.revision, value === text ? 1 : 2)
      }
      assert.equal(await dialog.getByLabel('跟进评语').count(), 0)
      await close()
    }
    await click(/周心得/, career)
    await reflect('当周心得')
    await seen('已复盘', career)
    const snapshot = () =>
      db.one(
        "select * from weekly_snapshots where user_id=? and week_start_date=? and module_code='career'",
        id,
        first,
      )
    const frozen = snapshot()
    assert(frozen)
    await career.getByText('进入工作台 →').click()
    const row = (d) => page.locator('#week-' + d)
    await seen('已到期 100.0%', row(current))
    await click(/本周心得复盘/, row(first))
    await reflect('封周心得')
    assert.deepEqual(snapshot(), frozen)
    await click(/已复盘/, row(current))
    const unsaved = dialog.getByLabel('本周收获与心得')
    await unsaved.fill('切换前未保存的内容')
    await page.goBack()
    await seen('原学员已不可操作', dialog)
    assert.equal(await unsaved.inputValue(), '切换前未保存的内容')
    assert(await button('保存心得复盘', dialog).isDisabled())
    await close()
    console.log(width, '复制草稿、重复项和来源键')
    await go('/workbench?weekStart=' + future)
    await click(/复制上周计划/, row(future))
    await seen('与现有草稿同日同文', dialog)
    await layout()
    assert(await dialog.getByLabel(/自动跳过/).isChecked())
    await click('取消全选', dialog)
    await click('全选', dialog)
    const applied = page.waitForRequest('**/copy-apply')
    await click('确认合并到本周草稿', dialog)
    const body = (await applied).postDataJSON()
    assert(
      body.previewVersion &&
        body.goalIds[0].startsWith('goal:') &&
        body.taskIds.every((x) => x.startsWith('task:')),
    )
    await seen('整理方案', row(future))
    const draft = await read(student, future)
    assert(
      !draft.submitted && draft.dailyTasks.length === 5 && draft.dailyTasks.every((x) => !x.isCompleted),
    )
    assert.equal(draft.weekGoals.length, 1)
    await logout()
    await login('other')
    const otherToken = await token('other')
    await api(otherToken, week + current + '/review?userId=' + id, undefined, 'GET', 403)
    await go('/reports')
    const aliceRow = page.locator('tbody tr').filter({ hasText: 'alice' })
    await seen('明细受限', aliceRow)
    assert.equal(await button(/📝/, aliceRow).count(), 0)
    await logout()
    for (const name of ['owner', 'coach', 'admin']) {
      console.log(width, name, '巡检、权限与评语')
      await login(name)
      const auth = await page.evaluate(() => sessionStorage.getItem('jwt'))
      await api(auth, '/today', undefined, 'GET', 403)
      assert.equal(await page.locator('a[href^="/today"]').count(), 0)
      const queue = page.getByLabel('待跟进异常名单')
      await seen('逾期未交', queue)
      const card = queue.locator('article').filter({ hasText: 'other' })
      await click(/查看复盘|查看评语/, card)
      await seen('暂未填写心得复盘', dialog)
      await close()
      await click('进入工作台 →', card)
      await seen('other · 个人目标')
      const start = requests.length
      await go('/workbench')
      const pill = page.locator('#student-' + id)
      await seen(/本周.*%.*1月.*%/, pill)
      assert((await pill.innerText()).includes('📝'))
      assert(!requests.slice(start).some((url) => url.includes('/reports/career/panorama')))
      assert(
        requests
          .slice(start)
          .some((url) => url.includes('/workbench/career/panorama') && !url.includes('userId')),
      )
      await pill.click()
      await seen('alice · 个人目标')
      if (name === 'coach') {
        assert.equal(
          await button(
            /锁定与开放|授权补交|历史修订|学员排序|总监修改|维护总目标|正式提交|周目标$/,
          ).count(),
          0,
        )
        assert.equal(await page.locator('a[href^="/admin"]').count(), 0)
        for (const [method, path] of [
          ['PUT', week + current],
          ['PUT', wb + '/upper-goals'],
          ['POST', '/locks/career'],
          ['POST', '/locks/career/unlock'],
          ['PUT', '/roster/order'],
          ['PUT', '/admin/settings'],
        ])
          await api(auth, path, {}, method, 403)
      }
      await click(/已复盘/, row(current))
      await seen('当周心得更新', dialog)
      assert.equal(await dialog.getByLabel('本周收获与心得').count(), 0)
      assert.equal(await button(/删除|编辑/, dialog).count(), 0)
      if (name !== 'owner') await seen('owner修订', dialog)
      if (name === 'admin') {
        await seen('coach修订', dialog)
        await seen('已跟进闭环', dialog)
        assert.equal(await dialog.locator('textarea').count(), 0)
        await close()
        await go('/admin')
        const health = page.getByLabel('系统运行健康摘要')
        await seen('SQLite 正常', health)
        await click(/尚未验证/, health)
        await click(/立即创建在线热备/)
        await seen('完整性校验通过')
        await seen(/最近已验证热备.*\d{4}-\d\d-\d\d/, health)
        await click(/待补封/, health)
        await seen('学期时间周期设定与起止日对齐')
        await click(/企微失败/, health)
        await seen('企业微信双群机器人 Webhook')
        await click(/缺任总监/, health)
        await seen('全量成员账号')
      } else {
        const status = name === 'owner' ? 'FOLLOWING' : 'RESOLVED'
        await dialog.getByLabel('跟进状态').selectOption(status)
        await dialog.getByLabel('跟进评语').fill(name + '原文')
        await click('新增跟进评语', dialog)
        await seen(name + '原文', dialog)
        await click('✎ 编辑', dialog)
        const field = dialog.getByLabel('跟进评语')
        assert.equal(await field.inputValue(), name + '原文')
        await field.fill(name + '修订')
        await click('保存评语修改', dialog)
        await seen(name + '修订', dialog)
        await seen('已编辑', dialog)
        await layout()
        assert.equal(await button(/删除/, dialog).count(), 0)
        await close()
        await go('/reports')
        await click(/单周每日打卡督导明细/)
        await seen(/已到期 100.0%/, aliceRow)
        if (name === 'coach') {
          assert.equal(await button(/授权补交|学员排序|手动锁控|历史修订/).count(), 0)
          await go('/admin')
          await page.waitForURL('**/reports')
        }
      }
      await logout()
    }
    const paths = await page.evaluate(async () => {
      await navigator.serviceWorker.ready
      return (
        await Promise.all(
          (await caches.keys()).map(async (key) =>
            (await (await caches.open(key)).keys()).map((r) => new URL(r.url).pathname),
          ),
        )
      ).flat()
    })
    assert(paths.includes('/index.html'))
    assert.deepEqual(
      paths.filter((p) => /^\/api(\/|$)/.test(p)),
      [],
    )
    assert.deepEqual(errors, [])
    console.log('PASS v2.5', width, 'console/page errors: 0, API cache entries: 0')
  } catch (e) {
    console.error(errors, (await page.locator('body').innerText()).slice(-550))
    throw e
  } finally {
    await page.close()
    await app.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  }
}
