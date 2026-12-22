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
    existsSync(chromium.executablePath())
      ? { headless: true, channel: 'chromium' }
      : { channel: 'chrome' },
  )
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
  const btn = (name, root = page) => root.getByRole('button', { name, exact: typeof name === 'string' })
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
      .getByLabel(label, { exact: label === '月目标' })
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
  const mobile = async (name) => {
    await page.setViewportSize({ width: 375, height: 812 })
    await page.evaluate(() => window.scrollTo(0, 0))
    await page.waitForFunction(() => document.documentElement.scrollWidth <= 375)
    await shot(name + '-375')
    await page.setViewportSize({ width: 1440, height: 1000 })
  }
  step('空库初始化、登录回跳、强制改密')
  await page.goto(base + '/login?redirect=' + encodeURIComponent('/reports?moduleCode=career'))
  await login('admin', otp)
  assert.equal(new URL(page.url()).searchParams.get('moduleCode'), 'career')
  await text(/当前尚无活跃学期/)
  await shot('empty')
  await link(/前往系统设定后台/)
  step('候选学期排期确认及切换')
  await click('✓ 确认排期')
  await confirm('确认排期')
  await click('切换为当前学期')
  await confirm('确认切换当前学期')
  await text('当前活跃学期')
  await shot('terms')
  step('规则试算、确认保存')
  await click(/模块时间规则与周中延期/)
  await fill('黄灯预警提前分钟数', '45')
  await click(/试算影响并保存/)
  await confirm('确认保存并热更新定时调度')
  await text(/配置版本 v2/)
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
  await click(/成员与各模块总监设定/)
  for (const [name, username] of [
    ['林舒', 'lin'],
    ['陈默', 'chen'],
    ['郑雅文', 'zheng'],
  ]) {
    await click(/新增成员账号/)
    await fill('姓名 (display_name)', name)
    await fill('登录用户名', username)
    await fill('岗位 / 职务说明', username === 'lin' ? '客户经理' : '运营')
    await fill('初始密码', pass)
    if (username === 'chen') await dialog.getByLabel('事业模块总监').check()
    await confirm('创建成员并初始化参与区间')
    await text(new RegExp(username + '\\)'))
  }
  await btn('指派模块总监 →').nth(1).click()
  await dialog.getByText(/郑雅文/).click()
  await confirm('保存总监授权')
  await text('家庭模块总监')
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
  await text('UNKNOWN')
  await text('FAILED')
  await click('人工核对')
  await dialog.getByLabel(/已送达 DELIVERED/).check()
  await confirm('确认')
  await text('SUCCESS')
  await click('重试')
  await confirm('确认')
  await instance.scheduler.queue.drain()
  await click('刷新投递日志')
  await page.getByText('SUCCESS', { exact: true }).nth(1).waitFor()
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
  await btn('林舒 W3').waitFor()
  const arrived = page.waitForResponse('**/api/v1/reports/family/panorama*')
  resume()
  await arrived
  await text('事业模块 · 全员目标任务总报表')
  await click('林舒 W3')
  await page.waitForURL(/workbench.*weekStart=2027-01-11/)
  await page.locator('#week-3').waitFor()
  await page.evaluate(() => window.scrollTo(0, 0))
  await click(/维护总目标/)
  await fill('第一级：本学期总目标', '提升重点客户续约率')
  await fill('月目标', '完成一月回访')
  await confirm('保存目标设定')
  await click(/提前设未到月目标/)
  await fill('月目标', '完成二月报价')
  await confirm('保存目标设定')
  await text(/完成二月报价/)
  const row = page
    .locator('tr')
    .filter({ has: btn('✓ 正式提交') })
    .first()
  await btn('+ 周目标', row).click()
  await fill('周目标内容', '确认本周回访计划')
  await confirm('确认添加')
  for (const d of '一二三四五') {
    await btn('+ 添周' + d + '任务', row).click()
    await fill('具体行动内容', '回访客户' + d)
    await confirm('添加行动项')
    await text('回访客户' + d)
  }
  await btn('保存草稿', row).click()
  await confirm('保存草稿')
  await btn('✓ 正式提交', row).click()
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
  await conflict('保存修改', 'TASK_CHANGE_CONFIRMATION_REQUIRED')
  await confirm('确认清除并保存')
  const edited = page.getByLabel('打卡任务 回访客户一并登记')
  await edited.waitFor()
  assert.equal(await edited.isChecked(), false)
  await edited.check()
  await text('打卡成功')
  await click('编辑行动 回访客户二')
  await fill('具体行动内容', '需要保留的本地输入')
  const second = await browser.newPage()
  second.on('pageerror', (e) => errors.push(e.message))
  await second.goto(base + '/workbench')
  await second.getByLabel('登录账号').fill('lin')
  await second.getByLabel('密码').fill(fresh)
  await btn('登录', second).click()
  await btn('编辑行动 回访客户二', second).click()
  await second.getByLabel('具体行动内容').fill('第二个窗口更新')
  await btn('保存修改', second).click()
  await second.getByText('第二个窗口更新', { exact: true }).waitFor()
  await second.close()
  await conflict('保存修改', 'VERSION_CONFLICT')
  await text(/VERSION_CONFLICT/)
  assert.equal(await page.getByLabel('具体行动内容').inputValue(), '需要保留的本地输入')
  await confirm('取消')
  await page.reload()
  await text('第二个窗口更新')
  await mobile('workbench')
  step('矩阵、单周明细、图表、筛选及 CSV')
  await link(/总报表/)
  await page.waitForFunction(
    () =>
      document.querySelectorAll('canvas').length === 2 &&
      [...document.querySelectorAll('canvas')].every((c) => c.width > 0 && c.toDataURL().length > 5000),
  )
  await shot('reports')
  await click('收起为月内紧凑卡 ◀')
  await btn('展开 ▶').first().click()
  await click('全月展开')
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
  await mobile('reports')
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
  await link(/个人维护与督导巡检/)
  await text(/陈默 · 个人目标/)
  await page.keyboard.press('ArrowRight')
  await page.locator('.bg-indigo-950.text-white').waitFor()
  assert.equal(await page.getByRole('button', { name: /维护总目标/ }).count(), 0)
  await shot('inspect')
  await page.keyboard.press('ArrowLeft')
  await text(/陈默 · 个人目标/)
  await fill('快搜姓名', '林舒')
  await page.keyboard.press('ArrowRight')
  await text(/陈默 · 个人目标/)
  await btn(/林舒/).click()
  await text(/林舒 · 个人目标/)
  assert(await today.isDisabled())
  await mobile('inspect')
  await page.goto(base + '/admin')
  await page.waitForURL('**/reports')
  await text(/全员目标任务总报表/)
  assert.equal(await page.getByRole('link', { name: /系统设定后台/ }).count(), 0)
  await click('退出登录')
  step('真实逾期解锁、周中延期，提交记录保持不变')
  now += 2 * 3600000
  await fill('登录账号', 'admin')
  await fill('密码', fresh)
  await click('登录')
  await btn(/授权解锁补交/)
    .first()
    .click()
  await confirm('确认解锁开放补交')
  await text('待补交(1)')
  await link(/系统设定后台/)
  await click(/模块时间规则与周中延期/)
  await click(/预览并执行本周统一延期/)
  await text(/不受影响已交 1 人/)
  await text(/受影响未交 2 人/)
  await confirm(/确认应用周中延期/)
  await link(/总报表/)
  await text(/本周已统一延期至/)
  assert.equal(await btn(/授权解锁补交/).count(), 0)
  assert.deepEqual(expectedConflicts, ['TASK_CHANGE_CONFIRMATION_REQUIRED', 'VERSION_CONFLICT'])
  assert(networkConflicts.length <= expectedConflicts.length)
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
