import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from '../dist/server/app.js'
import { issueAdmin } from '../dist/server/db/migrate.js'

export async function verifyPhase2(browser, width) {
  await runScenario(browser, width, false)
  await runScenario(browser, width, true)
}
async function runScenario(browser, width, gateB) {
  const dir = mkdtempSync(join(tmpdir(), 'lp-v24-'))
  let now = Date.parse('2027-01-18T08:30:00+08:00')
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
  page.setDefaultTimeout(8000)
  const errors = [],
    conflicts = []
  // B01 校准直接请求原学员工作台，停用后预期返回 404。
  const disabledTargets = new Set(),
    verifiedDisabled = new Set()
  function disabledBoard(url) {
    const u = new URL(url)
    return (
      u.pathname === '/api/v1/workbench/career/panorama' &&
      disabledTargets.has(u.searchParams.get('userId'))
    )
  }
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => {
    if (
      /^Failed to load resource:.*404/.test(m.text()) &&
      m.location().url &&
      disabledBoard(m.location().url)
    )
      return
    if (m.type() === 'error' && !/^Failed to load resource:.*409/.test(m.text()))
      errors.push(m.text())
  })
  page.on('response', (r) => {
    if (r.status() === 404 && disabledBoard(r.url()))
      return verifiedDisabled.add(new URL(r.url()).searchParams.get('userId'))
    if (r.status() === 409) conflicts.push(r.url())
    else if (r.status() >= 400) errors.push(r.status() + ' ' + r.url())
  })
  try {
    const base = await app.listen({ host: '127.0.0.1', port: 0 })
    const pass = 'Initial-2400',
      fresh = 'Fresh-2400!'
    const request = async (token, path, payload, method = payload ? 'POST' : 'GET') => {
      const res = await app.inject({
        url: '/api/v1' + path,
        method,
        payload,
        headers: { authorization: 'Bearer ' + token },
      })
      assert.equal(res.statusCode, 200, path + ' ' + res.body.slice(0, 160))
      return res.json().data
    }
    const token = async (username, password = fresh) =>
      (await request('', '/auth/login', { username, password })).token
    const admin = (
      await request(await token('admin', issueAdmin(db, now)), '/auth/change-password', {
        newPassword: fresh,
      })
    ).token
    const configure = async (m, b) => {
      const url = '/admin/modules/' + m
      const { previewVersion } = await request(admin, url + '/preview', b)
      await request(admin, url, { ...b, previewVersion }, 'PUT')
    }
    await configure('family', { isEnabled: true })
    await configure('career', { requireDailyEachDay: false })
    await request(
      admin,
      '/admin/terms',
      { id: 1, startDate: '2027-01-18', endDate: '2027-02-14', isConfirmed: true, isCurrent: true },
      'PUT',
    )
    async function create(username, displayName, extra = {}) {
      const x = await request(admin, '/admin/users', {
        termId: 1,
        isStudent: true,
        username,
        displayName,
        password: pass,
        ...extra,
      })
      const session = await request(await token(username, pass), '/auth/change-password', {
        oldPassword: pass,
        newPassword: fresh,
      })
      return { id: x.id, token: session.token }
    }
    const { id: a } = await create('alice', '小林')
    const { token: owner } = await create('owner', '小陈', { directorModules: ['career'] })
    const { id: late } = await create('late', '小周')
    await create('coach', '小马', { directorModules: ['family'] })
    const b = (name, root = page) =>
      root.getByRole('button', { name, exact: typeof name === 'string' })
    const click = (name, root) => b(name, root).click()
    const dialog = page.getByRole('dialog')
    const label = (name, root = page) => root.getByLabel(name, { exact: typeof name === 'string' })
    const seen = (t, root = page) => root.getByText(t).first().waitFor()
    const confirm = async (name) => {
      await click(name, dialog)
      await dialog.waitFor({ state: 'hidden' })
    }
    const current = page.locator('#week-2027-01-18'),
      future = page.locator('#week-2027-02-01')
    const layout = async () => {
      await page.waitForFunction(() => document.documentElement.scrollWidth <= innerWidth)
      if (await dialog.count())
        assert(
          await dialog.evaluate(
            (e) =>
              e.getBoundingClientRect().right <= innerWidth &&
              e.getBoundingClientRect().left >= 0 &&
              e.scrollWidth <= e.clientWidth,
          ),
        )
    }
    async function login(username, path = '/reports') {
      await page.goto(base + '/login?redirect=' + encodeURIComponent(path))
      await label('登录账号').fill(username)
      await label('密码').fill(fresh)
      await click('登录')
      await b('退出登录').waitFor()
    }
    const logout = async () => {
      await click('退出登录')
      await page.waitForURL('**/login')
    }
    const go = (path) => page.goto(base + path)
    const row = (name) => page.locator('tbody tr').filter({ hasText: name })
    const edit = async (name, field, value, ok, root) => {
      await click(name, root)
      await label(field, dialog).fill(value)
      await confirm(ok)
      await seen(value, root)
    }
    if (gateB) {
      const other = await browser.newPage({
        viewport: page.viewportSize(),
        locale: 'zh-CN',
        timezoneId: 'Asia/Shanghai',
      })
      other.setDefaultTimeout(8000)
      other.on('pageerror', (e) => errors.push(e.message))
      other.on('response', (r) => {
        if (r.status() >= 400) errors.push(r.status() + ' ' + r.url())
      })
      const second = other.getByRole('dialog')
      async function loginOther(username, path) {
        await other.goto(base + '/login?redirect=' + encodeURIComponent(path))
        await other.getByLabel('登录账号').fill(username)
        await other.getByLabel('密码', { exact: true }).fill(fresh)
        await click('登录', other)
        await b('退出登录', other).waitFor()
      }
      const week = '/workbench/career/week/2027-01-18'
      const read = (t) => request(t, '/workbench/career?termId=1&weekStart=2027-01-18')
      const plan = async (t, contents, submit) => {
        const x = await read(t)
        return request(
          t,
          week + (submit ? '/submit' : ''),
          {
            termId: 1,
            revision: x.revision,
            termGoalsVersion: x.termGoalsVersion,
            monthGoalsVersion: x.monthGoalsVersion,
            termGoals: ['本期成长'],
            monthGoals: ['一月目标'],
            saveUpper: true,
            weekGoals: ['走访客户'],
            dailyTasks: contents.map((content) => ({
              content,
              taskDate: x.participation.editableDates[0],
            })),
          },
          submit ? 'POST' : 'PUT',
        )
      }
      try {
        const alice = await token('alice')
        const x = await plan(alice, ['原行动甲', '原行动乙'], true)
        await request(
          alice,
          '/workbench/career/daily-tasks/' + x.dailyTasks[0].id + '/toggle',
          { completed: true, revision: x.revision },
          'PATCH',
        )
        await login('alice', '/workbench')
        await loginOther('alice', '/workbench')
        for (const add of [false, true]) {
          console.log(width, add ? 'B02-B 并发新增' : 'B02-A 并发修改')
          await page.bringToFront()
          await click('编辑行动 原行动甲', current)
          const input = dialog.getByLabel(/具体行动内容/).first()
          await input.fill('窗口甲未保存')
          const post = () =>
            page.waitForResponse(
              (r) => r.request().method() === 'PUT' && r.url().endsWith(week + '/tasks'),
            )
          const pending = post()
          await click('保存本周每日行动', dialog)
          const first = await pending
          assert.equal((await first.json()).code, 'TASK_CHANGE_CONFIRMATION_REQUIRED')
          await b('确认清除并保存', dialog).waitFor()
          await other.bringToFront()
          const row = other.locator('#week-2027-01-18')
          await click(add ? '+ 编排周一行动' : '编辑行动 原行动乙', row)
          await second
            .getByLabel(/具体行动内容/)
            .nth(add ? 2 : 1)
            .fill(add ? '新增行动丙' : '窗口乙修改')
          await click(add ? '保存本周每日行动' : '保存本周每日行动', second)
          await second.waitFor({ state: 'hidden' })
          await seen(add ? '新增行动丙' : '窗口乙修改', row)
          const after = await read(alice)
          assert(after.dailyTasks.some((t) => t.content === '窗口乙修改'))
          assert.equal(after.dailyTasks.length, add ? 3 : 2)
          if (add) assert(after.dailyTasks.some((t) => t.content === '新增行动丙'))
          await page.bringToFront()
          const retry = post()
          await click('确认清除并保存', dialog)
          const stale = await retry
          assert.equal(
            stale.request().postDataJSON().revision,
            first.request().postDataJSON().revision,
          )
          assert.equal(stale.status(), 409)
          const res = await stale.json()
          assert.equal(res.code, 'VERSION_CONFLICT')
          assert(!res.data?.confirmationVersion)
          await seen(/VERSION_CONFLICT/, dialog)
          assert.equal(await input.inputValue(), '窗口甲未保存')
          assert(await b('保存本周每日行动', dialog).isDisabled())
          assert.equal(await b('确认清除并保存', dialog).count(), 0)
          await layout()
          await click('取消', dialog)
          await seen(add ? '新增行动丙' : '窗口乙修改', current)
          assert(await label('打卡任务 原行动甲').isChecked())
          assert.deepEqual((await read(alice)).dailyTasks, after.dailyTasks)
        }
        await logout()
        // 第一页退出会注销该账号全部会话，第二页重新进入登录页。
        await other.evaluate(() => localStorage.removeItem('jwt'))
        const observer = await token('alice')
        const victim = await create('second', '小唐')
        now = Date.parse('2027-01-18T11:00:00+08:00')
        await loginOther('admin', '/admin?tab=accounts')
        // 首次读取名单未返回就切回前台，校准仍应打开链接指定的学员。
        let release
        const paused = new Promise((resolve) => {
          release = resolve
        })
        const firstBoard = page.waitForRequest('**/api/v1/workbench/career/panorama*')
        await page.route(
          '**/api/v1/workbench/career/panorama*',
          async (route) => {
            await paused
            await route.continue()
          },
          { times: 1 },
        )
        try {
          await login('owner', '/workbench?userId=' + late)
          await firstBoard
          await page.evaluate(() => window.dispatchEvent(new Event('online')))
          await seen('小周 · 个人目标')
        } finally {
          release()
        }
        const writes = []
        page.on('request', (r) => {
          if (/(upper-goals|unlock)$/.test(r.url())) writes.push(r.url())
        })
        for (const unlock of [false, true]) {
          console.log(width, unlock ? 'B01-B 补交授权' : 'B01-A 上级目标')
          if (unlock) await go('/workbench?userId=' + victim.id)
          await page.bringToFront()
          const name = unlock ? '小唐' : '小周'
          await seen(name + ' · 个人目标')
          await click(unlock ? /🔓 授权补交/ : /总监修改 .*补录学期目标/)
          const reason = dialog.getByLabel(unlock ? /解锁备注原因/ : /修改原因/)
          await reason.fill('原学员核对原因')
          if (unlock) {
            await click('预览授权', dialog)
            await seen(/实际到期/, dialog)
          } else {
            await dialog.getByLabel(/第一级/).fill('仅属于小周')
            assert.equal(await label('月目标').count(), 0)
          }
          const save = b(unlock ? '确认授权补交' : '保存（共 1 条）', dialog)
          assert(await save.isEnabled())
          if (unlock) assert.equal(await dialog.getByText(/小唐/).count(), 1)
          const before = await read(observer)
          await other.bringToFront()
          const member = other.locator('article').filter({ hasText: name })
          disabledTargets.add(String(unlock ? victim.id : late))
          await click('停用账号', member)
          await click('确认保存', second)
          await seen('启用账号', member)
          assert(await member.locator('strong.line-through').count())
          await page.bringToFront()
          await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
          await seen('原学员已不可操作，请重新选择', dialog)
          assert(await save.isDisabled())
          assert.equal(await reason.inputValue(), '原学员核对原因')
          if (!unlock) assert.equal(await dialog.getByLabel(/第一级/).inputValue(), '仅属于小周')
          await layout()
          await dialog.evaluate((e) => e.requestSubmit())
          await click('取消', dialog)
          assert.deepEqual(writes, [])
          assert.deepEqual(await read(observer), before)
        }
        await logout()
        console.log(width, 'B03 宽限跨日免考')
        now = Date.parse('2027-01-22T14:00:00+08:00')
        const fri = await request(await token('admin'), '/admin/users', {
          termId: 1,
          isStudent: true,
          username: 'friday',
          displayName: '周五新人',
          password: pass,
        })
        assert(fri.id)
        const session = await request(await token('friday', pass), '/auth/change-password', {
          oldPassword: pass,
          newPassword: fresh,
        })
        await plan(session.token, ['周五最后行动'], false)
        now = Date.parse('2027-01-22T22:01:00+08:00')
        await login('friday', '/workbench')
        await click('确认本周承诺（正式提交）', current)
        await click('确认正式提交', dialog)
        await seen(/周五最后行动/, dialog)
        await confirm('确认清除并保存')
        await seen('本周已无剩余执行日，已自动免考，不计入个人考核')
        await seen(/免考核/, current)
        assert.equal(await page.getByText(/正式提交成功/).count(), 0)
        const result = await read(session.token)
        assert(result.submission.isExempt && result.submission.submittedAt === null)
        assert.deepEqual(verifiedDisabled, new Set([String(late), String(victim.id)]))
        assert.equal(conflicts.length, 5)
        assert.deepEqual(errors, [])
        console.log('PASS Gate B', width)
      } finally {
        await other.close()
      }
      return
    }
    console.log(width, 'V24-01/10/11 教练角色转换、管理员调序')
    await login('admin', '/admin')
    const ma = page.locator('article').filter({ hasText: '小马' })
    await click('修改角色', ma)
    await dialog.getByLabel(/教练/).check()
    await click('预览影响', dialog)
    await seen(/学员、家庭总监.*教练/, dialog)
    await confirm('确认变更')
    await seen('教练', ma)
    await click(/学员排序/)
    await layout()
    await label('小周序号').fill('1')
    await label('小周序号').blur()
    await confirm('保存顺序')
    await go('/reports')
    await click(/锁定与特殊处理/)
    await click(/普通待交 3 人/)
    assert.match(await page.locator('tbody tr').first().innerText(), /小周/)
    assert.equal(await b(/手动锁定|授权补交/).count(), 0)
    await layout()
    await logout()
    console.log(width, 'V24-03/04/12 提前编排、按周一定位')
    await login('alice')
    await b('小林 2027年1月第3周').waitFor()
    await click('小林 2027年2月第1周')
    await future.waitFor()
    await layout()
    await click(/编辑学期总目标/)
    await dialog.getByLabel(/第一级/).fill('学期跟进')
    await confirm('保存（共 1 条）')
    await click(/提前设未到月目标/)
    await label('月目标').fill('二月跟进')
    await confirm('保存（共 1 条）')
    await seen('二月跟进')
    console.log(width, 'B04 未来草稿状态')
    await seen(/待执行 · 待编排/, future)
    await edit('+ 添加本周目标', /周目标内容/, '未来周计划', '保存（共 1 条）', future)
    await seen(/待执行 · 草稿/, future)
    await edit('+ 编排周一行动', /具体行动内容/, '未来行动', '保存本周每日行动', future)
    await page.reload()
    await seen('未来行动', future)
    await seen(/待执行 · 草稿/, future)
    await click('确认本周承诺（正式提交）', future)
    await confirm('确认正式提交')
    await seen('计划已提前提交，到执行日后可打卡')
    await seen(/待执行 · 已提交/, future)
    await edit('编辑行动 未来行动', /具体行动内容/, '未来微调', '保存本周每日行动', future)
    const premature = label('打卡任务 未来微调')
    await premature.click({ force: true })
    assert(!(await premature.isChecked()))
    await seen(/禁止提前/)
    await go('/workbench')
    await click(/编辑 1月目标/)
    await label('月目标').fill('一月跟进')
    await confirm('保存（共 1 条）')
    await seen('一月跟进')
    await edit('+ 添加本周目标', /周目标内容/, '本周回访', '保存（共 1 条）', current)
    await edit('+ 编排周一行动', /具体行动内容/, '当日回访', '保存本周每日行动', current)
    await click('确认本周承诺（正式提交）', current)
    await confirm('确认正式提交')
    await seen('正式提交成功，可执行当日及以前的有效任务')
    await seen(/已交可微调/, current)
    await label('打卡任务 当日回访').check()
    await seen(/打卡成功/)
    console.log(width, 'A17/V24-05/06 离线与跨点权限刷新')

    const override = {
      termId: 1,
      weekStart: '2027-01-18',
      targetScope: 'USER',
      targetUserId: a,
      action: 'LOCKED',
      levels: ['L3'],
      reason: '仅锁周目标',
    }
    await click('编辑行动 当日回访')
    await dialog.getByLabel(/具体行动内容/).fill('断网保留输入')
    await page.context().setOffline(true)
    await seen(/网络离线/)
    await click('保存本周每日行动', dialog)
    await seen(/网络离线或正在校准/, dialog)
    await request(owner, '/locks/career', override)
    const restored = page.waitForResponse('**/workbench/career/panorama*')
    await page.context().setOffline(false)
    await restored
    await seen(/L3 .*已锁/, current)
    assert.equal(await dialog.getByLabel(/具体行动内容/).inputValue(), '断网保留输入')
    await confirm('取消')
    assert.equal(await b('编辑周目标', current).count(), 0)
    await b('编辑行动 当日回访').waitFor()
    await request(owner, '/locks/career', { ...override, action: 'DEFAULT' })
    now = Date.parse('2027-01-18T09:59:58+08:00')
    const synced = page.waitForResponse('**/workbench/career/panorama*')
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await synced
    await b('编辑周目标', current).waitFor()
    now += 2200
    await seen(/L4 .*已锁/, current)
    assert.equal(await b('编辑行动 当日回访').count(), 0)
    await label('打卡任务 当日回访').uncheck()
    await seen('已撤销完成勾选')
    await label('打卡任务 当日回访').check()
    await seen('打卡成功')
    await logout()
    console.log(width, 'V24-05/A03 规则覆盖、保留周与清除')
    await login('admin', '/admin?tab=modules&moduleCode=career')
    await page.locator('summary').filter({ hasText: '精确覆盖' }).click()
    const exact = label('2027-02精确锁定')
    await exact.fill('2027-02-02T11:00')
    await label('L3 时间').fill('10:30')
    await click(/试算影响并保存/)
    await seen('L3 周目标锁定时间不能晚于 L4 计划截止')
    await label('L3 时间').fill('09:50')
    await click(/试算影响并保存/)
    await seen(/已有提前计划 · 1 人/, dialog)
    await seen(/2027-02-02 11:00/, dialog)
    await layout()
    await confirm(/确认保存并热更新/)
    assert.equal(await exact.inputValue(), '2027-02-02T11:00')
    await exact.fill('')
    await click(/试算影响并保存/)
    await seen(/2027-02-02 11:00 → 2027-02-01 10:00/, dialog)
    await confirm(/确认保存并热更新/)
    assert.equal(await exact.inputValue(), '')
    await logout()
    console.log(width, 'V24-02/07 总监排序、键盘、锁控和授权')
    await login('owner', '/workbench')
    await click(/督导视角/)
    await page.getByRole('link', { name: /个人维护与督导巡检/ }).click()
    const pills = page.locator('button[id^="student-"]')
    await seen('小周', pills.first())
    await click(/排序：自定义序/)
    await seen('小陈', pills.first())
    await click(/排序：预警优先/)
    await click(/学员排序/)
    await dialog.waitFor()
    await page.keyboard.press('ArrowLeft')
    await seen(/小陈 · 个人目标/)
    await click('⇈', dialog.locator('[draggable]').filter({ hasText: '小林' }))
    await confirm('保存顺序')
    await seen('小林', pills.first())
    await seen(/小陈 · 个人目标/)
    await page.keyboard.press('ArrowRight')
    await seen(/小林 · 个人目标/)
    await page.keyboard.press('ArrowLeft')
    await seen(/小陈 · 个人目标/)
    await label('快搜姓名').press('ArrowRight')
    await seen(/小陈 · 个人目标/)
    await go('/reports')
    await click(/锁定与特殊处理/)
    await click(/逾期未交 2 人/)
    assert.equal(await page.locator('tbody tr').count(), 2)
    async function lock(scope, action, level, duration) {
      await click(/手动锁定 .*开放学员修改/)
      await dialog.getByLabel(/操作范围/).selectOption(scope)
      if (scope === 'USER') await dialog.getByLabel(/目标学员/).selectOption(String(late))
      await dialog.getByLabel(/目标层级/).selectOption(level)
      await dialog.getByLabel(/执行动作/).selectOption(action)
      if (duration) await dialog.getByLabel(/开放期限/).selectOption({ label: duration })
      await dialog.getByLabel(/操作原因/).fill('班级复核')
      await click('试算影响', dialog)
      await seen(scope === 'ALL' ? /试算 3 人/ : /试算 1 人/, dialog)
      await layout()
      await confirm('确认执行')
    }
    await lock('ALL', 'LOCKED', 'L3,L4')
    await lock('USER', 'UNLOCKED', 'L4', '24 小时')
    await lock('ALL', 'DEFAULT', 'L3,L4')
    await lock('USER', 'LOCKED', 'L4')
    await label('授权补交学员').selectOption(String(late))
    await dialog.getByLabel(/授权有效时长/).selectOption(width === 375 ? '24' : '12')
    await dialog.getByLabel(/解锁备注原因/).fill('核准补交')
    await click('预览授权', dialog)
    await seen(/同步开放手动锁冲突层级 L4/, dialog)
    assert(await b('确认授权补交').isDisabled())
    await dialog.getByLabel(/同步开放/).check()
    await confirm('确认授权补交')
    await b(/已授权待补交 1 人/).waitFor()
    await go('/workbench?userId=' + late)
    await click('查看授权记录')
    await seen(/核准补交/, dialog)
    await confirm('关闭')
    await logout()
    await login('late', '/workbench')
    await seen(/临时补交至/, current)
    await click(/编辑学期总目标/)
    await dialog.getByLabel(/第一级/).fill('补交学期')
    await confirm('保存（共 1 条）')
    await click(/编辑 1月目标/)
    await label('月目标').fill('补交月度')
    await confirm('保存（共 1 条）')
    await seen('补交月度')
    await edit('+ 添加本周目标', /周目标内容/, '补交本周', '保存（共 1 条）', current)
    await edit('+ 编排周一行动', /具体行动内容/, '补交行动', '保存本周每日行动', current)
    await click('确认本周承诺（正式提交）', current)
    await confirm('确认正式提交')
    await seen(/已定稿/, current)
    await logout()
    await login('owner', '/workbench?userId=' + a)
    console.log(width, 'V24-08 锁后修改、版本确认和代提交')
    await click('总监修改 / 补录', current)
    await click('编辑行动 当日回访')
    await dialog.getByLabel(/操作原因/).fill('纠正文字')
    await dialog.getByLabel(/具体行动内容/).fill('修正回访')
    await click('保存本周每日行动', dialog)
    await seen(/当日回访 · 2027-01-18/, dialog)
    const saved = page.waitForRequest((r) => r.method() === 'PUT' && r.url().includes('/week/'))
    await confirm('确认清除并保存')
    const body = (await saved).postDataJSON()
    assert(
      body.confirmationVersion && body.confirmedTaskIds.length === 1 && body.targetUserId === a,
    )
    await seen('修正回访', current)
    assert.equal(await current.locator('input[type=checkbox]').count(), 0)
    await pills.filter({ hasText: '小陈' }).click()
    await seen(/小陈 · 个人目标/)
    await click(/总监修改 .*补录学期目标/)
    await dialog.getByLabel(/修改原因/).fill('补齐计划')
    await dialog.getByLabel(/第一级/).fill('总监补录学期')
    await confirm('保存（共 1 条）')
    await click(/总监修改 .*补录 1月目标/)
    await dialog.getByLabel(/修改原因/).fill('补齐计划')
    await label('月目标').fill('总监补录月份')
    await confirm('保存（共 1 条）')
    await seen('总监补录月份')
    await click('总监修改 / 补录', current)
    for (const [button, field, value] of [
      ['+ 添加本周目标', /周目标内容/, '补录周'],
      ['+ 编排周一行动', /具体行动内容/, '补录日'],
    ]) {
      await click(button, current)
      await dialog.getByLabel(/操作原因/).fill('补齐缺项')
      await dialog.getByLabel(field).fill(value)
      await confirm(button.includes('目标') ? '保存（共 1 条）' : '保存本周每日行动')
      await seen(value, current)
    }
    await click('确认代为提交', current)
    await dialog.getByLabel(/操作原因/).fill('明确代交')
    await confirm('确认代为提交')
    await seen('补交成功，已按补交记录')
    await logout()
    await login('alice', '/workbench')
    await label('打卡任务 修正回访').check()
    await seen('打卡成功')
    await logout()
    await login('admin', '/admin?tab=modules')
    await click(/预览并执行本周统一延期/)
    await seen(/不受影响已交 3 人/, dialog)
    await confirm(/确认应用周中延期/)
    await logout()
    now = Date.parse('2027-01-23T00:01:00+08:00')
    console.log(width, 'V24-09 封存修订、原件与导出')
    await login('owner', '/workbench?userId=' + a)
    await click('历史修订', current)
    await click('原始封周快照')
    await seen(/修正回访 · ✓/, dialog)
    await click('编辑修订')
    await label('修订行动1').fill('历史纠正')
    await dialog.getByLabel(/修订原因/).fill('复核结果')
    await click('试算成绩影响', dialog)
    await seen(/将清除 1 条打卡/, dialog)
    await seen(/周 100.0% → 0.0%/, dialog)
    await layout()
    await confirm('确认追加版本')
    await seen(/已修订 v1/, current)
    await seen('历史纠正', current)
    await click('历史修订', current)
    await seen(/历史纠正 · 未完成/, dialog)
    await click('原始封周快照')
    await seen(/修正回访 · ✓/, dialog)
    await click('历次修订')
    await seen(/复核结果/, dialog)
    await confirm('关闭')
    await logout()
    console.log(width, 'V24-11/15 教练巡检、导出和 API 零缓存')
    const coachReport = page.waitForResponse('**/api/v1/reports/career/panorama*')
    await login('coach')
    await b('小林 2027年1月第3周').waitFor()
    await seen(/已修订 v1/, row('小林'))
    await seen('0.0%', row('小林'))
    const report = (await (await coachReport).json()).data
    const revised = report.rows.find((r) => r.user.id === a)
    assert.equal(revised.termProgress, 0)
    assert.equal(revised.months[0].progress, 0)
    assert.equal(revised.focusWeek.revisionNo, 1)
    assert.equal(report.charts.weekly[0].avgWeekProgress, 0)
    const download = page.waitForEvent('download')
    await click(/导出当前范围/)
    const csv = readFileSync(await (await download).path(), 'utf8')
    assert.match(
      csv.split('\n').find((x) => x.includes('小林')),
      /0.0%.*2027-01-18 v1/,
    )
    await click('家庭模块')
    await seen(/家庭模块 · 全员/)
    await click('事业模块')
    await click('小林 2027年1月第3周')
    await seen(/教练巡检 · 目标只读，可写跟进评语/, page.locator('main'))
    await seen('历史纠正', current)
    await layout()
    assert.equal(
      await b(/学员排序|总监修改|授权补交|锁定与开放|历史修订|维护总目标|正式提交/).count(),
      0,
    )
    assert.equal(await page.getByRole('link', { name: /系统设定/ }).count(), 0)
    await go('/admin')
    await page.waitForURL('**/reports')
    await seen(/无权访问/)
    const paths = await page.evaluate(async () => {
      await navigator.serviceWorker.ready
      return (
        await Promise.all(
          (await caches.keys()).map(async (k) =>
            (await (await caches.open(k)).keys()).map((x) => new URL(x.url).pathname),
          ),
        )
      ).flat()
    })
    assert(paths.includes('/index.html') && !paths.some((x) => /^\/api(\/|$)/.test(x)))
    assert.equal(conflicts.length, 1)
    assert.deepEqual(errors, [])
    console.log('PASS', width, 'uncaught/unexpected errors: 0 API entries: 0')
  } catch (e) {
    console.error(
      errors,
      (await page.locator('body').innerText()).slice(0, 320),
      (await page.locator('body').innerText()).slice(-550),
    )
    throw e
  } finally {
    await page.close()
    await app.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  }
}
