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
    process.env.PLAYWRIGHT_CHANNEL ||
    (existsSync(chromium.executablePath()) ? 'chromium' : 'chrome'),
})
try {
  for (const width of [1440, 375]) {
    await verify(width, true)
    await verify(width, false)
  }
} finally {
  await browser.close()
}

async function verify(width, gate) {
  const dir = mkdtempSync(join(tmpdir(), 'lp-v25-'))
  const time = (d) => Date.parse(d + 'T08:30:00+08:00')
  const first = '2027-01-18',
    current = '2027-01-25',
    future = '2027-02-01'
  const startDay = gate ? current : first
  let now = time(startDay)
  const { app, db } = await createApp({
    dir,
    live: false,
    clock: { now: () => now },
    transport: async () => {
      throw Error('unexpected send')
    },
  })
  const context = await browser.newContext({
    viewport: { width, height: width === 375 ? 812 : 1000 },
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
  })
  const page = await context.newPage()
  page.setDefaultTimeout(9000)
  const errors = [],
    requests = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => {
    // D1/D2 的刻意冲突由下方逐次断言 HTTP 状态、版本与响应体。
    if (
      gate &&
      /^Failed to load resource:.*409/.test(m.text()) &&
      m.location().url.endsWith('/career/week/' + current + '/reflection')
    )
      return
    if (m.type() === 'error') errors.push(m.location().url + ' ' + m.text())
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
      { id: 1, startDate: startDay, endDate: '2027-02-14', isConfirmed: true, isCurrent: true },
      'PUT',
    )
    async function create(username, extra = {}) {
      const { id } = await api(
        now - time(startDay) >= 86400000 ? await token('admin') : admin,
        '/admin/users',
        {
          termId: 1,
          isStudent: !extra.isCoach,
          username,
          displayName: username,
          password: pass,
          ...extra,
        },
      )
      await api(await token(username, pass), '/auth/change-password', {
        oldPassword: pass,
        newPassword: fresh,
      })
      return id
    }
    const id = await create('alice')
    await create('other')
    if (!gate) await create('owner', { isStudent: false, directorModules: ['career'] })
    await create('coach', { isCoach: true })
    const wb = '/workbench/career',
      week = wb + '/week/',
      read = (auth, d) => api(auth, wb + '?termId=1&weekStart=' + d)
    for (const d of gate ? [current] : [first, current]) {
      now = time(d)
      const auth = await token('alice'),
        x = await read(auth, d)
      await api(auth, week + d + '/submit', {
        termId: 1,
        revision: x.revision,
        termGoalsVersion: x.termGoalsVersion,
        monthGoalsVersion: x.monthGoalsVersion,
        ...(d === startDay ? { termGoals: ['学期目标'], monthGoals: ['月目标'] } : {}),
        weekGoals: [{ clientId: 'g', content: '推进签约' }],
        dailyTasks: x.participation.editableDates.map((taskDate, i) => ({
          taskDate,
          content: ['拜访客户', '整理方案', '确认合同', '核对报价', '周会汇报'][i],
          weekGoalClientId: 'g',
        })),
      })
    }
    if (!gate) now = time('2027-01-26')
    if (!gate) {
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
    }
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
    const row = (d) => page.locator('#week-' + d)
    if (!gate) {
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
        const updated = page.waitForResponse('**/api/v1/today*')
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
        const input = dialog.getByLabel('本周我创造了什么成果？')
        for (const value of [text, text + '更新']) {
          await input.fill(value)
          await dialog.getByLabel('我的行动与承诺还有什么差距？').fill('时间不足')
          await dialog.getByLabel('下周我选择采取什么行动、需要哪些支持？').fill('提前预约')
          const saved = page.waitForResponse('**/reflection')
          await click('保存心得复盘', dialog)
          const r = (await (await saved).json()).data.reflection
          assert.equal(r.summary, value)
          assert.equal(r.revision, value === text ? 1 : 2)
        }
        assert.equal(await dialog.getByLabel('跟进评语').count(), 0)
        await close()
      }
      await click(/事业模块 · 写复盘/)
      await reflect('当周心得')
      await seen(/事业模块 · 已复盘/)
      const snapshot = () =>
        db.one(
          "select * from weekly_snapshots where user_id=? and week_start_date=? and module_code='career'",
          id,
          first,
        )
      const frozen = snapshot()
      assert(frozen)
      await career.getByText('进入工作台 →').click()
      await seen('已到期 100.0%', row(current))
      await click(/本周心得复盘/, row(first))
      await reflect('封周心得')
      assert.deepEqual(snapshot(), frozen)
      await click(/已复盘/, row(current))
      const unsaved = dialog.getByLabel('本周我创造了什么成果？')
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
      const draft = await read(await page.evaluate(() => localStorage.getItem('jwt')), future)
      assert(
        !draft.submitted &&
          draft.dailyTasks.length === 5 &&
          draft.dailyTasks.every((x) => !x.isCompleted),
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
        const auth = await page.evaluate(() => localStorage.getItem('jwt'))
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
          console.log(width, 'ROLE-UI 教练导航与权限说明')
          await page.getByRole('link', { name: '👁️ 教练巡检与跟进' }).waitFor()
          await seen('教练巡检 · 目标只读，可写跟进评语', page.locator('main'))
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
        assert.equal(await dialog.getByLabel('本周我创造了什么成果？').count(), 0)
        assert.equal(await button(/删除|编辑/, dialog).count(), 0)
        if (name !== 'owner') await seen('owner修订', dialog)
        if (name === 'admin') {
          await seen('coach修订', dialog)
          await seen('已完成本次跟进', dialog)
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
          await seen(/成员与角色 ·/)
          await click('从账号库选入本班')
          await dialog.getByLabel('教练', { exact: true }).check()
          assert(await dialog.getByLabel('考核学员').isDisabled())
          await seen('本班教练不能兼任学员或总监', dialog)
          await click('取消', dialog)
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
    } else {
      await page.goto(base + '/login')
      async function enter(tab, auth, path) {
        await tab.evaluate((jwt) => localStorage.setItem('jwt', jwt), auth)
        await tab.goto(base + path)
      }
      const reviewUrl = week + current + '/review'
      const dual = await create('dual', { directorModules: ['career'] })
      const second = await page.context().newPage()
      second.setDefaultTimeout(9000)
      second.on('pageerror', (e) => errors.push(e.message))
      second.on('console', (m) => {
        if (m.type() === 'error') errors.push(m.text())
      })
      await second.goto(base + '/login')
      try {
        for (const [caseId, name] of [
          ['D1', 'dual'],
          ['D2', 'other'],
        ]) {
          console.log(width, caseId, '双窗口心得并发')
          const auth = await token(name)
          await api(
            auth,
            week + current + '/reflection',
            { termId: 1, summary: '初稿', revision: 0 },
            'PUT',
          )
          for (const tab of [page, second]) {
            await enter(tab, auth, '/today')
            await click(/事业模块 · 已复盘/, tab)
            const input = tab.getByLabel('本周我创造了什么成果？')
            await input.waitFor()
            assert.equal(await input.inputValue(), '初稿')
            await input.fill(tab === page ? 'A 的未保存心得' : 'B 的最新心得')
          }
          const saved = second.waitForResponse('**/reflection')
          await click('保存心得复盘', second)
          assert.equal((await (await saved).json()).data.reflection.revision, 2)
          if (name === 'dual') {
            await dialog.getByLabel('跟进评语').fill('首次跟进')
            await click('新增跟进评语', dialog)
            await seen('首次跟进', dialog)
            await click('✎ 编辑', dialog)
            await dialog.getByLabel('跟进评语').fill('二次跟进')
            await click('保存评语修改', dialog)
            await seen('二次跟进', dialog)
          }
          const attempted = page.waitForResponse('**/reflection')
          await click('保存心得复盘', dialog)
          const response = await attempted
          assert.equal(response.status(), 409)
          assert.equal(response.request().postDataJSON().revision, 1)
          assert.equal((await response.json()).code, 'VERSION_CONFLICT')
          await seen('VERSION_CONFLICT', dialog)
          await seen('B 的最新心得', dialog)
          assert.equal(
            await dialog.getByLabel('本周我创造了什么成果？').inputValue(),
            'A 的未保存心得',
          )
          assert(await button('保存心得复盘', dialog).isDisabled())
          const currentValue = (await api(auth, reviewUrl)).reflection
          assert.equal(currentValue.summary, 'B 的最新心得')
          assert.equal(currentValue.revision, 2)
          await close()
        }
      } finally {
        await second.close()
      }
      console.log(width, 'D3 停用目标后保留评语并禁止写入')
      await enter(page, await token('coach'), '/reports')
      const dualRow = page.locator('tbody tr').filter({ hasText: 'dual' })
      await click(/📝/, dualRow)
      await dialog.getByLabel('跟进评语').fill('仅属于原学员')
      const before = requests.length
      await api(admin, '/admin/users/' + dual, { status: 'DISABLED' }, 'PATCH')
      await page.evaluate(() => window.dispatchEvent(new Event('online')))
      await seen('原学员已不可操作', dialog)
      assert.equal(await dialog.getByLabel('跟进评语').inputValue(), '仅属于原学员')
      assert(await button('新增跟进评语', dialog).isDisabled())
      assert(!requests.slice(before).some((u) => u.endsWith('/followups')))
      await close()
      await logout()
      console.log(width, 'Q1-A / Q1-B 督导跨点自动刷新')
      const at = (t) => Date.parse('2027-01-27T' + t + '+08:00')
      now = at('20:59:56')
      const screen = await page.context().newPage()
      screen.setDefaultTimeout(9000)
      screen.on('pageerror', (e) => errors.push(e.message))
      screen.on('console', (m) => {
        if (m.type() === 'error') errors.push(m.text())
      })
      try {
        await screen.goto(base + '/login')
        await screen.clock.install({ time: new Date(now - 60000) })
        await screen.clock.pauseAt(new Date(now))
        await enter(screen, await token('coach'), '/reports?focusWeek=' + current)
        const queue = screen.getByLabel('待跟进异常名单')
        const search = screen.getByPlaceholder('搜索学员姓名或岗位...')
        await search.fill('alice')
        const person = screen.locator('tbody tr').filter({ hasText: 'alice' })
        await seen('已到期 0.0% (0/2)', person)
        assert.equal(await queue.getByText(/今日临期/).count(), 0)
        await click(/📝/, person)
        const draft = screen.getByLabel('跟进评语')
        await draft.fill('跨日检核保留')
        async function cross(t) {
          const elapsed = at(t) - now
          now = at(t)
          const next = screen.waitForResponse('**/reports/career/panorama*')
          await screen.clock.fastForward(elapsed)
          const result = (await (await next).json()).data
          assert.equal(result.focusWeek.weekStart, current)
          assert.equal(await search.inputValue(), 'alice')
          assert.equal(await draft.inputValue(), '跨日检核保留')
        }
        await cross('21:00:01')
        await seen(/今日临期.*60 分钟/, queue)
        await screen.clock.fastForward(at('21:59:56') - now)
        now = at('21:59:56')
        await seen(/今日临期.*剩 1 分钟/, queue)
        await cross('22:00:01')
        await seen('已到期 0.0% (0/3)', person)
        assert.equal(await queue.getByText(/今日临期/).count(), 0)
      } finally {
        await screen.close()
      }
      console.log(width, 'R4-UI 免考周留档')
      now = Date.parse('2027-01-29T14:00+08:00')
      const friday = await create('friday'),
        fridayAuth = await token('friday'),
        coach = await token('coach')
      await api(fridayAuth, week + current + '/reflection', { summary: '宽限心得' }, 'PUT')
      await api(coach, week + current + '/followups', { userId: friday, content: '宽限评语' })
      now = Date.parse('2027-01-29T22:01+08:00')
      const x = await read(fridayAuth, current)
      const exempt = await api(fridayAuth, week + current + '/submit', {
        termId: 1,
        revision: x.revision,
        termGoalsVersion: x.termGoalsVersion,
        monthGoalsVersion: x.monthGoalsVersion,
        weekGoals: [],
        dailyTasks: [],
      })
      assert.equal(exempt.participating, false)
      async function history(root) {
        await click(/查看历史复盘与评语/, root)
        await seen('宽限心得', dialog)
        await seen('宽限评语', dialog)
        assert.equal(await dialog.locator('textarea,select').count(), 0)
        assert.equal(await button(/新增|保存|编辑/, dialog).count(), 0)
        await close()
      }
      for (const auth of [fridayAuth, coach]) {
        await enter(page, auth, '/workbench?userId=' + friday)
        await history(row(current))
        await go('/reports')
        const target = page.locator('tbody tr').filter({ hasText: 'friday' })
        await history(target)
        await click(/单周每日打卡督导明细/)
        await history(target)
      }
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
    console.log(
      'PASS v2.5',
      width,
      gate ? 'Gate B (2 expected HTTP 409)' : 'main',
      'unexpected console/page errors: 0, API cache entries: 0',
    )
  } catch (e) {
    console.error(errors, (await page.locator('body').innerText()).slice(-550))
    throw e
  } finally {
    await context.close()
    await app.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  }
}
