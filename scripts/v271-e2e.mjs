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
  for (const [width, height] of [
    [1440, 1000],
    [375, 812],
    [390, 844],
  ])
    await run({ width, height })
} finally {
  await browser.close()
}

async function run(viewport) {
  const dir = mkdtempSync(join(tmpdir(), 'lp-v271-'))
  const start = '2027-01-18'
  let now = Date.parse('2027-01-11T08:30:00+08:00')
  const { app, db } = await createApp({
    dir,
    live: false,
    clock: { now: () => now },
    transport: async () => {
      throw Error('unexpected send')
    },
  })
  const pages = [],
    errors = []
  const pass = 'Browser-27!'
  const button = (root, name) => root.getByRole('button', { name, exact: typeof name === 'string' })
  const click = (root, name) => button(root, name).click()
  const dialog = (p) => p.getByRole('dialog')
  const fill = (root, name, v) => root.getByLabel(name, { exact: true }).fill(v)
  const seen = (root, text) => root.getByText(text).first().waitFor()
  const nav = async (p, name) => {
    await p.getByRole('link', { name, exact: true }).click()
  }
  const layout = async (p) => {
    assert(
      await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      p.url() + ' 横向溢出',
    )
  }
  const save = async (p, name) => {
    await click(dialog(p), name)
    await dialog(p).waitFor({ state: 'hidden' })
  }
  const done = async (p, path, fn) => {
    const wait = p.waitForResponse(
      (r) => new URL(r.url()).pathname.endsWith(path) && r.request().method() !== 'GET',
    )
    await fn()
    const r = await wait
    assert(r.ok(), path + ' ' + r.status())
    return (await r.json()).data
  }
  const step = (x) => console.log(viewport.width, x)
  try {
    const url = await app.listen({ host: '127.0.0.1', port: 0 })
    async function api(token, path, payload, method = 'POST') {
      const r = await app.inject({
        url: '/api/v1' + path,
        headers: { authorization: 'Bearer ' + token },
        payload,
        method,
      })
      assert.equal(r.statusCode, 200, path + ' ' + r.body.slice(0, 130))
      return r.json().data
    }
    const login = async (username, password) =>
      (await api('', '/auth/login', { username, password })).token
    let admin = (
      await api(await login('admin', issueAdmin(db, now)), '/auth/change-password', {
        newPassword: pass,
      })
    ).token
    // Scenario
    const initial = 'Start-12345!',
      terms = '/admin/terms',
      accounts = '/admin/accounts'
    async function enter(username, landing = 'reports') {
      const p = await browser.newPage({ viewport, timezoneId: 'Asia/Shanghai' })
      pages.push(p)
      p.setDefaultTimeout(6500)
      p.on('pageerror', (e) => errors.push(e.message))
      p.on('console', (m) => {
        if (m.type() === 'error') errors.push(m.text())
      })
      p.on('response', (r) => {
        if (r.status() >= 400) errors.push(r.url() + ' ' + r.status())
      })
      if (['Friday', 'Blank'].includes(username)) await p.clock.install({ time: new Date(now) })
      await p.goto(url + '/login')
      await fill(p, '登录账号', username)
      await fill(p, '密码', pass)
      await click(p, '登录')
      await p.waitForURL('**/' + landing)
      return p
    }
    const get = (token, path) => api(token, path, undefined, 'GET')
    const activate = async (username) =>
      (
        await api(await login(username, initial), '/auth/change-password', {
          oldPassword: initial,
          newPassword: pass,
        })
      ).token
    async function student(username, id) {
      const a = await api(admin, accounts, { username, displayName: username, password: initial })
      await api(admin, terms + '/' + id + '/members', { userId: a.id, isStudent: true })
      return { id: a.id, token: await activate(username) }
    }
    async function seed(token, termId, week) {
      const root = '/workbench/career'
      const x = await get(token, root + '?weekStart=' + week + '&termId=' + termId)
      return api(token, root + '/week/' + week + '/submit', {
        termId,
        revision: x.revision,
        termGoalsVersion: x.termGoalsVersion,
        monthGoalsVersion: x.monthGoalsVersion,
        termGoals: ['本期成长'],
        monthGoals: ['本月目标'],
        weekGoals: [
          { clientId: 'g', content: '坚持学习' },
          { content: '完成认证' },
          { content: '复盘课程' },
        ],
        dailyTasks: (termId === 1 ? x.participation.editableDates : [week]).map((taskDate) => ({
          taskDate,
          content: '阅读十页',
          weekGoalClientId: 'g',
        })),
      })
    }
    await api(
      admin,
      terms,
      {
        id: 1,
        name: 'TP117',
        startDate: '2027-01-11',
        endDate: '2027-02-28',
        isConfirmed: true,
        isCurrent: true,
      },
      'PUT',
    )
    const alice = await student('Alice', 1),
      former = await student('Former', 1),
      disabled = await student('Disabled', 1),
      moved = await student('Moved', 1),
      director = await student('Director', 1)
    const mentor = await api(admin, accounts, {
      username: 'Mentor',
      displayName: 'Mentor',
      password: initial,
    })
    await api(admin, terms + '/1/members', { userId: mentor.id, isCoach: true, isStudent: false })
    const coach = await activate('Mentor')
    const firstWeek = '/workbench/career/week/2027-01-11'
    for (const x of [alice, former, disabled, moved, director]) {
      await seed(x.token, 1, '2027-01-11')
      await api(
        x.token,
        firstWeek + '/reflection',
        { termId: 1, summary: '原复盘记录' + x.id },
        'PUT',
      )
      await api(coach, firstWeek + '/followups', {
        termId: 1,
        userId: x.id,
        content: '原跟进记录' + x.id,
      })
    }
    await api(alice.token, '/terms/1/moments', { kind: 'MOMENT', outcomeSummary: 'TP117旧分享' })
    now = Date.parse(start + 'T08:30:00+08:00')
    admin = await login('admin', pass)
    await get(await login('Alice', pass), '/today?termId=1')
    const leave = { userId: former.id, memberStatus: 'EXITED', allowExitedHistory: true },
      members = terms + '/1/members'
    await api(
      admin,
      members,
      { ...leave, previewVersion: (await api(admin, members + '/preview', leave)).previewVersion },
      'PUT',
    )
    await api(admin, accounts + '/' + disabled.id, { status: 'DISABLED' }, 'PATCH')
    for (const move of [
      { userId: moved.id, isStudent: false, isCoach: true, directorModules: [] },
      { userId: director.id, isStudent: false, isCoach: false, directorModules: ['career'] },
    ]) {
      await api(
        admin,
        members,
        { ...move, previewVersion: (await api(admin, members + '/preview', move)).previewVersion },
        'PUT',
      )
    }
    step('B04 退班本人只读')
    const ex = await enter('Former', 'workbench')
    await seen(ex, '本人历史档案 · 只读')
    assert.equal(await ex.getByText(/支持原位打卡与维护/).count(), 0)
    await layout(ex)
    step('B01-A/B 退班、停用、转岗历史复盘')
    const inspector = await enter('Mentor')
    async function checkReview(root, id, page = inspector, label = /已复盘/) {
      const read = page.waitForResponse((r) => {
        const u = new URL(r.url())
        return (
          u.pathname.endsWith('/workbench/career/reviews') &&
          u.searchParams.get('userId') === String(id)
        )
      })
      await click(root, label)
      assert.equal((await read).status(), 200)
      const d = dialog(page)
      await seen(d, '原复盘记录' + id)
      await seen(d, '原跟进记录' + id)
      await seen(d, '历史复盘与评语仅供查看')
      assert.equal(await d.locator('textarea,input,select').count(), 0)
      assert.equal(await button(d, /保存|新增|编辑|结束跟进/).count(), 0)
      assert.equal(await d.getByRole('alert').count(), 0)
      await layout(page)
      await save(page, '关闭')
    }
    for (const [x, name] of [
      [former, 'Former'],
      [disabled, 'Disabled'],
      [moved, 'Moved'],
    ]) {
      await inspector.goto(
        url + '/workbench?termId=1&moduleCode=career&weekStart=2027-01-11&userId=' + x.id,
      )
      await checkReview(inspector.locator('#week-2027-01-11'), x.id)
      await inspector.goto(url + '/reports?termId=1')
      await click(inspector, /单周每日打卡督导明细/)
      await inspector.getByLabel('选择单周督导周次').selectOption('2027-01-11')
      await checkReview(inspector.locator('tbody tr').filter({ hasText: name }), x.id)
    }
    for (const [x, name] of [
      [moved, 'Moved'],
      [director, 'Director'],
    ]) {
      step('B01-C 转岗本人历史工作台 · ' + name)
      const p = await enter(name)
      await click(p, /单周每日打卡督导明细/)
      await p.getByLabel('选择单周督导周次').selectOption('2027-01-11')
      const row = p.locator('tbody tr').filter({ hasText: name })
      await checkReview(row, x.id, p)
      await click(row, /查看维护\/复盘/)
      await seen(p, '本人历史档案 · 只读')
      assert.equal(await p.getByText(/支持原位打卡与维护/).count(), 0)
      await checkReview(p.locator('#week-2027-01-11'), x.id, p)
      step('B01-D 转岗本人成长历程与每周复盘 · ' + name)
      await p.getByRole('link', { name: /查看我的成长历程/ }).click()
      await p.getByLabel('历程类型').waitFor()
      await click(p, '每周复盘')
      const panel = p.locator('section.panel').filter({ hasText: '2027-01-11' })
      await seen(panel, '原复盘记录' + x.id)
      await seen(panel, '原跟进记录' + x.id)
      assert.equal(await button(p, /编辑复盘|撰写复盘|申请支持|收发列表/).count(), 0)
      await checkReview(panel, x.id, p, '查看复盘')
    }
    step('全局账号库')
    const a = await enter('admin')
    await a.goto(url + '/admin')
    await click(a, '人员账号库')
    await click(a, '新建账号')
    await fill(dialog(a), '登录名', 'Bob')
    await fill(dialog(a), '姓名', 'Bob')
    await fill(dialog(a), '初始密码', initial)
    await save(a, '确认保存')
    const bob = await activate('Bob')
    assert.equal((await get(bob, '/auth/bootstrap')).availableTerms.length, 0)
    const empty = await enter('Bob')
    await seen(empty, '暂无可用班级')
    await button(empty, '退出登录').waitFor()
    step('复制班级模板')
    await click(a, /班级管理/)
    await click(a, '+ 新建班级')
    await dialog(a).getByLabel('配置模板').selectOption('1')
    await fill(dialog(a), '学期名称', 'TP118')
    await fill(dialog(a), '候选开始日期', start)
    await fill(dialog(a), '候选结束日期', '2027-02-28')
    await save(a, '保存候选学期排期')
    await a.waitForFunction(() => document.querySelector('[aria-label="目标班级"]')?.value === '2')
    await click(a, /确认排期/)
    await save(a, '确认排期')
    step('分配角色')
    await click(a, /成员与角色/)
    for (const name of ['Alice', 'Bob']) {
      await click(a, '从账号库选入本班')
      await dialog(a)
        .getByLabel(name + ' · ' + name)
        .check()
      if (name === 'Alice') await dialog(a).getByLabel('教练', { exact: true }).check()
      await click(dialog(a), '预览影响')
      await save(a, '确认变更')
    }
    step('文化与规则')
    await click(a, /团队文化与成长设置/)
    await fill(a, '团队宣言', '一起坚持')
    await click(a, '新增里程碑')
    await fill(a, '里程碑标题', '启程日')
    await fill(a, '开始日期', start)
    await done(a, '/2/culture', () => click(a, '保存班级文化'))
    await a.getByLabel('主题色').selectOption('TEAL')
    await a.getByLabel('成长瞬间与贡献').uncheck()
    await done(a, '/2/features', () => click(a, '保存班级开关'))
    await click(a, /模块时间规则/)
    await a.locator('#strategy').selectOption('false')
    await a.getByLabel(/同步应用至/).check()
    await click(a, /试算影响并保存/)
    await save(a, '确认保存并热更新定时调度')
    step('开班')
    await click(a, /班级管理/)
    await click(a, '设为当前班级')
    await seen(dialog(a), '开班准备度')
    await seen(dialog(a), 'Bob')
    await save(a, '确认切换当前学期')
    const old = await get(admin, '/auth/bootstrap?termId=1'),
      current = await get(admin, '/auth/bootstrap?termId=2')
    assert.equal(old.features.themeKey, 'INDIGO')
    assert.equal(old.features.momentsEnabled, true)
    assert.equal(current.features.themeKey, 'TEAL')
    assert.equal(current.features.momentsEnabled, false)
    assert.equal(current.culture.teamManifesto, '一起坚持')
    assert.notEqual(old.culture.teamManifesto, '一起坚持')
    for (const id of [1, 2])
      assert.equal(
        (await get(admin, terms + '/' + id + '/modules/career')).requireDailyEachDay,
        id === 1,
      )
    await seed(bob, 2, start)

    step('首屏与打卡')
    const b = await enter('Bob', 'today')
    const task = b.getByLabel('打卡 阅读十页')
    await task.waitFor()
    assert.equal(await b.evaluate(() => scrollY), 0)
    const box = await task.boundingBox()
    step('首项底边 ' + (box.y + box.height))
    assert(box.y >= 0 && box.y + box.height <= viewport.height)
    await layout(b)
    await task.click()
    await button(b, /已完成 1 项/).waitFor()
    assert(!(await task.isVisible()))
    await click(b, /已完成 1 项/)
    assert(await task.isChecked())
    step('免拆与补排')
    await b.goto(url + '/workbench')
    await click(b.locator('#week-' + start), '✎ 编辑本周目标')
    await dialog(b)
      .getByLabel(/成果型承诺/)
      .nth(1)
      .check()
    await save(b, '保存（共 3 条）')
    await b.goto(url + '/today')
    await seen(b, '暂无关联行动')
    await nav(b, '尚未安排有效行动 · 去补排')
    const day = dialog(b).locator('[data-day="' + start + '"]')
    await day.getByLabel('具体行动内容').nth(1).fill('复盘笔记')
    assert.match(await day.locator('option:checked').last().innerText(), /复盘课程/)
    await save(b, '保存本周每日行动')
    await b.goto(url + '/today')
    await seen(b, '有效行动 0/1')
    await b.getByLabel('打卡 复盘笔记').click()
    await button(b, /已完成 2 项/).waitFor()
    await seen(b, '100.0%')
    await api(bob, '/support-requests', {
      termId: 2,
      moduleCode: 'career',
      supporterId: alice.id,
      needText: '一起讨论',
    })
    step('历程')
    await b.goto(url + '/reviews')
    await click(b, '我的成长历程')
    await b.getByLabel('历程类型').selectOption('COMMITMENT')
    await seen(b, '坚持学习')
    await layout(b)
    await click(b, '阶段检核与结业总结')
    await seen(b, '行动执行事实')
    await b.getByLabel('总结阶段').selectOption({ label: '启程日' })
    await seen(b, '最新有效成果进展')
    await layout(b)
    step('B05 打印总结')
    await b.emulateMedia({ media: 'print' })
    for (const selector of [
      'header',
      '.culture-bar',
      'nav.learner-nav',
      '[class~="print:hidden"]',
    ]) {
      const heights = await b
        .locator(selector)
        .evaluateAll((nodes) => nodes.map((e) => e.getBoundingClientRect().height))
      assert(heights.length && heights.every((h) => h === 0), selector + ' 打印未隐藏 ' + heights)
    }
    await seen(b, '最新有效成果进展')
    await seen(b, '行动执行事实')
    await b.emulateMedia({ media: 'screen' })
    step('B02-A/B/C 关闭分享、页面刷新与本人跨设备撤下')
    const flagsPath = terms + '/2/features'
    async function switches(on) {
      await api(
        admin,
        flagsPath,
        {
          revision: (await get(admin, flagsPath)).revision,
          partnersEnabled: on,
          supportEnabled: on,
          momentsEnabled: on,
        },
        'PUT',
      )
    }
    await switches(true)
    const peer = await student('Peer', 2)
    const feed = '/terms/2/moments'
    const mine = await api(bob, feed, { kind: 'MOMENT', outcomeSummary: '本人分享内容' })
    await api(peer.token, feed, { kind: 'CONTRIBUTION', outcomeSummary: '同学分享内容' })
    await switches(false)
    await b.goto(url + '/team')
    async function checkOff() {
      await seen(b, '本班已关闭公开分享')
      await button(b, /撤下我的分享.*本人分享内容/).waitFor()
      assert.equal(await b.getByText('同学分享内容').count(), 0)
      assert.equal(await button(b, /浏览可邀请同学|申请支持|发布成长瞬间/).count(), 0)
      await button(b, '支持请求收发').waitFor()
      await layout(b)
    }
    await checkOff()
    await switches(true)
    await b.reload()
    await seen(b, '同学分享内容')
    for (const label of ['浏览可邀请同学', '申请支持', '发布成长瞬间'])
      await button(b, label).waitFor()
    await switches(false)
    await click(b, '刷新团队')
    await checkOff()
    await b.reload()
    await checkOff()
    const privateTeam = await get(bob, '/terms/2/team')
    assert.deepEqual(privateTeam.moments, [])
    assert.deepEqual(
      privateTeam.myMoments.map((x) => x.id),
      [mine.id],
    )
    await done(b, feed + '/' + mine.id, () => click(b, /撤下我的分享/))
    await button(b, /撤下我的分享/).waitFor({ state: 'hidden' })
    assert.deepEqual((await get(bob, '/terms/2/team')).myMoments, [])
    step('督导回应')
    const c = await enter('Alice')
    await click(c, '🤝 待支持')
    await c.getByLabel('支持筛选').selectOption('pending')
    await seen(c, '行动 · 已完成')
    await seen(c, '100%')
    await layout(c)
    await seen(c, '支持请求 · 待回应')
    await click(c, /回应请求/)
    await click(dialog(c), '提交回应')
    await dialog(c).waitFor({ state: 'hidden' })
    await c.getByLabel('支持筛选').selectOption('')
    await seen(c, '支持请求 · 已回应')
    await c.goto(url + '/reports')
    step('切班与退班历史')
    await c.getByLabel('选择班级').selectOption('1')
    await seen(c, '历史班级 · 只读')
    await c.locator('header').getByText('学员', { exact: true }).waitFor()
    assert.equal(await c.locator('header').getByText('教练', { exact: true }).count(), 0)
    await c.getByLabel(/统计名单范围/).selectOption('history')
    await seen(c, 'Former')
    await seen(c, /退班/)
    await c.getByLabel(/统计名单范围/).selectOption('active')
    await c.getByText('Former').first().waitFor({ state: 'hidden' })
    await nav(c, '我的承诺')
    await seen(c, '本期成长')
    await nav(c, '成长复盘')
    await click(c, '我的成长历程')
    await seen(c, '坚持学习')
    step('B06 已切走班级分享只读')
    await nav(c, '团队')
    await seen(c, 'TP117旧分享')
    assert.equal(await button(c, /撤下|编辑分享|发布成长瞬间/).count(), 0)
    await layout(c)
    await nav(c, '成长复盘')
    await c.getByLabel('选择班级').selectOption('2')
    await button(c, '🤝 待支持').waitFor()
    assert.equal(await c.getByRole('link', { name: '今日行动' }).count(), 0)
    step('周五宽限')
    now = Date.parse('2027-01-22T14:00:00+08:00')
    admin = await login('admin', pass)
    const friday = await student('Friday', 2)
    const root = '/workbench/career'
    const w = await get(friday.token, root + '?weekStart=' + start + '&termId=2')
    await api(
      friday.token,
      root + '/week/' + start,
      {
        termId: 2,
        revision: w.revision,
        weekGoals: [{ content: '周五承诺' }],
        dailyTasks: [{ content: '行动', taskDate: '2027-01-22' }],
      },
      'PUT',
    )
    step('B03-A/B 空白与草稿跨日截止')
    await student('Blank', 2)
    now = Date.parse('2027-01-22T21:59:00+08:00')
    const f = await enter('Friday', 'today')
    const blank = await enter('Blank', 'today')
    for (const page of [f, blank]) await seen(page, '本周计划尚未正式提交')
    now = Date.parse('2027-01-22T22:00:04+08:00')
    await Promise.all(
      [f, blank].map(async (page) => {
        const refresh = page.waitForResponse((r) => new URL(r.url()).pathname.endsWith('/today'))
        await page.clock.fastForward(64000)
        assert((await refresh).ok())
        await seen(page, '本周已无剩余执行日，确认后免考')
        await seen(page, '去工作台确认免考')
        assert.equal(await page.getByText(/缺少.*L4/).count(), 0)
        await layout(page)
      }),
    )
    const draft = await get(friday.token, root + '?weekStart=' + start + '&termId=2')
    assert.equal(draft.weekGoals[0].content, '周五承诺')
    assert.equal(draft.dailyTasks[0].content, '行动')
    now = Date.parse('2027-01-22T22:01:00+08:00')
    await f.reload()
    await seen(f, '确认后免考')
    assert.equal(await f.getByText(/缺少.*L4/).count(), 0)
    assert(await f.getByRole('link', { name: '去工作台确认免考' }).isVisible())
    for (const p of pages)
      assert.equal(
        await p.evaluate(async () => {
          await navigator.serviceWorker.ready
          for (const k of await caches.keys())
            for (const r of await (await caches.open(k)).keys())
              if (new URL(r.url).pathname.startsWith('/api/')) return 1
          return 0
        }),
        0,
      )
    assert.deepEqual(errors, [])
    step('PASS · 0 console/page errors · 0 API caches')
  } catch (e) {
    console.log(errors)
    for (const p of pages) console.log(p.url(), (await p.locator('body').innerText()).slice(-550))
    throw e
  } finally {
    for (const p of pages) await p.close()
    await app.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
  }
}
