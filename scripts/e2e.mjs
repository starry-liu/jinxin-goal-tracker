import { verifyPhase2 } from './v24-e2e.mjs'
import { chromium } from 'playwright'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
import { createApp } from '../dist/server/app.js'
const dir = mkdtempSync(join(tmpdir(), 'jx-browser-'))
let now = Date.parse('2027-01-11T08:30:00+08:00')
let app,
  browser,
  page,
  phase = '',
  sent = 0
const errors = []
const expectedConflicts = []
const networkConflicts = []
const shots = process.argv.includes('--shots')
function step(name) {
  phase = name
  console.log(name)
}
async function shot(name) {
  if (!shots) return
  await page.locator('[role=status] > div').first().waitFor({ state: 'hidden' })
  await page.screenshot({ path: 'output/playwright/' + name + '.png', animations: 'disabled' })
}
try {
  // Keep setup-admin and the isolated HTTP server on the same Monday in Beijing.
  const output = execFileSync(
    process.execPath,
    ['--import', 'data:text/javascript,Date.now=()=>' + now, 'dist/server/setup-admin.js'],
    { encoding: 'utf8', env: { ...process.env, DATA_DIR: dir } },
  )
  const otp = output.trim().split(/\s+/).at(-1)
  const instance = await createApp({
    dir,
    clock: { now: () => now },
    live: false,
    transport: async () => {
      return ['UNKNOWN', 'FAILED', 'SUCCESS'][sent++]
    },
  })
  app = instance.app
  assert.equal(instance.db.one('select count(*) n from users where is_student=1').n, 0)
  const base = await app.listen({ host: '127.0.0.1', port: 0 })
  browser = await chromium.launch(
    process.env.PLAYWRIGHT_CHANNEL !== 'chrome' && existsSync(chromium.executablePath())
      ? { headless: true, channel: 'chromium' }
      : { channel: 'chrome' },
  )
  console.log(
    'Browser',
    process.env.PLAYWRIGHT_CHANNEL || browser.browserType().name(),
    browser.version(),
  )
  for (const width of [1440, 375]) await verifyPhase2(browser, width)
  page = await browser.newPage({
    viewport: { width: 1440, height: 1000 },
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
  })
  page.setDefaultTimeout(5500)
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => {
    if (m.type() !== 'error') return
    if (m.text().startsWith('Failed to load resource:') && m.text().includes('409'))
      networkConflicts.push(m.text())
    else errors.push(m.text())
  })
  page.on('response', (r) => {
    if (r.status() >= 400) console.log('HTTP', r.status(), new URL(r.url()).pathname)
  })
  const btn = (name, root = page) =>
    root.getByRole('button', { name, exact: typeof name === 'string' })
  const click = async (name) => btn(name).click()
  const link = async (name) => page.getByRole('link', { name }).click()
  const text = async (name) =>
    page
      .getByText(name, { exact: typeof name === 'string' })
      .first()
      .waitFor()
  const dialog = page.getByRole('dialog')
  async function confirm(name) {
    await btn(name, dialog).click()
    await dialog.waitFor({ state: 'hidden' })
  }
  const fill = (label, value) =>
    page
      .getByLabel(label, {
        exact: ['第一级：本学期总目标', '周目标内容', '月目标'].includes(label),
      })
      .first()
      .fill(value)
  const pass = 'Test-Initial-92',
    fresh = 'Stage-two-verified!'
  async function login(username, credential = pass) {
    await fill('登录账号', username)
    await fill('密码', credential)
    await click('登录')
    await page.waitForURL('**/change-password**')
    if (username === 'admin') assert.equal(await page.getByLabel('原密码').count(), 0)
    else await fill('原密码', credential)
    await fill('新密码', fresh)
    await fill('确认新密码', fresh)
    await click('确认修改密码')
    await btn('退出登录').waitFor()
  }
  const mobile = async (name, verify) => {
    await page.setViewportSize({ width: 375, height: 812 })
    await page.evaluate(() => window.scrollTo(0, 0))
    await page.waitForFunction(() => document.documentElement.scrollWidth <= 375)
    await verify?.()
    await shot(name + '-375')
    await page.setViewportSize({ width: 1440, height: 1000 })
  }
  step('PWA 安装引导、独立模式和非安全 HTTP 访问')
  for (const [ua, expected] of [
    ['iPhone Safari', '添加到主屏幕'],
    ['iPhone MicroMessenger', '在默认浏览器中打开'],
    ['Android wxwork', '在默认浏览器中打开'],
    ['Android Chrome', 'HTTPS'],
    ['standalone', ''],
  ]) {
    const mobilePage = await browser.newPage({
      userAgent: ua,
      viewport: { width: 375, height: 812 },
    })
    mobilePage.setDefaultTimeout(5500)
    mobilePage.on('pageerror', (e) => errors.push(e.message))
    mobilePage.on('console', (m) => {
      if (['error', 'warning'].includes(m.type())) errors.push(m.text())
    })
    // Serve the actual compiled files on a simulated LAN origin, without contacting a LAN device.
    await mobilePage.route('http://nas.test/**', async (route) => {
      const url = new URL(route.request().url())
      const r = await app.inject(url.pathname + url.search)
      await route.fulfill({
        status: r.statusCode,
        contentType: String(r.headers['content-type']),
        body: r.rawPayload,
      })
    })
    if (!expected)
      await mobilePage.addInitScript(() =>
        Object.defineProperty(navigator, 'standalone', { value: true }),
      )
    await mobilePage.goto('http://nas.test/login')
    await btn('登录', mobilePage).waitFor()
    assert.equal(await mobilePage.evaluate(() => window.isSecureContext), false)
    if (expected) {
      await btn('安装应用', mobilePage).click()
      await mobilePage.getByRole('dialog').getByText(expected, { exact: false }).first().waitFor()
      await btn('知道了', mobilePage).click()
    } else assert.equal(await btn('安装应用', mobilePage).count(), 0)
    await mobilePage.close()
  }
  step('空库初始化、登录回跳、强制改密')
  await page.goto(base + '/login?redirect=' + encodeURIComponent('/reports?moduleCode=career'))
  await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated')
  const active = await page.evaluate(
    async () => (await navigator.serviceWorker.ready).active?.scriptURL,
  )
  assert.equal(active, base + '/sw.js')
  for (const src of ['/apple-touch-icon.png', '/icons/icon-maskable-512.png']) {
    const valid = await page.evaluate(async (path) => {
      const image = new Image()
      image.src = path
      await image.decode()
      const canvas = document.createElement('canvas')
      const n = image.width
      canvas.width = canvas.height = n
      const ctx = canvas.getContext('2d')
      ctx.drawImage(image, 0, 0)
      const rgba = ctx.getImageData(0, 0, n, n).data
      let white = 0
      for (let i = 0; i < n * n; i++) {
        if (rgba[4 * i + 3] !== 255) return false
        const radius = Math.hypot((i % n) + 0.5 - n / 2, Math.floor(i / n) + 0.5 - n / 2)
        if (
          radius > n * (path.includes('maskable') ? 0.3 : 0.5) &&
          (rgba[4 * i] !== 79 || rgba[4 * i + 1] !== 70 || rgba[4 * i + 2] !== 229)
        )
          return false
        if (rgba[4 * i] === 255 && rgba[4 * i + 1] === 255 && rgba[4 * i + 2] === 255) white++
      }
      return white > n * n * 0.02
    }, src)
    assert(valid, src + ' 品牌图标底色、透明度与安全区')
  }
  await btn('安装应用').waitFor()
  await page.evaluate(() => {
    const prompt = new Event('beforeinstallprompt', { cancelable: true })
    Object.assign(prompt, {
      prompt: async () => {
        document.body.dataset.install = 'prompted'
      },
      userChoice: Promise.resolve({ outcome: 'dismissed' }),
    })
    window.dispatchEvent(prompt)
  })
  await click('安装应用')
  assert.equal(await page.locator('body').getAttribute('data-install'), 'prompted')
  assert.equal(await dialog.count(), 0)
  await login('admin', otp)
  assert.equal(new URL(page.url()).searchParams.get('moduleCode'), 'career')
  await text(/班级尚未开班/)
  await btn('安装应用', page.locator('header')).waitFor()
  await page.evaluate(() => window.dispatchEvent(new Event('appinstalled')))
  await btn('安装应用').waitFor({ state: 'hidden' })
  step('SW 离线壳层与联网后恢复登录态')
  await page.context().setOffline(true)
  try {
    const shell = await page.goto(base + '/workbench?moduleCode=career')
    assert(shell.fromServiceWorker())
    await text('当前处于离线状态')
    assert.equal(await page.getByLabel('登录账号').count(), 0)
  } finally {
    await page.context().setOffline(false)
  }
  await btn('退出登录').waitFor()
  await page.waitForURL('**/workbench?moduleCode=career')
  await link(/总报表/)
  await text(/班级尚未开班/)
  await shot('empty')
  await link(/前往班级管理/)
  step('候选学期排期确认及切换')
  await click('✓ 确认排期')
  await confirm('确认排期')
  await click('设为当前班级')
  await confirm('确认切换当前学期')
  await text('当前执行中')
  await shot('terms')
  step('规则试算、确认保存')
  await click(/模块时间规则与周中延期/)
  await fill('黄灯预警提前分钟数', '45')
  const endpoint = '**/api/v1/admin/terms/1/modules/career'
  const trialUrl = endpoint + '/preview'
  let release
  const pause = new Promise((resolve) => {
    release = resolve
  })
  await page.route(
    trialUrl,
    async (route) => {
      const response = await route.fetch()
      await pause
      await route.fulfill({ response })
    },
    { times: 1 },
  )
  const posted = page.waitForRequest(trialUrl)
  const response = page.waitForResponse(trialUrl)
  await click(/试算影响并保存/)
  const original = (await posted).postDataJSON()
  const minutes = page.getByLabel('黄灯预警提前分钟数')
  try {
    assert(await minutes.isDisabled(), '试算期间应锁定规则输入')
    await minutes.press('ArrowUp')
    assert.equal(await minutes.inputValue(), '45')
    assert(await page.getByLabel('计划截止时刻').isDisabled())
    assert(await page.getByLabel(/推迟后的截止时间/).isDisabled())
  } finally {
    release()
  }
  const snapshot = (await (await response).json()).data
  await dialog.waitFor()
  assert.equal(snapshot.next.dailyWarnLeadMinutes, 45)
  const diff = dialog.getByRole('row').filter({ hasText: '黄灯提前量' })
  assert.deepEqual(await diff.getByRole('cell').allTextContents(), [
    snapshot.old.dailyWarnLeadMinutes + ' 分钟',
    '45 分钟',
  ])
  assert(snapshot.affected.length > 1)
  for (const week of snapshot.affected)
    await dialog.getByText(week.weekStart, { exact: false }).first().waitFor()
  const put = page.waitForRequest(
    (r) => r.method() === 'PUT' && r.url().endsWith('/admin/terms/1/modules/career'),
  )
  await confirm('确认保存并热更新定时调度')
  assert.deepEqual((await put).postDataJSON(), {
    ...original,
    previewVersion: snapshot.previewVersion,
  })
  await text(/配置版本 v2/)
  assert.equal(await minutes.inputValue(), '45')
  await shot('rules')
  await btn('家庭模块', page.locator('main')).click()
  await click(/未启用 .*点击开启/)
  await click(/试算影响并保存/)
  await confirm('确认保存并热更新定时调度')
  await btn('家庭模块', page.locator('header')).waitFor()
  await btn('健康模块', page.locator('main')).click()
  await text('健康模块 启用状态')
  await page.getByLabel('未启用时顶栏显示策略').selectOption('HIDDEN')
  await click(/试算影响并保存/)
  await confirm('确认保存并热更新定时调度')
  assert.equal(
    await page
      .locator('header')
      .getByText(/健康模块/)
      .count(),
    0,
  )
  await mobile('rules')
  step('新增学员和兼任总监')
  async function addStudent(name, username) {
    await click('人员账号库')
    await click('新建账号')
    await fill('姓名', name)
    await fill('登录名', username)
    await fill('岗位', username === 'lin' ? '客户经理' : '运营')
    await fill('初始密码', pass)
    await confirm('确认保存')
    await text(name + ' · ' + username)
    await click(/成员与角色/)
    await click('从账号库选入本班')
    await dialog.getByLabel(name + ' · ' + username).check()
    if (username === 'chen') await dialog.getByLabel('事业总监').check()
    await click('预览影响')
    await confirm('确认变更')
  }
  async function assign(name, module) {
    await btn('修改角色', page.locator('article').filter({ hasText: name })).click()
    await dialog.getByLabel(module + '总监').check()
    await click('预览影响')
    await confirm('确认变更')
    await text(new RegExp(module + '模块总监.*' + name))
  }
  for (const [name, username] of [
    ['林舒', 'lin'],
    ['陈默', 'chen'],
    ['郑雅文', 'zheng'],
  ]) {
    await addStudent(name, username)
  }
  await assign('郑雅文', '家庭')
  await shot('users')
  await mobile('users')
  await click(/企微双通道/)
  await text('暂无投递记录')
  step('模拟企微双群配置、单片核对与失败重试')
  const hook = 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=isolated-browser-test-'
  await fill('学员大群 Webhook', hook + 'one')
  await fill('总监督导群 Webhook', hook + 'two')
  await click('保存双群配置')
  await text(/^\*{4}[a-f0-9]{6}$/)
  assert.equal(await page.getByLabel('学员大群 Webhook').inputValue(), '')
  assert(!(await page.locator('body').innerText()).includes(hook))
  for (const button of ['发送学员大群测试卡片', '发送总监督导群测试']) {
    await click(button)
    await confirm('确认发送')
    await instance.scheduler.queue.drain()
  }
  await click('刷新投递日志')
  await page.locator('tbody').getByText('UNKNOWN', { exact: true }).first().waitFor()
  await page.locator('tbody').getByText('FAILED', { exact: true }).first().waitFor()
  await click('人工核对')
  await dialog.getByLabel(/已送达 DELIVERED/).check()
  await confirm('确认')
  await page.locator('tbody').getByText('SUCCESS', { exact: true }).first().waitFor()
  await click('重试')
  await confirm('确认')
  await instance.scheduler.queue.drain()
  await click('刷新投递日志')
  await page.locator('tbody').getByText('SUCCESS', { exact: true }).nth(1).waitFor()
  await click(/在线热备与审计/)
  await click(/立即创建在线热备/)
  await click('下载 .db')
  await fill('管理员当前密码', fresh)
  const file = page.waitForEvent('download')
  await confirm('验证并下载')
  assert.equal(
    readFileSync(await (await file).path())
      .subarray(0, 15)
      .toString(),
    'SQLite format 3',
  )
  await click('退出登录')
  step('学员四级目标、未到月、周草稿、正式提交')
  await login('lin')
  await link(/总报表/)
  await btn(/感召模块/).click()
  await text('感召模块暂未开放')
  // Delay a real response so the next module wins even when it arrives first.
  let resume
  const gate = new Promise((resolve) => {
    resume = resolve
  })
  await page.route(
    '**/api/v1/reports/family/panorama*',
    async (route) => {
      const response = await route.fetch()
      await gate
      await route.fulfill({ response })
    },
    { times: 1 },
  )
  const pending = page.waitForRequest('**/api/v1/reports/family/panorama*')
  await click('家庭模块')
  await pending
  await click('事业模块')
  await btn('林舒 2027年1月第2周').waitFor()
  const arrived = page.waitForResponse('**/api/v1/reports/family/panorama*')
  resume()
  await arrived
  await text('事业模块 · 全员目标任务总报表')
  await click('林舒 2027年1月第2周')
  await page.waitForURL(/workbench.*weekStart=2027-01-11/)
  await page.locator('#week-2027-01-11').waitFor()
  await page.evaluate(() => window.scrollTo(0, 0))
  await click(/编辑学期总目标/)
  await fill('第一级：本学期总目标', '提升重点客户续约率')
  await confirm('保存（共 1 条）')
  await click(/编辑 1月目标/)
  await fill('月目标', '完成一月回访')
  await confirm('保存（共 1 条）')
  await click(/提前设未到月目标/)
  await fill('月目标', '完成二月报价')
  await confirm('保存（共 1 条）')
  await text(/完成二月报价/)
  const row = page.locator('#week-2027-01-11')
  await btn('+ 添加本周目标', row).click()
  await fill('周目标内容', '确认本周回访计划')
  await confirm('保存（共 1 条）')
  for (const d of '一二三四五') {
    await btn('+ 编排周' + d + '行动', row).click()
    await dialog
      .getByLabel('具体行动内容')
      .last()
      .fill('回访客户' + d)
    await confirm('保存本周每日行动')
    await text('回访客户' + d)
  }
  await text(/每日行动 5\/5天/)
  await btn('确认本周承诺（正式提交）', row).click()
  await confirm('确认正式提交')
  const today = page.getByLabel('打卡任务 回访客户一')
  await today.check()
  await text('打卡成功')
  const future = page.getByLabel('打卡任务 回访客户二')
  await future.click({ force: true })
  assert.equal(await future.isChecked(), false)
  await text(/禁止提前勾选/)
  await shot('workbench')
  step('已完成行动修改确认与并发版本冲突')
  async function conflict(button, code) {
    const result = page.waitForResponse((r) => r.status() === 409)
    await btn(button, dialog).click()
    assert.equal((await (await result).json()).code, code)
    expectedConflicts.push(code)
  }
  await click('编辑行动 回访客户一')
  await fill('具体行动内容', '回访客户一并登记')
  await conflict('保存本周每日行动', 'TASK_CHANGE_CONFIRMATION_REQUIRED')
  await confirm('确认清除并保存')
  const edited = page.getByLabel('打卡任务 回访客户一并登记')
  await edited.waitFor()
  assert.equal(await edited.isChecked(), false)
  await edited.check()
  await text('打卡成功')
  await click('编辑行动 回访客户二')
  await dialog.getByLabel('具体行动内容').nth(1).fill('需要保留的本地输入')
  const second = await browser.newPage()
  second.on('pageerror', (e) => errors.push(e.message))
  await second.goto(base + '/workbench')
  await second.getByLabel('登录账号').fill('lin')
  await second.getByLabel('密码', { exact: true }).fill(fresh)
  await btn('登录', second).click()
  await btn('编辑行动 回访客户二', second).click()
  await second.getByLabel('具体行动内容').nth(1).fill('第二个窗口更新')
  await btn('保存本周每日行动', second).click()
  await second.getByText('第二个窗口更新', { exact: true }).waitFor()
  await second.close()
  await conflict('保存本周每日行动', 'VERSION_CONFLICT')
  await text(/VERSION_CONFLICT/)
  assert.equal(await page.getByLabel('具体行动内容').nth(1).inputValue(), '需要保留的本地输入')
  await confirm('取消')
  await page.reload()
  await text('第二个窗口更新')
  await mobile('workbench')
  step('矩阵、单周明细、图表、筛选及 CSV')
  await link(/总报表/)
  await page.waitForFunction(
    () =>
      document.querySelectorAll('canvas').length === 2 &&
      [...document.querySelectorAll('canvas')].every(
        (c) => c.width > 0 && c.toDataURL().length > 5000,
      ),
  )
  await shot('reports')
  await click('收起为月内紧凑卡 ◀')
  await btn('展开 ▶').first().click()
  await click('全月展开')
  await text('03/29-04/04(跨月)')
  await text('12/28-01/03(跨月)')
  await text('01/11-01/17')
  await fill('搜索学员姓名或岗位', '客户经理')
  assert.equal(await page.locator('tbody tr').count(), 1)
  const csv = page.waitForEvent('download')
  await click(/导出当前范围/)
  const bytes = readFileSync(await (await csv).path())
  assert.equal(bytes.subarray(0, 3).toString('hex'), 'efbbbf')
  assert(bytes.toString().includes('林舒') && !bytes.toString().includes('陈默'))
  await fill('搜索学员姓名或岗位', '')
  await click(/单周每日打卡督导明细/)
  await text('1/1 ✓')
  await page
    .locator('tbody tr')
    .filter({ hasText: '林舒' })
    .locator('td')
    .first()
    .getByText('客户经理')
    .waitFor()
  await mobile('reports', async () => {
    const table = page.locator('table').filter({ hasText: '计划提交结论' })
    const first = table.locator('tbody tr').filter({ hasText: '林舒' }).locator('td').first()
    const heading = table.getByRole('columnheader', { name: '学员' })
    const scroll = table.locator('..')
    const x = async (item) => (await item.boundingBox()).x
    const left = await x(first)
    assert(left >= 0 && left < 80)
    await scroll.evaluate((el) => {
      el.scrollLeft = el.scrollWidth
    })
    assert(await scroll.evaluate((el) => el.scrollLeft > 400))
    assert(Math.abs((await x(first)) - left) < 1)
    assert(Math.abs((await x(heading)) - left) < 1)
    assert.match(await first.innerText(), /林舒\s*客户经理/)
    await scroll.evaluate((el) => {
      el.scrollLeft = 0
    })
  })
  await page.getByLabel('选择单周督导周次').selectOption('2027-01-04')
  const historical = page.waitForEvent('download')
  await click(/导出历史单周快照/)
  const fileData = readFileSync(await (await historical).path())
  assert.equal(fileData.subarray(0, 3).toString('hex'), 'efbbbf')
  await click(/收起趋势图表/)
  assert.equal(await page.locator('canvas').count(), 0)
  await click(/展开月.*趋势图/)
  await page.locator('canvas').first().waitFor()
  await click('退出登录')
  step('总监只读巡检、键盘切换、权限守卫')
  await login('chen')
  await click(/督导视角/)
  await link(/个人维护与督导巡检/)
  await text(/陈默 · 个人目标/)
  await page.keyboard.press('ArrowRight')
  await page.locator('.bg-indigo-950.text-white').waitFor()
  assert.equal(await page.getByRole('button', { name: /编辑学期总目标/ }).count(), 0)
  await shot('inspect')
  await page.keyboard.press('ArrowLeft')
  await text(/陈默 · 个人目标/)
  await fill('快搜姓名', '林舒')
  await page.keyboard.press('ArrowRight')
  await text(/陈默 · 个人目标/)
  await btn(/林舒/).click()
  await text(/林舒 · 个人目标/)
  assert.equal(await today.count(), 0)
  await mobile('inspect')
  await page.goto(base + '/admin')
  await page.waitForURL('**/reports')
  await text(/全员目标任务总报表/)
  assert.equal(await page.getByRole('link', { name: /系统设定后台/ }).count(), 0)
  await click('退出登录')
  await page.waitForURL('**/login')
  step('真实逾期解锁、周中延期，提交记录保持不变')
  now += 2 * 3600000
  async function signIn(name) {
    await fill('登录账号', name)
    await fill('密码', fresh)
    await click('登录')
    await btn('退出登录').waitFor()
  }
  await fill('登录账号', 'chen')
  await fill('密码', fresh)
  await click('登录')
  await click(/督导视角/)
  await btn(/授权解锁补交/)
    .first()
    .click()
  await fill('解锁备注原因', '补交测试')
  await click('预览授权')
  await text(/实际到期/)
  await confirm('确认授权补交')
  await text('待补交(1)')
  const unlocked = page.locator('tbody tr').filter({ hasText: '超时待补交' })
  await unlocked.getByText('待补交', { exact: true }).waitFor()
  await click(/单周每日打卡督导明细/)
  const detail = page.locator('tbody tr').filter({ hasText: '已解锁待补交' }).locator('td').nth(2)
  await detail.waitFor()
  assert.match(await detail.innerText(), /截止 2027-01-11 22:30/)
  assert.doesNotMatch(await detail.innerText(), /10:00/)
  await click('退出登录')
  await signIn('admin')
  await click(/锁定与特殊处理/)
  assert.equal(await btn(/手动锁定|授权解锁补交/).count(), 0)
  await link(/模块时间规则与本周统一延期/)
  await fill('黄灯预警提前分钟数', '55')
  await click(/试算影响并保存/)
  await dialog.waitFor()
  assert.deepEqual(await diff.getByRole('cell').allTextContents(), ['45 分钟', '55 分钟'])
  async function rosterCheck() {
    await dialog
      .getByText(/其中已解锁 1 人/)
      .first()
      .waitFor()
    for (const name of ['陈默', '林舒', '郑雅文']) assert((await dialog.innerText()).includes(name))
    assert.match(await dialog.innerText(), /未交 2 人/)
    assert.match(await dialog.innerText(), /已交 1 人/)
  }
  await rosterCheck()
  await confirm('取消')
  await click(/预览并执行本周统一延期/)
  await rosterCheck()
  const extension = dialog.getByRole('row').filter({ hasText: '本周截止' })
  assert.deepEqual(await extension.getByRole('cell').allTextContents(), [
    '2027-01-11 10:00',
    '2027-01-12 10:30',
  ])
  assert.match(await dialog.innerText(), /2027-01-11 10:00/)
  assert.match(await dialog.innerText(), /2027-01-12 10:30/)
  await text(/不受影响已交 1 人/)
  await text(/受影响未交 2 人/)
  await confirm(/确认应用周中延期/)
  await link(/总报表/)
  await text(/本周已统一延期至/)
  assert.equal(await btn(/授权解锁补交/).count(), 0)
  step('兼任学员打卡后巡检栏周月进度与切换一致')
  await link(/系统设定后台/)
  await assign('林舒', '事业')
  await click('退出登录')
  await fill('登录账号', 'lin')
  await fill('密码', fresh)
  await click('登录')
  await click(/督导视角/)
  await link(/个人维护与督导巡检/)
  const mine = page.locator('button[id^=student-]').filter({ hasText: '林舒' })
  async function inspectProgress(week, month) {
    await mine
      .filter({ hasText: new RegExp('本周\\s*' + week + '%.*1月\\s*' + month + '%') })
      .waitFor()
    await page.keyboard.press('ArrowRight')
    await page.locator('.bg-indigo-950.text-white').waitFor()
    assert(
      (await mine.innerText()).replace(/\s/g, '').includes('本周' + week + '%·1月' + month + '%'),
    )
    await mine.click()
    await text(/林舒 · 个人目标/)
  }
  await edited.uncheck()
  await inspectProgress('0.0', '0.0')
  await edited.check()
  await inspectProgress('20.0', '6.7')
  await click('退出登录')
  await page.waitForURL('**/login')
  step('跨过延期截止后新加入学员宽限与逾期锁定独立展示')
  now = Date.parse('2027-01-12T12:00:00+08:00')
  await fill('登录账号', 'admin')
  await fill('密码', fresh)
  await click('登录')
  await link(/系统设定后台/)
  await addStudent('新学员', 'onboard')
  await link(/总报表/)
  await btn('新学员 2027年1月第2周').getByText('宽限待填').waitFor()
  await click(/单周每日打卡督导明细/)
  const grace = page.locator('tbody tr').filter({ hasText: '新学员' }).locator('td').nth(2)
  await grace.getByText('入学宽限待填').waitFor()
  assert.match(await grace.innerText(), /截止 2027-01-13 12:00/)
  await text('未交已锁定')
  assert.deepEqual(expectedConflicts, ['TASK_CHANGE_CONFIRMATION_REQUIRED', 'VERSION_CONFLICT'])
  assert(networkConflicts.length <= expectedConflicts.length)
  const cachePaths = await page.evaluate(async () => {
    const keys = await caches.keys()
    const paths = []
    for (const key of keys) {
      const cache = await caches.open(key)
      for (const req of await cache.keys()) paths.push(new URL(req.url).pathname)
    }
    return paths
  })
  assert(cachePaths.includes('/index.html'))
  assert(cachePaths.some((path) => path.startsWith('/assets/')))
  assert.deepEqual(
    cachePaths.filter((path) => path === '/api' || path.startsWith('/api/')),
    [],
  )
  console.log('PWA cached paths:', cachePaths.length, 'API entries: 0')
  assert.equal(sent, 3)
  assert.deepEqual(errors, [])
  console.log(
    'PASS',
    browser.version(),
    'uncaught/unexpected errors:',
    errors.length,
    'expected 409:',
    expectedConflicts.length,
    'mock deliveries:',
    sent,
  )
} catch (e) {
  console.error(phase, errors)
  if (page) console.error((await page.locator('body').innerText()).slice(0, 420))
  if (page) {
    await shot('failure')
    console.log((await page.locator('body').innerText()).slice(-700))
  }
  throw e
} finally {
  await browser?.close()
  await app?.close()
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 })
}
