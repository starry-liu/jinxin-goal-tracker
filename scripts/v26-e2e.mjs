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
  for (const width of [1440, 375]) await run(width)
} finally {
  await browser.close()
}
async function run(width) {
  const dir = mkdtempSync(join(tmpdir(), 'lp-v26-'))
  const now = Date.parse('2027-01-18T08:30:00+08:00')
  const { app, db } = await createApp({
    dir,
    live: false,
    clock: { now: () => now },
    transport: async () => {
      throw Error('unexpected send')
    },
  })
  const viewport = { width, height: width === 375 ? 812 : 1000 }
  const context = await browser.newContext({ viewport }),
    errors = []
  const faultTabs = new Set()
  function watch(t) {
    t.setDefaultTimeout(9000)
    t.on('pageerror', (e) => errors.push(e.message))
    t.on('console', (m) => {
      if (
        faultTabs.has(t) &&
        m.location().url.endsWith('/auth/bootstrap') &&
        /Failed to load resource:.*(503|ERR_CONNECTION_RESET)/.test(m.text())
      )
        return
      if (m.type() === 'error' && !/Failed to load resource:.*(409|401|429|404)/.test(m.text()))
        errors.push(m.text())
    })
    t.on('response', (r) => {
      if (
        r.status() >= 400 &&
        !(
          (faultTabs.has(t) && r.status() === 503 && r.url().endsWith('/auth/bootstrap')) ||
          (r.status() === 409 && r.url().endsWith('/tasks')) ||
          (r.status() === 429 && r.url().endsWith('/login')) ||
          (r.status() === 401 &&
            /\/(bootstrap|change-password|download)$/.test(new URL(r.url()).pathname)) ||
          (r.status() === 404 && r.url().includes('career/panorama'))
        )
      )
        errors.push(r.url() + ' ' + r.status())
    })
  }
  context.on('page', watch)
  const page = await context.newPage()
  const panel = page.getByRole('dialog'),
    row = page.locator('#week-2027-01-18')
  const button = (name, root = page) =>
    root.getByRole('button', { name, exact: typeof name === 'string' })
  const click = (name, root) => button(name, root).click()
  const save = async (name) => {
    await click(name, panel)
    await panel.waitFor({ state: 'hidden' })
  }
  const layout = async () =>
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  const pass = 'Browser-26!'
  try {
    const url = await app.listen({ host: '127.0.0.1', port: 0 })
    const api = async (token, path, payload, method = 'POST') => {
      const r = await app.inject({
        url: '/api/v1' + path,
        headers: { authorization: 'Bearer ' + token },
        payload,
        method,
      })
      assert.equal(r.statusCode, 200, path + r.body.slice(0, 90))
      return r.json().data
    }
    const login = async (username, password) =>
      (await api('', '/auth/login', { username, password })).token
    const admin = (
      await api(await login('admin', issueAdmin(db, now)), '/auth/change-password', {
        newPassword: pass,
      })
    ).token
    await api(
      admin,
      '/admin/terms',
      { id: 1, startDate: '2027-01-18', endDate: '2027-02-14', isConfirmed: true, isCurrent: true },
      'PUT',
    )
    async function member(username, extra = {}) {
      const initial = 'Initial-260!'
      const { id } = await api(admin, '/admin/users', {
        termId: 1,
        isStudent: true,
        username,
        displayName: username,
        password: initial,
        ...extra,
      })
      const { token } = await api(await login(username, initial), '/auth/change-password', {
        oldPassword: initial,
        newPassword: pass,
      })
      return { id, token }
    }
    const alice = await member('Alice'),
      director = await member('Director', { directorModules: ['career'] })
    const go = (path) => page.goto(url + path)
    console.log(width, '登录、限流与持久化')
    await go('/login?redirect=/workbench')
    const user = page.getByLabel('登录账号'),
      pwd = page.getByLabel('密码', { exact: true })
    for (const field of [user, pwd])
      for (const [key, val] of Object.entries({
        autocapitalize: 'none',
        autocorrect: 'off',
        spellcheck: 'false',
      }))
        assert.equal(await field.getAttribute(key), val)
    await pwd.fill(' abc ')
    await page.getByText(/检测到密码首尾/).waitFor()
    await click('显示密码')
    assert.equal(await pwd.getAttribute('type'), 'text')
    await click('隐藏密码')
    await user.fill('Alice')
    await pwd.fill(pass)
    await click('登录')
    await row.waitFor()
    assert(await page.evaluate(() => localStorage.jwt && !sessionStorage.jwt))
    const other = await context.newPage()
    await other.goto(url + '/workbench')
    await other.locator('#week-2027-01-18').waitFor()
    await other.close()
    const writes = []
    page.on('request', (r) => {
      if (r.url().includes('/workbench/') && ['PUT', 'POST'].includes(r.method()))
        writes.push([r.url(), r.postDataJSON()])
    })
    const paste = (el, text) =>
      el.evaluate((input, text) => {
        const clipboardData = new DataTransfer()
        clipboardData.setData('text/plain', text)
        input.dispatchEvent(
          new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }),
        )
      }, text)
    const long = '目标' + 'X'.repeat(90)
    for (const [i, [btn, path, key]] of [
      ['✎ 编辑学期总目标', '/term-goals', 'termGoals'],
      ['✎ 编辑 1月目标', '/months/2027-01/goals', 'monthGoals'],
      ['+ 添加本周目标', '/goals', 'weekGoals'],
    ].entries()) {
      console.log(width, key)
      await click(btn, i === 2 ? row : page)
      const inputs = panel.locator('input:not([type=checkbox])')
      assert.equal(await panel.getByLabel(/成果型承诺/).count(), i === 2 ? 1 : 0)
      assert.equal(await panel.locator('select,textarea').count(), 0)
      assert.equal(await inputs.count(), 1)
      await inputs.first().fill(long + i)
      await inputs.first().press('Enter')
      await inputs.nth(1).waitFor()
      assert(await inputs.nth(1).evaluate((e) => document.activeElement === e))
      await paste(inputs.nth(1), key + '甲\n' + key + '乙')
      assert.equal(await inputs.count(), 3)
      assert.equal(writes.length, i)
      await save('保存（共 3 条）')
      await page
        .getByText(key + '乙')
        .first()
        .waitFor()
      assert(writes[i][0].endsWith(path))
      assert.deepEqual(
        Object.keys(writes[i][1]).sort(),
        ['termId', key, i === 2 ? 'revision' : key + 'Version'].sort(),
      )
    }
    await click('+ 编排周三行动', row)
    await panel.locator('[data-day="2027-01-20"] input:focus').waitFor()
    await save('取消')
    await click('✎ 批量编排每日行动', row)
    assert.equal(await panel.locator('section').count(), 5)
    const input = panel.getByLabel('具体行动内容')
    await input.first().fill('日课')
    await input.first().press('Enter')
    await paste(input.nth(1), '阅读\n' + long)
    for (let i = 0; i < 2; i++) await button('⇄ 铺满其余天', panel).first().click()
    assert.equal(await input.count(), 7)
    await save('保存本周每日行动')
    await row.getByText(/每日行动 5\/5天/).waitFor()
    const list = writes[3][1].dailyTasks
    assert(writes[3][0].endsWith('/tasks') && list.length === 7)
    assert.equal(
      new Set(
        list
          .filter((t) => t.content === '日课' && t.weekGoalId === list[0].weekGoalId)
          .map((t) => t.taskDate),
      ).size,
      5,
    )
    await layout()
    if (width === 375)
      assert(
        await row.evaluate(
          (r) =>
            getComputedStyle(r).display === 'block' &&
            r.scrollWidth <= r.clientWidth &&
            r.cells[2].offsetTop > r.cells[1].offsetTop,
        ),
      )
    console.log(width, '过渡锁与同步')
    db.insert('period_lock_rules', {
      moduleCode: 'career',
      termId: 1,
      periodKey: '',
      lockAt: now + 86400000,
      isTransition: true,
    })
    const management = await browser.newPage({ viewport })
    watch(management)
    await management.goto(url + '/login')
    await management.evaluate((t) => sessionStorage.setItem('jwt', t), admin)
    await management.goto(url + '/admin?tab=modules')
    await management.getByLabel(/一键清除全部过渡锁/).check()
    assert(await management.evaluate(() => !!localStorage.jwt && !sessionStorage.jwt))
    await management.getByLabel(/同步应用至当前/).check()
    await management.getByLabel('计划截止时刻').fill('11:00')
    await management.getByLabel('L3 时间').fill('11:00')
    await click(/试算影响并保存/, management)
    await management.getByText(/将清除旧版/).waitFor()
    await management.getByText(/同步已有周.*2027-01-18/).waitFor()
    await click(/确认保存并热更新/, management)
    await management.getByRole('dialog').waitFor({ state: 'hidden' })

    assert(!db.one('select 1 from period_lock_rules where is_transition=1'))
    await page.reload()
    await row.getByText(/个人截止.*11:00/).waitFor()
    const read = () =>
      api(alice.token, '/workbench/career?termId=1&weekStart=2027-01-18', undefined, 'GET')
    const draft = await read()
    assert.deepEqual(
      draft.dailyTasks.map((t) => t.content),
      list.map((t) => t.content),
    )
    assert.equal(draft.locks.L4.automaticAt, now + 9000000)
    await click('确认本周承诺（正式提交）', row)
    await save('确认正式提交')
    assert.deepEqual(writes[4][1], { termId: 1, revision: draft.revision })
    const check = row.getByLabel('打卡任务 阅读')
    await check.check()
    await page.getByText('打卡成功').first().waitFor()
    console.log(width, 'P2-02 同步提前与 P1-02 备份验密')
    await management.reload()
    await management.getByLabel(/同步应用至当前/).check()
    await management.getByLabel('计划催填时刻').fill('07:30')
    await management.getByLabel('计划截止时刻').fill('08:00')
    await management.getByLabel('L3 时间').fill('08:00')
    await click(/试算影响并保存/, management)
    const impact = management.getByRole('dialog')
    await impact.getByText('本周学员状态与成绩影响明细').waitFor()
    await impact.getByText(/按时提交 → 补交/).waitFor()
    await impact.getByText(/按时率下降/).waitFor()
    await impact.getByText(/立即锁定/).waitFor()
    await impact
      .getByText(/L4 开放 → 锁定/)
      .first()
      .waitFor()
    await click('取消', impact)
    await click(/在线热备与审计/, management)
    await click(/立即创建在线热备/, management)
    await click('下载 .db', management)
    await management.getByLabel('管理员当前密码').fill('Wrong-260')
    await click('验证并下载', impact)
    await impact.getByText('管理员密码校验未通过').waitFor()
    assert.equal(await management.evaluate(() => localStorage.jwt), admin)
    await management.close()
    console.log(width, '确认与并发')
    await click('编辑行动 阅读', row)
    await input.nth(1).fill('本地阅读')
    await click('保存本周每日行动', panel)
    await button('确认清除并保存', panel).waitFor()
    const concurrent = await context.newPage()
    await concurrent.goto(url + '/workbench')
    await click('编辑行动 阅读', concurrent)
    await concurrent.getByLabel('具体行动内容').nth(1).fill('远端阅读')
    await click('保存本周每日行动', concurrent)
    await click('确认清除并保存', concurrent)
    await concurrent.getByLabel('打卡任务 远端阅读').waitFor()
    await concurrent.close()
    await saveConflict()
    async function saveConflict() {
      await click('确认清除并保存', panel)
      await panel.getByText(/VERSION_CONFLICT/).waitFor()
      assert.equal(await input.nth(1).inputValue(), '本地阅读')
      assert((await read()).dailyTasks.some((t) => t.content === '远端阅读' && !t.isCompleted))
      await save('取消')
    }
    const override = {
      termId: 1,
      weekStart: '2027-01-18',
      targetScope: 'USER',
      targetUserId: alice.id,
      levels: ['L4'],
      reason: '关联保护',
    }
    await api(director.token, '/locks/career', { ...override, action: 'LOCKED' })
    await page.reload()
    await click('✎ 编辑本周目标', row)
    assert(await button('删除第1条', panel).isDisabled())
    await panel.getByText(/已关联每日行动且 L4 已锁/).waitFor()
    await save('取消')
    await api(director.token, '/locks/career', { ...override, action: 'DEFAULT' })
    await page.reload()
    await row.getByLabel('打卡任务 远端阅读').check()
    await page.getByText('打卡成功').first().waitFor()
    await go('/today')
    await click(/已完成 1 项/)
    await page
      .getByText(/远端阅读/)
      .first()
      .waitFor()
    await layout()
    assert(
      await page.evaluate(async () => {
        await navigator.serviceWorker.ready
        for (const name of await caches.keys())
          if (
            (await (await caches.open(name)).keys()).some((r) =>
              new URL(r.url).pathname.startsWith('/api/'),
            )
          )
            return false
        return true
      }),
    )
    console.log(width, 'P1-02 错误原密码与失效 JWT')
    await go('/change-password')
    const session = await page.evaluate(() => localStorage.jwt)
    await page.getByLabel('原密码', { exact: true }).fill('Wrong-260')
    for (const name of ['新密码', '确认新密码'])
      await page.getByLabel(name, { exact: true }).fill('Changed-260!')
    await click('确认修改密码')
    await page.getByText('原密码输入错误').waitFor()
    assert.equal(await page.evaluate(() => localStorage.jwt), session)
    await api(admin, '/admin/users/' + alice.id + '/reset-password', { newPassword: 'Reset-261!' })
    await click('确认修改密码')
    await page.waitForURL('**/login')
    await user.waitFor()
    assert(await page.evaluate(() => !localStorage.jwt && !sessionStorage.jwt))
    async function exhaust(username) {
      for (let i = 0; i < 15; i++)
        assert.equal(
          (
            await app.inject({
              url: '/api/v1/auth/login',
              method: 'POST',
              payload: { username, password: 'invalid' },
            })
          ).statusCode,
          401,
        )
    }
    await exhaust('locked')
    await user.fill('locked')
    await pwd.fill('invalid')
    await click('登录')
    const alert = page.getByRole('alert')
    await alert.waitFor()
    assert(await button('登录').isDisabled())
    const before = await alert.innerText()
    await page.waitForFunction(
      (t) => document.querySelector('[role=alert]')?.innerText !== t,
      before,
    )
    console.log(width, 'P1-03 同一表单切换账号')
    await user.fill('Director')
    assert(await button('登录').isEnabled())
    assert(await alert.isHidden())
    await user.fill(' LOCKED ')
    await alert.waitFor()
    assert(await button('登录').isDisabled())
    console.log(width, 'P2-01-B 星号账号限流隔离')
    await member('*')
    await exhaust('*')
    await user.fill('*')
    assert(await button('登录').isEnabled())
    const limited = page.waitForResponse(
      (r) => r.url().endsWith('/auth/login') && r.status() === 429,
    )
    await click('登录')
    await limited
    await alert.waitFor()
    assert(await button('登录').isDisabled())
    await user.fill('Director')
    assert(await alert.isHidden())
    assert(await button('登录').isEnabled())
    await pwd.fill(pass)
    await pwd.press('Enter')
    await button('退出登录').waitFor()
    console.log(width, 'P2-01 已完成行动确认时转教练')
    await api(director.token, '/locks/career', { ...override, action: 'LOCKED' })
    await go('/workbench?userId=' + alice.id)
    await click('总监修改 / 补录', row)
    await click('编辑行动 远端阅读', row)
    await input.nth(1).fill('保留未存原稿')
    await panel.getByLabel(/操作原因/).fill('留档原因')
    await click('保存本周每日行动', panel)
    await button('确认清除并保存', panel).waitFor()
    const path = '/admin/users/' + alice.id
    const { roleVersion } = await api(
      admin,
      path,
      { termId: 1, previewOnly: true, isCoach: true },
      'PATCH',
    )
    await api(
      admin,
      path,
      { termId: 1, isCoach: true, confirmRoleChange: true, roleVersion },
      'PATCH',
    )
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await panel.getByText(/原学员已不可操作/).waitFor()
    assert.match(await panel.locator('textarea[readonly]').inputValue(), /保留未存原稿/)
    assert.equal(await panel.locator('input[readonly]').inputValue(), '留档原因')
    assert(await button('确认清除并保存', panel).isDisabled())
    await save('取消')
    await api(admin, path, { termId: 1, isCoach: false, isStudent: true }, 'PATCH')
    await api(director.token, '/locks/career', {
      termId: 1,
      targetUserId: alice.id,
      targetScope: 'USER',
      levels: ['L1'],
      action: 'LOCKED',
      reason: '检查对象',
    })
    await go('/workbench?userId=' + alice.id)
    await click(/总监修改 .*补录学期目标/)
    const first = panel.locator('input').first()
    await first.fill('原学员内容')
    await panel.getByLabel(/修改原因/).fill('核对')
    await api(admin, '/admin/users/' + alice.id, { status: 'DISABLED' }, 'PATCH')
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await panel.getByText(/原学员已不可操作/).waitFor()
    assert.equal(await first.inputValue(), '原学员内容')
    assert(await button(/保存（共/, panel).isDisabled())
    await save('取消')
    await click('退出登录')
    await user.waitFor()
    assert(await page.evaluate(() => !localStorage.jwt && !sessionStorage.jwt))
    console.log(width, 'P1-01 迟到的旧账号 401 和跨标签换登')
    await member('Bob')
    await member('Carol')
    await user.fill('Bob')
    await pwd.fill(pass)
    await click('登录')
    await button('退出登录').waitFor()
    const stale = await context.newPage()
    await stale.goto(url + '/workbench')
    await click('✎ 编辑学期总目标', stale)
    await stale.getByRole('dialog').locator('input').first().fill('Bob 专属草稿')
    let release
    const gate = new Promise((resolve) => (release = resolve))
    const held = new Promise((resolve) =>
      stale.route(
        '**/auth/bootstrap*',
        async (route) => {
          resolve()
          await gate
          await route.continue()
        },
        { times: 1 },
      ),
    )
    await stale.evaluate(() => window.dispatchEvent(new Event('online')))
    await held
    await click('退出登录')
    await stale.getByLabel('登录账号').waitFor()
    assert.equal(await stale.getByRole('dialog').count(), 0)
    await user.fill('Carol')
    await pwd.fill(pass)
    await click('登录')
    await button('退出登录').waitFor()
    const jwt = await page.evaluate(() => localStorage.jwt)
    await stale.locator('header').getByText('Carol', { exact: true }).waitFor()
    const response = stale.waitForResponse(
      (r) => r.status() === 401 && new URL(r.url()).pathname.endsWith('/bootstrap'),
    )
    release()
    await response
    await stale.reload()
    await stale.locator('header').getByText('Carol', { exact: true }).waitFor()
    assert.equal(await page.evaluate(() => localStorage.jwt), jwt)
    console.log(width, 'P1-01-B 被动标签 503 与冷启动连接重置')
    await click('退出登录')
    await stale.getByLabel('登录账号').waitFor()
    faultTabs.add(stale)
    let respond
    const pending = new Promise((resolve) => (respond = resolve))
    await stale.route(
      '**/auth/bootstrap*',
      async (route) => {
        await pending
        await route.fulfill({ status: 503, json: { code: 'UNAVAILABLE' } })
      },
      { times: 1 },
    )
    const passive = stale.waitForRequest('**/auth/bootstrap*')
    await user.fill('Bob')
    await pwd.fill(pass)
    await click('登录')
    await passive
    await button('退出登录').waitFor()
    await go('/workbench')
    await click('✎ 编辑学期总目标')
    const primaryDraft = panel.locator('input').first()
    await primaryDraft.fill('主标签未保存草稿')
    const shared = await page.evaluate(() => localStorage.jwt)
    assert(shared)
    respond()
    for (const startup of [false, true]) {
      if (startup) {
        await stale.route('**/auth/bootstrap*', (route) => route.abort('connectionreset'), {
          times: 1,
        })
        await stale.goto(url + '/workbench')
      }
      await stale.getByText('身份同步或连接暂时异常').waitFor()
      assert.equal(await stale.locator('header, [role=dialog], #week-2027-01-18').count(), 0)
      assert.equal(await stale.evaluate(() => localStorage.jwt), shared)
      await click('重试连接', stale)
      await stale.locator('header').getByText('Bob', { exact: true }).waitFor()
      assert.equal(await page.evaluate(() => localStorage.jwt), shared)
      assert.equal(await primaryDraft.inputValue(), '主标签未保存草稿')
    }
    faultTabs.delete(stale)
    await stale.close()
    assert.deepEqual(errors, [])
    console.log('PASS v26', width)
  } finally {
    await context.close()
    await app.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
  }
}
