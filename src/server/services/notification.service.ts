import { randomUUID } from 'node:crypto'
import { found, check, iso, hash, visible, setting, audit, type Ctx, type Row } from '../core.js'
import type { Week, ClockProvider } from '../../shared/types.js'
import { splitLines, webhook, type Transport, type Line } from './wecom.service.js'
import { at, date, day } from './calendar.service.js'
import { evaluate, missingLevels } from './layers.service.js'
import { weeks, effective, roster, readSub } from './participation.service.js'
import { eventDetail } from './logs.service.js'
import { lower } from './goals.service.js'
export const switches: Record<string, string> = {
  PLAN_REMIND: 'enableRemindNotify',
  PLAN_DEADLINE: 'enableDeadlineNotify',
  DAILY_REPORT: 'enableDailyNotify',
  WEEKLY_LOCK: 'enableWeeklyNotify',
}
const channels = ['STUDENT_GROUP', 'DIRECTOR_GROUP']
const hook = (cfg: Row, ch: string) =>
  ch === channels[0] ? cfg.studentWebhookUrl : cfg.directorWebhookUrl
function eligible(c: Ctx, w: Week, u: number, type: string) {
  const p = roster(c, w).find((x) => x.userId === u)
  if (!p) return false
  const s = effective(readSub(c, w, u, p), c.now)
  if (s.submittedAt || s.isExempt) return false
  if (type === 'PLAN_DEADLINE') return s.status === 'LATE_LOCKED'
  const locks = evaluate(c, w, u, s)
  return c.now < s.deadlineAt && !missingLevels(c, w, u, s).some((l) => locks[l].locked)
}
export function eventLines(c: Ctx, w: Week, type: string, time: number) {
  const lines: Line[] = []
  for (const p of roster(c, w, time)) {
    const u = c.db.one('select * from users where id=? and ' + visible(c, w.termId), p.userId)
    if (!u) continue
    const s = readSub(c, w, u.id, p)
    if (s.isExempt) continue
    let label = '',
      mention = false
    if (type === 'PLAN_REMIND' || type === 'PLAN_DEADLINE') {
      if (
        !eligible(c, w, u.id, type) ||
        s.submittedAt ||
        (type === 'PLAN_REMIND' ? s.deadlineAt <= time : s.deadlineAt > time)
      )
        continue
      label =
        type === 'PLAN_DEADLINE' ? '逾期未交' : s.unlockKind === 'ONBOARDING' ? '宽限待填' : '待提交'
      mention = true
    } else {
      const daily = type === 'DAILY_REPORT'
      if (daily && !s.requiredDates.includes(date(time))) continue
      const tasks = s.submittedAt
        ? lower(c, s).dailyTasks.filter(
            (t) => s.requiredDates.includes(t.taskDate) && (!daily || t.taskDate === date(time)),
          )
        : []
      const done = tasks.filter(
        (x) => x.isCompleted && x.completedAt != null && x.completedAt <= time,
      ).length
      label = s.submittedAt ? (s.isLate ? '补交 ' : '') + done + '/' + tasks.length + ' 项' : '未交'
      mention = !s.submittedAt || done < tasks.length
    }
    lines.push({
      text: u.displayName.replace(/[\r\n<>\[\]()]/g, ' ') + ' ' + label,
      userId: u.id,
      mention,
    })
  }
  return lines
}
// One report per business day and channel. Parts of the same batch must still run.
function otherDaily(
  c: Ctx,
  termId: number,
  moduleCode: string,
  weekStart: string,
  channel: string,
  time: number,
  batch: string,
) {
  const start = at(date(time))
  return c.db.one(
    `select 1 from notification_logs where term_id=? and module_code=? and channel=?
 and notify_type='DAILY_REPORT' and status in ('SUCCESS','SENDING','UNKNOWN','REVIEW')
 and json_extract(payload_json,'$.weekStart')=? and json_extract(payload_json,'$.batch')<>?
 and json_extract(payload_json,'$.time')>=? and json_extract(payload_json,'$.time')<? limit 1`,
    termId,
    moduleCode,
    channel,
    weekStart,
    batch,
    start,
    start + day,
  )
}
export function enqueue(c: Ctx, w: Week, type: string, time: number, missed = false, test?: Row) {
  if (!test && !c.db.one('select 1 from terms where id=? and is_current=1', w.termId)) return []
  const { db, now } = c,
    cfg = found(
      db.one(
        'select * from term_module_configs where term_id=? and module_code=?',
        w.termId,
        w.moduleCode,
      ),
    )
  if (!test && (!cfg.isEnabled || !cfg[switches[type]])) return []
  const missing = missed && type === 'DAILY_REPORT',
    skip = missed && type.startsWith('PLAN')
  const lines = test ? [{ text: '机器人连接测试' }] : missing || skip ? [] : eventLines(c, w, type, time)
  if (!test && !missed && !lines.length) return []
  const detail = eventDetail(
    type,
    w.weekLabel,
    time,
    lines.length,
    lines.filter((x) => x.mention).length,
    missing,
    skip,
  )
  const base = setting(db, 'app_base_url')
  const link =
    base && !test
      ? '\n[查看报表](' +
        base +
        '/reports?moduleCode=' +
        w.moduleCode +
        '&termId=' +
        w.termId +
        '&focusWeek=' +
        w.weekStart +
        ')'
      : ''
  const ids: number[] = [],
    batch = randomUUID()
  for (const channel of channels) {
    if (test && channel !== test.channel) continue
    const url = test?.url || hook(cfg, channel)
    if (!url || (!test && channel === channels[1] && url === cfg.studentWebhookUrl)) continue
    if (
      type === 'DAILY_REPORT' &&
      otherDaily(c, w.termId, w.moduleCode, w.weekStart, channel, time, batch)
    )
      continue
    const robotRef = hash(webhook(url))
    const title =
      cfg.moduleName +
      (test ? '' : ' ' + w.weekLabel) +
      ' ' +
      (channel === channels[1] ? '督导 ' : '') +
      (
        {
          PLAN_REMIND: '本周承诺提醒',
          PLAN_DEADLINE: '本周承诺截止检核',
          DAILY_REPORT: '今日行动检核',
          WEEKLY_LOCK: '本周承诺与行动封存总结',
          TEST: '测试',
        } as Row
      )[type] +
      ' ' +
      date(time)
    const guide = test
      ? ''
      : channel === channels[1]
        ? '\n请对应支持者在平台查看待支持事项。'
        : '\n请回到今日行动确认下一步。'
    const pieces = splitLines(lines, Math.min(3800, 4096 - Buffer.byteLength(title + guide + link) - 40))
    if (!pieces.length) pieces.push([])
    const directors = db
      .all(
        "select u.id from users u join active_class_directors d on d.user_id=u.id where u.status='ACTIVE' and d.term_id=? and d.module_code=?",
        w.termId,
        w.moduleCode,
      )
      .map((x) => x.id)
    const expiresAt = test
      ? now + 600000
      : type === 'PLAN_REMIND'
        ? w.deadlineAt
        : type === 'PLAN_DEADLINE'
          ? w.weekLockAt
          : time + 7 * day
    function add(messageKind: string, partNo: number, rows: Line[], targets: number[] = []) {
      const dedupeKey = [
        test ? batch : w.termId,
        w.moduleCode,
        type,
        w.weekStart,
        time,
        channel,
        messageKind,
        partNo,
        ...(type === 'DAILY_REPORT' ? [w.revision] : []),
      ].join('|')
      if (db.one('select 1 from notification_logs where dedupe_key=?', dedupeKey)) return
      const payloadJson = JSON.stringify({
        batch,
        title,
        link: guide + link,
        rows,
        targets,
        total: pieces.length,
        time,
        weekStart: w.weekStart,
        ruleRevision: w.revision,
        deadlineAt: w.deadlineAt,
        missing,
        webhookVersion: cfg.webhookVersion,
        custom: !!test?.url,
      })
      ids.push(
        db.insert('notification_logs', {
          termId: w.termId,
          moduleCode: w.moduleCode,
          robotRef,
          messageKind,
          partNo,
          expiresAt,
          notifyType: type,
          eventDetail: detail,
          channel,
          dedupeKey,
          payloadJson,
          status: skip ? 'SKIPPED' : missed ? 'REVIEW' : 'PENDING',
          errorMsg: skip
            ? '已错过发送时间'
            : missing
              ? '缺少原时点数据，不可补发'
              : missed
                ? '停机补偿待核对'
                : '等待投递',
          createdAt: now,
          updatedAt: now,
        }),
      )
    }
    pieces.forEach((part, i) => add('MARKDOWN', i + 1, part))
    if (!test && lines.length) {
      const targets =
        channel === channels[1] ? directors : lines.filter((x) => x.mention).map((x) => x.userId!)
      if (targets.length) add('MENTION', 1, [], targets)
    }
  }
  return ids
}
// Plan notices are meaningful only while their original rule and deadline still apply.
function validEvent(c: Ctx, r: Row, now = c.now) {
  if (r.invalidatedAt != null) return false
  const p = JSON.parse(r.payloadJson)
  const cfg = c.db.one(
    'select * from term_module_configs where term_id=? and module_code=?',
    r.termId,
    r.moduleCode,
  )
  if (!cfg || (p.validatedVersion ?? p.webhookVersion) !== cfg.webhookVersion) return false
  if (!p.custom && hash(hook(cfg, r.channel)) !== r.robotRef) return false
  if (r.notifyType === 'TEST') return true
  if (
    p.custom ||
    !cfg.isEnabled ||
    !cfg[switches[r.notifyType]] ||
    (r.channel === channels[1] && cfg.studentWebhookUrl === cfg.directorWebhookUrl)
  )
    return false
  const w = c.db.one(
    'select w.*,t.is_current,t.activated_at from week_rules w join terms t on t.id=w.term_id where w.term_id=? and w.module_code=? and w.week_start_date=?',
    r.termId,
    r.moduleCode,
    p.weekStart,
  )
  if (!w?.activatedAt || !w.isCurrent) return false
  if (r.notifyType === 'DAILY_REPORT') {
    const rule = JSON.parse(w.ruleJson),
      d = date(p.time)
    return (
      rule.dates.includes(d) &&
      at(d, rule.dailyCutoffTime) === p.time &&
      now >= p.time &&
      !otherDaily(c, r.termId, r.moduleCode, p.weekStart, r.channel, p.time, p.batch)
    )
  }
  if (!r.notifyType.startsWith('PLAN')) return true
  return (
    w.isCurrent &&
    !w.sealedAt &&
    w.revision === p.ruleRevision &&
    w.deadlineAt === p.deadlineAt &&
    p.time === (r.notifyType === 'PLAN_DEADLINE' ? w.deadlineAt : w.remindAt)
  )
}
export class Queue {
  custom = new Map<number, string>()
  busy = false
  constructor(
    public c: Ctx,
    public clock: ClockProvider,
    public transport: Transport,
  ) {}
  recover() {
    this.c.db.update(
      'notification_logs',
      { status: 'UNKNOWN', errorMsg: '服务重启，投递结果待核对', updatedAt: this.clock.now() },
      "status='SENDING'",
    )
  }
  test(termId: number, moduleCode: string, b: Row) {
    check(channels.includes(b.channel))
    const cfg = found(
      this.c.db.one(
        'select * from term_module_configs where term_id=? and module_code=?',
        termId,
        moduleCode,
      ),
    )
    const url = b.webhookUrl || b.url
    webhook(url || hook(cfg, b.channel))
    const ids = enqueue(
      { ...this.c, now: this.clock.now() },
      { termId, moduleCode, weekStart: '' } as Week,
      'TEST',
      this.clock.now(),
      false,
      { channel: b.channel, url },
    )
    if (url) for (const id of ids) this.custom.set(id, url)
    return ids[0]
  }
  claim(r: Row, now: number) {
    const db = this.c.db,
      p = JSON.parse(r.payloadJson),
      cfg = db.one(
        'select * from term_module_configs where term_id=? and module_code=?',
        r.termId,
        r.moduleCode,
      )
    const update = (x: Row) =>
      db.update('notification_logs', { ...x, updatedAt: now }, 'id=?', r.id)
    const skip = (errorMsg: string) => {
      update({ status: 'SKIPPED', errorMsg })
      this.custom.delete(r.id)
    }
    if (!cfg) return skip('无有效班级')
    const url = p.custom ? this.custom.get(r.id) : hook(cfg, r.channel)
    if (!validEvent(this.c, r, now)) {
      update({ invalidatedAt: r.invalidatedAt ?? now })
      return skip('原业务事件已失效')
    }
    if (!url || hash(url) !== r.robotRef || now >= r.expiresAt) return skip('地址已变化或已过期')
    const student = (id: number) => {
      if (r.notifyType.startsWith('PLAN')) {
        const ctx = { ...this.c, now },
          week = weeks(ctx, r.termId, r.moduleCode).find((x) => x.weekStart === p.weekStart)
        if (!week || !eligible(ctx, week, id, r.notifyType)) return
      }
      return db.one('select mobile from users where id=? and ' + visible(this.c, r.termId), id)
    }
    let payload
    if (r.messageKind === 'MENTION') {
      const bodies = db.all(
        "select status from notification_logs where json_extract(payload_json,'$.batch')=? and channel=? and message_kind='MARKDOWN'",
        p.batch,
        r.channel,
      )
      if (!bodies.length || bodies.some((b) => b.status === 'SKIPPED')) return skip('正文已取消')
      if (bodies.length !== p.total || bodies.some((b) => b.status !== 'SUCCESS')) return
      if (r.channel === channels[1] && r.notifyType.startsWith('PLAN')) {
        const rows = db.all(
          "select payload_json from notification_logs where json_extract(payload_json,'$.batch')=? and channel=? and message_kind='MARKDOWN'",
          p.batch,
          r.channel,
        )
        if (
          !rows.some((b) =>
            JSON.parse(b.payloadJson).rows.some((x: Line) => x.userId && student(x.userId)),
          )
        )
          return skip('已无适用学员')
      }
      const phones: string[] = []
      for (const id of p.targets) {
        const user =
          r.channel === channels[0]
            ? student(id)
            : db.one(
                "select mobile from users join active_class_directors on users.id=user_id where user_id=? and term_id=? and module_code=? and status='ACTIVE'",
                id,
                r.termId,
                r.moduleCode,
              )
        if (user && /^1[3-9]\d{9}$/.test(user.mobile)) phones.push(user.mobile)
      }
      if (!phones.length) return skip('无有效提醒对象')
      payload = {
        msgtype: 'text',
        text: { content: '请查看' + p.title, mentioned_mobile_list: [...new Set(phones)] },
      }
    } else {
      const body = p.rows
        .filter((x: Line) => !x.userId || student(x.userId))
        .map((x: Line) => x.text)
        .join('\n')
      if (!body) return skip('无可见学员')
      const content = p.title + ' (' + r.partNo + '/' + p.total + ')\n' + body + p.link
      check(Buffer.byteLength(content) <= 4096)
      payload = { msgtype: 'markdown', markdown: { content } }
    }
    const a = found(
      db.one(
        'select count(*) n,min(started_at) first from notification_attempts where robot_ref=? and started_at>?',
        r.robotRef,
        iso(now - 60000),
      ),
    )
    if (a.n >= 20) {
      update({ nextTryAt: Date.parse(a.first) + 60000, errorMsg: '机器人限频，延后发送' })
      return
    }
    db.insert('notification_attempts', { notificationId: r.id, robotRef: r.robotRef, startedAt: now })
    update({ status: 'SENDING', errorMsg: null })
    return { url, payload }
  }
  async drain() {
    if (this.busy) return
    this.busy = true
    const { db } = this.c
    try {
      for (;;) {
        const now = this.clock.now()
        const r = db.one(
          `select n.* from notification_logs n where n.status='PENDING' and (n.next_try_at is null or n.next_try_at<=?)
          and (n.message_kind='MARKDOWN' or n.expires_at<=? or not exists (
            select 1 from notification_logs body where json_extract(body.payload_json,'$.batch')=json_extract(n.payload_json,'$.batch')
            and body.channel=n.channel and body.message_kind='MARKDOWN' and body.status not in ('SUCCESS','SKIPPED')
          )) order by n.id limit 1`,
          iso(now),
          iso(now),
        )
        if (!r) break
        const item = db.tx(() => this.claim(r, now))
        if (!item) continue
        const receipt = await this.transport(item.url, item.payload).catch(() => 'UNKNOWN' as const)
        const result = typeof receipt === 'string' ? receipt : receipt.result
        const retry =
          result === 'TEMP' &&
          r.retryCount < 3 &&
          validEvent(
            this.c,
            found(db.one('select * from notification_logs where id=?', r.id)),
            this.clock.now(),
          )
        const status = retry ? 'PENDING' : result === 'TEMP' ? 'FAILED' : result
        const time = this.clock.now()
        db.update(
          'notification_logs',
          {
            status,
            responseJson: JSON.stringify(typeof receipt === 'string' ? { result } : receipt),
            retryCount: r.retryCount + Number(retry),
            nextTryAt: retry ? time + [1000, 3000, 9000][r.retryCount] : null,
            errorMsg: retry
              ? '临时失败等待重试'
              : status === 'UNKNOWN'
                ? '响应不明，请人工核对'
                : status === 'FAILED'
                  ? '投递失败'
                  : null,
            updatedAt: time,
          },
          "id=? and status='SENDING'",
          r.id,
        )
        if (!retry) this.custom.delete(r.id)
      }
    } finally {
      this.busy = false
    }
  }
}
export function retry(c: Ctx, id: number, b: Row) {
  const r = found(c.db.one('select * from notification_logs where id=?', id))
  const delivered = b.conclusion === 'DELIVERED'
  if (!validEvent(c, r) || JSON.parse(r.payloadJson).custom) {
    check(['UNKNOWN', 'REVIEW'].includes(r.status) && !r.reviewConclusion, 'NOT_RETRYABLE', 409)
    check(delivered || b.conclusion === 'NOT_DELIVERED')
    audit(c, 'NOTIFICATION_REVIEW', 'notification', id, {
      previous: r.status,
      delivered,
      invalidated: true,
    })
    // A manual conclusion does not replace the original receipt or reopen a stale event.
    c.db.update(
      'notification_logs',
      { reviewConclusion: b.conclusion, invalidatedAt: r.invalidatedAt ?? c.now, updatedAt: c.now },
      'id=?',
      id,
    )
    return { id, status: r.status, reviewConclusion: b.conclusion, requeued: false }
  }
  check(
    ['FAILED', 'UNKNOWN', 'REVIEW'].includes(r.status) && !JSON.parse(r.payloadJson).missing,
    'NOT_RETRYABLE',
    409,
  )
  check(r.status === 'FAILED' || delivered || b.conclusion === 'NOT_DELIVERED')
  check(delivered || r.expiresAt > c.now, 'NOT_RETRYABLE', 409)
  audit(c, 'NOTIFICATION_REVIEW', 'notification', id, { previous: r.status, delivered })
  const status = delivered ? 'SUCCESS' : 'PENDING'
  c.db.update(
    'notification_logs',
    { status, nextTryAt: null, updatedAt: c.now, errorMsg: delivered ? null : '人工确认补发' },
    'id=?',
    id,
  )
  return { id, status }
}
