import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, existsSync, readFileSync } from 'node:fs'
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
  const dir = mkdtempSync(join(tmpdir(), 'lp-v27-'))
  const start = '2027-01-18',
    now = Date.parse(start + 'T08:30:00+08:00')
  const { app, db } = await createApp({
    dir,
    live: false,
    clock: { now: () => now },
    transport: async () => {
      throw Error('unexpected send')
    },
  })
  const pages = [],
    errors = [],
    conflicts = []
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
    const admin = (
      await api(await login('admin', issueAdmin(db, now)), '/auth/change-password', {
        newPassword: pass,
      })
    ).token
    const config = '/admin/modules/career'
    const rule = { requireDailyEachDay: false }
    await api(
      admin,
      config,
      { ...rule, previewVersion: (await api(admin, config + '/preview', rule)).previewVersion },
      'PUT',
    )
    await api(
      admin,
      '/admin/terms',
      { id: 1, startDate: start, endDate: '2027-02-14', isConfirmed: true, isCurrent: true },
      'PUT',
    )
    async function create(username, extra = {}) {
      const password = 'Initial-270!'
      const { id } = await api(admin, '/admin/users', {
        termId: 1,
        isStudent: !extra.isCoach,
        username,
        displayName: username,
        password,
        ...extra,
      })
      const { token } = await api(await login(username, password), '/auth/change-password', {
        oldPassword: password,
        newPassword: pass,
      })
      return { id, token }
    }
    const alice = await create('Alice', { title: '项目主管' }),
      bob = await create('Bob', { directorModules: ['career'] }),
      coach = await create('Coach', { isCoach: true })
    async function enter(username) {
      const p = await browser.newPage({ viewport, timezoneId: 'Asia/Shanghai' })
      pages.push(p)
      p.setDefaultTimeout(12000)
      p.on('pageerror', (e) => errors.push(e.message))
      p.on('console', (m) => {
        if (m.type() === 'error') {
          if (
            m.location().url.endsWith('/term-goals') &&
            /Failed to load resource:.*409/.test(m.text())
          )
            conflicts.push(m.text())
          else errors.push(m.text())
        }
      })
      p.on('response', (r) => {
        if (r.status() >= 400 && !(r.status() === 409 && r.url().endsWith('/term-goals')))
          errors.push(r.url() + ' ' + r.status())
      })
      await p.goto(url + '/login')
      await fill(p, '登录账号', username)
      await fill(p, '密码', pass)
      await click(p, '登录')
      await p.waitForURL('**/' + (['Alice', 'Bob'].includes(username) ? 'today' : 'reports'))
      return p
    }
    step('品牌、里程碑、模板与双确认邀请')
    const mgr = await enter('admin')
    await nav(mgr, '⚙️ 系统设定后台')
    await click(mgr, /团队文化与成长设置/)
    await fill(mgr, '品牌标题', '同行计划')
    await done(mgr, '/admin/brand', () => click(mgr, '保存品牌'))
    await fill(mgr, '团队昵称', '同行班')
    await fill(mgr, '团队宣言', '用行动支持彼此')
    await fill(mgr, '共同愿景', '共同成长')
    await fill(mgr, '伙伴展示别名', '同行伙伴')
    await click(mgr, '新增里程碑')
    await fill(mgr, '里程碑标题', '启程日')
    await fill(mgr, '开始日期', start)
    await done(mgr, '/culture', () => click(mgr, '保存班级文化'))
    await fill(mgr, '目标提示', '可验证的进展')
    await done(mgr, '/prompts', () => click(mgr, '保存提示模板'))
    await mgr.getByLabel('第一位学员').selectOption(String(alice.id))
    await mgr.getByLabel('第二位学员').selectOption(String(bob.id))
    await done(mgr, '/admin/partner-pairs', () => click(mgr, '发出协调邀请'))
    await seen(mgr, '已确认 0/2')
    step('默认落点、首页、愿景与双向配对')
    const a = await enter('Alice'),
      b = await enter('Bob')
    await click(a, /展开文化/)
    await a.locator('summary').filter({ hasText: '本期承诺与个人愿景' }).click()
    for (const title of [
      '同行计划',
      '用行动支持彼此',
      '旅程第 1/28 天',
      '本期承诺与个人愿景',
      '今日有效行动',
      '本周承诺 · 行动进度与真实成果',
      '我的成长 · 支持与回应',
      '本周成长复盘',
    ])
      await seen(a, title)
    if (viewport.width < 768)
      assert.equal(
        await a.getByRole('navigation', { name: '学员导航' }).getByRole('link').count(),
        4,
      )
    await layout(a)
    await click(a, '编辑成长愿景')
    await fill(dialog(a), '我想成为怎样的领袖', '私密愿景')
    await save(a, '保存愿景')
    await seen(a, '私密愿景')
    for (const p of [a, b]) {
      await nav(p, '团队')
      await seen(p, '启程日')
      await layout(p)
      await click(p, '同意配对')
      await seen(p, p === a ? '等待对方确认' : '解除伙伴关系')
    }
    const refresh = async (p) => {
      const wait = p.waitForResponse((r) => r.url().includes('/partner-pairs/shared'))
      await click(p, '刷新团队')
      assert((await wait).ok())
      await p.waitForFunction(() =>
        Array.from(document.querySelectorAll('button')).some(
          (e) => e.innerText === '刷新团队' && !e.disabled,
        ),
      )
    }
    await refresh(a)
    await seen(b, '项目主管')
    assert(!(await b.locator('main').innerText()).includes('私密愿景'))
    await click(a, '发布成长瞬间')
    await fill(dialog(a), '成果说明', '陪同伙伴完成沟通' + 'LP'.repeat(160))
    await save(a, '确认公开')
    await seen(a, '陪同伙伴完成沟通')
    await refresh(b)
    await seen(b, '陪同伙伴完成沟通')
    await layout(b)
    await click(a, '撤下分享')
    await a.getByText('陪同伙伴完成沟通').waitFor({ state: 'hidden' })
    step('达成标准、删除确认和独立真实成果')
    await nav(a, '我的承诺')
    const row = a.locator('#week-' + start)
    await row.waitFor()
    await click(a, '✎ 编辑学期总目标')
    const modal = dialog(a)
    await modal.locator('summary').click()
    await seen(modal, '可验证的进展')
    await modal.locator('input').first().fill('获得客户反馈')
    await click(modal, /达成标准与量化目标/)
    await fill(modal, '预期成果 / 达成标准', '收到书面答复')
    await fill(modal, '量化目标数值', '0')
    await fill(modal, '目标单位', '次')
    await click(modal, '+ 再加一条')
    await modal.locator('[enterkeyhint]').nth(1).fill('待归档目标')
    await save(a, '保存（共 2 条）')
    await seen(a, /收到书面答复\s*0次/)
    await button(a, /记录成果/)
      .nth(1)
      .click()
    await fill(modal, '实际成果说明', '保留历史记录')
    await save(a, '保存成果')
    await seen(a, '查看成果')
    await click(a, '✎ 编辑学期总目标')
    await click(modal, '删除第2条')
    const challenge = a.waitForResponse(
      (r) => r.url().endsWith('/term-goals') && r.status() === 409,
    )
    await click(modal, '保存（共 1 条）')
    assert.equal((await (await challenge).json()).code, 'OUTCOME_CHANGE_CONFIRMATION_REQUIRED')
    await seen(modal, '保留历史记录')
    await save(a, '确认影响并保存')
    assert(db.one('select * from goal_outcomes where goal_deleted_at is not null'))
    await click(a, '已归档成果')
    await click(modal, /待归档目标/)
    await seen(modal, '保留历史记录')
    await save(a, '关闭')
    for (const [root, name, text] of [
      [a, '✎ 编辑 1月目标', '提交方案'],
      [row, '+ 添加本周目标', '联系客户'],
    ]) {
      await click(root, name)
      await modal.locator('input').first().fill(text)
      await save(a, '保存（共 1 条）')
      await seen(a, text)
    }
    await click(row, '+ 编排周一行动')
    await modal.getByLabel('具体行动内容').first().fill('电话确认')
    await save(a, '保存本周每日行动')
    await seen(row, '电话确认')
    await click(row, '确认本周承诺（正式提交）')
    await save(a, '确认正式提交')
    await layout(a)
    await nav(a, '今日行动')
    await done(a, '/toggle', () => a.getByLabel('打卡 电话确认').click())
    await seen(a, '100.0%')
    for (const level of ['L1', 'L2', 'L3', 'L4'])
      await api(bob.token, '/locks/career', {
        termId: 1,
        targetUserId: alice.id,
        targetScope: 'USER',
        levels: [level],
        yearMonth: '2027-01',
        weekStart: start,
        action: 'LOCKED',
        reason: '检核',
      })
    await nav(a, '我的承诺')
    await seen(row, '100.0%')
    assert.equal(await button(a, '✎ 编辑学期总目标').count(), 0)
    await button(a, /记录成果/)
      .first()
      .click()
    await click(modal, '共享此承诺给同行伙伴')
    await button(modal, '停止共享此承诺给同行伙伴').waitFor()
    await modal.getByLabel('成果状态').selectOption('PARTIAL')
    await fill(modal, '实际成果说明', '仍待签字')
    await save(a, '保存成果')
    await seen(a, '部分达成')
    await seen(row, '100.0%')
    await button(a, /查看成果/)
      .first()
      .click()
    await click(modal, '共享此成果给同行伙伴')
    await button(modal, '停止共享此成果给同行伙伴').waitFor()
    await refresh(b)
    await seen(b, '仍待签字')
    await seen(b, '获得客户反馈')
    for (const kind of ['承诺', '成果']) {
      await click(modal, '停止共享此' + kind + '给同行伙伴')
      await button(modal, '共享此' + kind + '给同行伙伴').waitFor()
    }
    await save(a, '取消')
    await refresh(b)
    assert.doesNotMatch(await b.locator('main').innerText(), /仍待签字|获得客户反馈/)
    step('四问复盘、教练反馈、支持闭环')
    await nav(a, '成长复盘')
    await click(a, '撰写复盘')
    for (const [label, value] of [
      ['本周我创造了什么成果？', '完成沟通'],
      ['我的行动与承诺还有什么差距？', '尚未签字'],
      ['我发现了哪些可以改变的行为或方法？', '先核对需求'],
      ['下周我选择采取什么行动、需要哪些支持？', '安排回访'],
    ])
      await fill(modal, label, value)
    await click(modal, '保存心得复盘')
    await seen(a, '本周心得复盘已保存')
    await save(a, '关闭')
    await seen(a, '先核对需求')
    await layout(a)
    async function ask(text) {
      await click(a, '申请支持')
      await modal.getByLabel('受邀支持者').selectOption(String(coach.id))
      await fill(modal, '需要的支持', text)
      await save(a, '发送支持请求')
    }
    await ask('请协助检查')
    const c = await enter('Coach')
    assert.equal(await c.getByRole('link', { name: '今日行动' }).count(), 0)
    await click(c, /🤝 待支持/)
    const card = c.locator('article').filter({ hasText: 'Alice' })
    await click(card, '复盘与反馈')
    const feedback = dialog(c)
    await seen(feedback, '先核对需求')
    for (const [label, value] of [
      ['观察事实', '已联系'],
      ['欣赏/肯定', '及时沟通'],
      ['启发提问', '有什么发现'],
      ['学员可选择的下一步', '约见客户'],
      ['后续沟通日期', '2027-01-22'],
    ])
      await fill(feedback, label, value)
    await click(feedback, '新增跟进评语')
    await seen(feedback, '2027-01-22')
    await save(c, '关闭')
    await click(card, /回应请求/)
    await seen(feedback, '请协助检查')
    await fill(feedback, '回应内容', '周五一起核对')
    await save(c, '提交回应')
    await a.reload()
    await seen(a, '及时沟通')
    await seen(a, '2027-01-22')
    await click(a, '收发列表')
    await click(modal, /发给 Coach · 已回应/)
    await seen(modal, '周五一起核对')
    await seen(modal, '已查看')
    await save(a, '结束请求')
    await ask('准备撤回')
    await click(a, '收发列表')
    await click(modal, /发给 Coach · 待回应/)
    await save(a, '撤回请求')
    step('督导视角、成果下钻与 CSV')
    await click(b, /督导视角/)
    await seen(b, '全员目标任务总报表')
    await layout(b)
    await click(b, /🏆 成果进展/)
    await b.getByLabel('查看范围').selectOption(String(alice.id))
    await seen(b, '仍待签字')
    await layout(b)
    const csv = b.waitForEvent('download')
    await click(b, '导出成果进展 CSV')
    const download = await csv
    assert.match(download.suggestedFilename(), /成果进展/)
    assert.equal(await download.failure(), null)
    const exported = readFileSync(await download.path(), 'utf8')
    assert.match(exported, /仍待签字/)
    assert.doesNotMatch(exported, /私密愿景|请协助检查|先核对需求|周五一起核对|保留历史记录/)
    await click(b, /🤝 待支持/)
    await seen(b, '已完成')
    await layout(b)
    await click(b, /行动执行（原全景报表）/)
    await seen(b, '全员目标任务总报表')
    await click(b, /本人视角/)
    await seen(b, '今日有效行动')
    await nav(a, '团队')
    await click(a, '解除伙伴关系')
    await save(a, '确认解除')
    await button(a, '浏览可邀请同学').waitFor()
    await nav(b, '团队')
    await b.waitForURL('**/team**')
    await b.reload()
    await button(b, '浏览可邀请同学').waitFor()
    assert.equal(await b.getByLabel('伙伴共享内容').count(), 0)
    for (const p of pages)
      assert.equal(
        await p.evaluate(async () => {
          await navigator.serviceWorker.ready
          let count = 0
          for (const name of await caches.keys())
            for (const r of await (await caches.open(name)).keys())
              if (new URL(r.url).pathname.startsWith('/api/')) count++
          return count
        }),
        0,
      )
    assert.deepEqual(errors, [])
    assert(conflicts.length <= 1)
    step('PASS v2.7 · 0 unexpected console/page errors · 0 API caches')
  } catch (e) {
    console.log(errors)
    for (const p of pages) console.log(p.url(), (await p.locator('body').innerText()).slice(-520))
    throw e
  } finally {
    for (const p of pages) await p.close()
    await app.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
  }
}
