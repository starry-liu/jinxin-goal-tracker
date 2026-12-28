import { features, requireFeature } from './features.js'
import { audit, check, found, id, iso, rosterStatus, str, type Ctx, type Row } from '../core.js'
import { allowOnly, text, cultureContext } from './culture.service.js'
import { activeTerm } from './participation.service.js'
import { commitments, goalSummary, resultSummary } from './commitments.service.js'
import { loadLedger } from './ledger-data.js'
import { ledger, linkActions } from './ledger.service.js'
import type { MomentDTO } from '../../shared/types.js'
import type { Register } from '../app.js'

function current(c: Ctx, b: Row) {
  const t = id(c.termId ?? b.termId)
  activeTerm(c, t)
  return t as number
}
function person(x: Row) {
  return { id: x.id, displayName: x.displayName, avatarBg: x.avatarBg }
}
function version(r: Row, b: Row) {
  check(r.revision === b.revision, 'VERSION_CONFLICT', 409, { revision: r.revision })
  return r.revision + 1
}
// Always rebuilt inside the request's authorization transaction.
function network(c: Ctx, t: number) {
  const { db, actor, now } = c
  const users = new Map(
    db
      .all(
        "select id,display_name,avatar_bg,title,is_coach from class_users where term_id=? and member_status='ACTIVE' and status='ACTIVE' order by sort_order,id",
        t,
      )
      .map((x) => [x.id, x]),
  )
  const members = new Map<number, Set<string>>()
  for (const x of db.all(
    `select p.user_id,p.module_code from participation_periods p join term_module_configs m using(term_id,module_code) join class_users u on u.id=p.user_id and u.term_id=p.term_id and u.member_status='ACTIVE'
 where p.term_id=? and u.status='ACTIVE' and u.is_student=1 and m.is_enabled=1 and p.starts_at<=? and (p.ends_at is null or p.ends_at>?)`,
    t,
    iso(now),
    iso(now),
  )) {
    const codes = members.get(x.userId) ?? new Set<string>()
    codes.add(x.moduleCode)
    members.set(x.userId, codes)
  }
  function eligible(u: number, m?: string | null) {
    return m == null ? members.has(u) : !!members.get(u)?.has(m)
  }
  function requireStudent(u: number, m?: string | null) {
    check(eligible(u, m), 'FORBIDDEN', 403)
  }
  const directors = db.all(
    'select user_id,module_code from active_class_directors join term_module_configs using(term_id,module_code) where term_id=? and is_enabled=1',
    t,
  )
  const pairs = db.all("select * from partner_pairs where term_id=? and status='ACTIVE'", t)
  const byUser = new Map<number, Row>()
  for (const p of pairs) {
    byUser.set(p.inviterId, p)
    byUser.set(p.inviteeId, p)
  }
  function partner(u: number) {
    const p = byUser.get(u)
    if (!p || !eligible(u)) return
    const other = p.inviterId === u ? p.inviteeId : p.inviterId
    if (eligible(other)) return { id: other, pairId: p.id }
  }
  function channel(u: number, v: number, m: string | null) {
    if (u === v || !eligible(u, m) || !users.has(v)) return
    const p = partner(u)
    if (p?.id === v) return { channel: 'PARTNER', pairId: p.pairId, roleLabel: '成长伙伴' }
    if (users.get(v)?.isCoach) return { channel: 'COACH', pairId: null, roleLabel: '教练' }
    if (directors.some((x) => x.userId === v && eligible(u, x.moduleCode) && (!m || x.moduleCode === m)))
      return { channel: 'DIRECTOR', pairId: null, roleLabel: '板块总监' }
  }
  function authorized(x: Row) {
    const u = x.requesterId,
      v = x.supporterId,
      m = x.moduleCode
    if (!eligible(u, m) || !users.has(v)) return false
    if (x.channel === 'PARTNER') return partner(u)?.pairId === x.pairId && partner(u)?.id === v
    if (x.channel === 'COACH') return !!users.get(v)?.isCoach
    return directors.some(
      (d) => d.userId === v && eligible(u, d.moduleCode) && (!m || m === d.moduleCode),
    )
  }
  function requests(filter?: { record: number } | { pairId: number }) {
    // Counters, list views and supervisor queues never select private body fields.
    const cols = filter
      ? '*'
      : 'id,term_id,requester_id,supporter_id,module_code,channel,pair_id,status,response_kind,viewed_at,responded_at,ended_at,created_at,updated_at,revision'
    const condition = filter ? ('record' in filter ? ' and id=?' : ' and pair_id=?') : ''
    return db
      .all(
        'select ' +
          cols +
          ' from support_requests where term_id=? and (requester_id=? or supporter_id=?)' +
          condition +
          ' order by updated_at desc,id desc',
        t,
        actor.id,
        actor.id,
        ...(filter ? Object.values(filter) : []),
      )
      .filter((x) => authorized(x) && (x.requesterId === actor.id || x.status !== 'WITHDRAWN'))
  }
  return {
    users,
    members,
    byUser,
    eligible,
    requireStudent,
    partner,
    channel,
    requests,
    authorized,
  }
}

// Call only after authorization and pagination, for responses containing the request body.
export function markSupportViewed(c: Ctx, rows: Row[]) {
  const unread = rows.filter((r) => r.supporterId === c.actor.id && r.viewedAt == null)
  if (!unread.length) return
  c.db.run(
    `update support_requests set viewed_at=? where supporter_id=? and viewed_at is null
      and id in (select value from json_each(?))`,
    iso(c.now),
    c.actor.id,
    JSON.stringify(unread.map((r) => r.sourceId ?? r.id)),
  )
  for (const r of unread) r.viewedAt = c.now
}

// Reuse live role and pairing checks. Former students retain their own non-partner requests.
export function supportHistory(c: Ctx, t: number, u: number) {
  const net = network(c, t)
  return c.db
    .all(
      `select * from support_requests where term_id=? and ? in (requester_id,supporter_id)
 and ? in (requester_id,supporter_id) and (status<>'WITHDRAWN' or requester_id=?)`,
      t,
      u,
      c.actor.id,
      c.actor.id,
    )
    .filter(
      (x) =>
        net.authorized(x) ||
        (x.channel !== 'PARTNER' && x.requesterId === c.actor.id && u === c.actor.id),
    )
}

function invite(c: Ctx, b: Row, admin: boolean) {
  const { actor, now, db } = c,
    t = current(c, b),
    net = network(c, t)
  requireFeature(c, t, 'partnersEnabled')
  allowOnly(b, admin ? ['termId', 'inviterId', 'inviteeId'] : ['termId', 'inviteeId'])
  const a = admin ? id(b.inviterId) : actor.id,
    v = id(b.inviteeId)
  check(a !== v)
  net.requireStudent(a)
  net.requireStudent(v)
  check(!net.byUser.has(a) && !net.byUser.has(v), 'PARTNER_CONFLICT', 409)
  const pending = db.one(
    "select * from partner_pairs where term_id=? and status='PENDING' and inviter_id in (?,?) and invitee_id in (?,?)",
    t,
    a,
    v,
    a,
    v,
  )
  if (pending) return pending
  const pair = db.insert('partner_pairs', {
    termId: t,
    inviterId: a,
    inviteeId: v,
    coordinatorId: admin ? actor.id : null,
    inviterAcceptedAt: admin ? null : now,
    status: 'PENDING',
    createdAt: now,
    updatedAt: now,
  })
  audit(c, 'PAIR_INVITE', 'pair', pair, { termId: t, admin })
  return db.one('select * from partner_pairs where id=?', pair)
}
function decide(c: Ctx, b: Row, pair: number) {
  allowOnly(b, ['termId', 'revision', 'action'])
  const {
      db,
      actor: { id: u },
      now,
    } = c,
    t = current(c, b),
    net = network(c, t)
  const row = found(
    db.one(
      'select * from partner_pairs where term_id=? and id=? and ? in (inviter_id,invitee_id)',
      t,
      pair,
      u,
    ),
  )
  const { inviterId: a, inviteeId: v, coordinatorId } = row
  const data: Row = { revision: version(row, b), updatedAt: now }
  const action = b.action
  if (action === 'ACCEPT') requireFeature(c, t, 'partnersEnabled')
  if (action === 'END') {
    check(row.status === 'ACTIVE', 'VERSION_CONFLICT', 409)
    data.status = 'ENDED'
  } else {
    check(row.status === 'PENDING', 'VERSION_CONFLICT', 409)
    if (action === 'WITHDRAW') {
      check(!coordinatorId && a === u, 'FORBIDDEN', 403)
      data.status = 'WITHDRAWN'
    } else {
      check(coordinatorId || v === u, 'FORBIDDEN', 403)
      if (action === 'DECLINE') data.status = 'DECLINED'
      else {
        check(action === 'ACCEPT')
        net.requireStudent(a)
        net.requireStudent(v)
        check(!net.byUser.has(a) && !net.byUser.has(v), 'PARTNER_CONFLICT', 409)
        const field = u === a ? 'inviterAcceptedAt' : 'inviteeAcceptedAt'
        check(row[field] == null, 'VERSION_CONFLICT', 409)
        data[field] = now
        if ((u === a ? row.inviteeAcceptedAt : row.inviterAcceptedAt) != null) {
          data.status = 'ACTIVE'
          data.activatedAt = now
          const conflicts = db.all(
            `update partner_pairs set status='DECLINED',revision=revision+1,updated_at=?,ended_at=? where term_id=? and status='PENDING' and id<>? and (inviter_id in (?,?) or invitee_id in (?,?)) returning id`,
            iso(now),
            iso(now),
            t,
            pair,
            a,
            v,
            a,
            v,
          )
          for (const x of conflicts) audit(c, 'PAIR_AUTO_DECLINE', 'pair', x.id, { termId: t })
        }
      }
    }
  }
  if (data.status && data.status !== 'ACTIVE') data.endedAt = now
  db.update('partner_pairs', data, 'id=?', pair)
  audit(c, 'PAIR_' + action, 'pair', pair, { termId: t, status: data.status ?? row.status })
  return { ...row, ...data }
}
function shared(c: Ctx, b: Row, pairId?: number) {
  allowOnly(b, ['termId', 'userId'])
  const t = current(c, b),
    net = network(c, t),
    p = net.partner(c.actor.id)
  requireFeature(c, t, 'partnersEnabled')
  check(
    p &&
      (pairId === undefined || p.pairId === pairId) &&
      (b.userId === undefined || id(b.userId) === p.id),
    'FORBIDDEN',
    403,
  )
  const requests = net.requests({ pairId: p.pairId })
  markSupportViewed(c, requests)
  const goals = [...net.members.get(p.id)!].flatMap((m) => commitments(c, t, m, p.id))
  return {
    partner: person(net.users.get(p.id)!),
    growthVision:
      c.db.one(
        'select content from growth_visions where term_id=? and user_id=? and shared_with_partner=1',
        t,
        p.id,
      )?.content ?? null,
    goals: goals.filter((g) => g.sharedWithPartner).map(goalSummary),
    outcomes: goals.filter((g) => g.outcomeShared).map(resultSummary),
    requests,
  }
}

function support(c: Ctx, b: Row, record?: number, read = false) {
  const {
      db,
      actor: { id: u },
      now,
    } = c,
    t = current(c, b),
    net = network(c, t)
  if (!record) {
    requireFeature(c, t, 'supportEnabled')
    allowOnly(b, ['termId', 'moduleCode', 'supporterId', 'needText', 'preferredTime'])
    const m = b.moduleCode ?? null,
      v = id(b.supporterId)
    const role = net.channel(u, v, m)
    check(role, 'FORBIDDEN', 403)
    const request = db.insert('support_requests', {
      termId: t,
      requesterId: u,
      supporterId: v,
      moduleCode: m,
      channel: role.channel,
      pairId: role.pairId,
      needText: str(b.needText, 1000),
      preferredTime: text(b.preferredTime ?? '', 200),
      status: 'PENDING',
      createdAt: now,
      updatedAt: now,
    })
    audit(c, 'SUPPORT_CREATE', 'support', request, { termId: t })
    return db.one('select * from support_requests where id=?', request)
  }
  const row = found(net.requests({ record })[0])
  const invited = row.supporterId === u
  if (read) {
    allowOnly(b, ['termId'])
    markSupportViewed(c, [row])
    return row
  }
  const data: Row = { revision: version(row, b), updatedAt: now }
  check(['PENDING', 'RESPONDED'].includes(row.status), 'VERSION_CONFLICT', 409)
  if (b.action === 'RESPOND') {
    allowOnly(b, ['termId', 'revision', 'action', 'responseKind', 'responseText'])
    check(invited, 'FORBIDDEN', 403)
    check(['ASSIST', 'REPLY', 'DECLINE'].includes(b.responseKind))
    Object.assign(data, {
      viewedAt: row.viewedAt ?? now,
      status: 'RESPONDED',
      respondedAt: now,
      responseKind: b.responseKind,
      responseText:
        b.responseKind === 'REPLY' ? str(b.responseText, 1000) : text(b.responseText ?? '', 1000),
    })
  } else {
    allowOnly(b, ['termId', 'revision', 'action'])
    check(!invited, 'FORBIDDEN', 403)
    check(b.action === 'CLOSE' || (b.action === 'WITHDRAW' && row.status === 'PENDING'))
    data.status = b.action === 'CLOSE' ? 'CLOSED' : 'WITHDRAWN'
    data.endedAt = now
  }
  db.update('support_requests', data, 'id=?', record)
  audit(c, 'SUPPORT_' + b.action, 'support', record, { termId: t, status: data.status })
  return { ...row, ...data }
}
export function supportSummary(c: Ctx, t: number) {
  const rows = network(c, t).requests()
  return {
    pendingIncoming: rows.filter((x) => x.supporterId === c.actor.id && x.status === 'PENDING').length,
    pendingOutgoing: rows.filter((x) => x.requesterId === c.actor.id && x.status === 'PENDING').length,
    latestPartnerResponse:
      rows.find(
        (x) => x.requesterId === c.actor.id && x.channel === 'PARTNER' && x.status === 'RESPONDED',
      )?.responseKind ?? null,
  }
}
function moment(c: Ctx, t: number, b: Row, record?: number) {
  const {
    actor: { id: u },
    db,
    now,
  } = c
  const old = record
    ? found(
        db.one(
          'select * from team_moments where term_id=? and user_id=? and id=? and withdrawn_at is null',
          t,
          u,
          record,
        ),
      )
    : null
  const revision = old ? version(old, b) : 1
  if (old && b.withdraw === true) {
    allowOnly(b, ['termId', 'revision', 'withdraw'])
    db.update('team_moments', { revision, withdrawnAt: now, updatedAt: now }, 'id=?', record)
    audit(c, 'MOMENT_WITHDRAW', 'moment', old.id, { termId: t })
    return { id: record, revision, withdrawnAt: now }
  }
  requireFeature(c, t, 'momentsEnabled')
  allowOnly(b, [
    'termId',
    'revision',
    'kind',
    'outcomeSummary',
    'helpToOthers',
    'moduleCode',
    'goal',
  ])
  activeTerm(c, t)
  const m = 'moduleCode' in b ? b.moduleCode : (old?.moduleCode ?? null)
  network(c, t).requireStudent(u, m)
  const kind = b.kind ?? old?.kind
  check(kind === 'MOMENT' || kind === 'CONTRIBUTION')
  let goalJson = m === old?.moduleCode ? old?.goalJson : null
  if ('goal' in b) {
    goalJson = null
    if (b.goal !== null) {
      check(m && b.goal && typeof b.goal === 'object')
      const { goalLevel, periodKey, goalId } = b.goal
      const g = found(
        commitments(c, t, m, u).find(
          (g) => g.goalLevel === goalLevel && g.periodKey === periodKey && g.goalId === goalId,
        ),
      )
      goalJson = JSON.stringify({ goalLevel, periodKey, goalId, content: g.content })
    }
  }
  const data = {
    kind,
    moduleCode: m,
    goalJson,
    outcomeSummary: str(b.outcomeSummary ?? old?.outcomeSummary, 1000),
    helpToOthers: text(b.helpToOthers ?? old?.helpToOthers ?? '', 1000),
    updatedAt: now,
    revision,
  }
  const key = old?.id ?? db.insert('team_moments', { termId: t, userId: u, createdAt: now, ...data })
  if (old) db.update('team_moments', data, 'id=?', key)
  audit(c, old ? 'MOMENT_EDIT' : 'MOMENT_CREATE', 'moment', key, { termId: t })
  return { id: key, revision }
}
function team(c: Ctx, t: number) {
  const { actor, db } = c
  const term = found(db.one('select * from terms where is_confirmed=1 and id=?', t))
  check(
    actor.isAdmin ||
      actor.isCoach ||
      actor.enabledDirectorModules?.length ||
      (actor.isStudent &&
        db.one('select 1 from participation_periods where term_id=? and user_id=?', t, actor.id)),
    'FORBIDDEN',
    403,
  )
  let done = 0,
    total = 0
  const students = db.all(
    `select id from class_users where term_id=? and ${rosterStatus()} and status='ACTIVE' and is_student=1`,
    t,
  )
  for (const { moduleCode: m } of db.all(
    'select module_code from term_module_configs where term_id=? and is_enabled=1',
    t,
  )) {
    const batch = loadLedger(c, t, m)
    for (const u of students)
      for (const x of ledger(c, t, m, u.id, false, batch).weeks) {
        if (x.participating) {
          done += x.done
          total += x.total
        }
      }
  }
  const flags = features(c, t)
  const moments = flags.momentsEnabled ? publicMoments(c, t) : []
  const net = flags.partnersEnabled && term.isCurrent && !term.isArchived ? network(c, t) : null
  const partner = net?.partner(actor.id)
  return {
    ...cultureContext(c, term),
    features: flags,
    isCurrent: !!term.isCurrent && !term.isArchived,
    myMoments:
      !flags.momentsEnabled && term.isCurrent && !term.isArchived &&
      students.some((student) => student.id === actor.id)
        ? db.all(
            'select id,revision,outcome_summary from team_moments where term_id=? and user_id=? and withdrawn_at is null order by id desc',
            t,
            actor.id,
          )
        : [],
    termId: t,
    termName: term.name,
    actions: { total, done, progress: total ? Math.round((done * 1000) / total) / 10 : null },
    moments,
    partner: partner
      ? { ...person(net!.users.get(partner.id)!), title: net!.users.get(partner.id)!.title }
      : null,
  }
}
export function publicMoments(c: Ctx, t: number, limit = -1) {
  return c.db
    .all<Omit<MomentDTO,'goal'> & {goalJson:string|null}>(
      `select x.*,u.display_name,u.avatar_bg from team_moments x join class_users u on x.user_id=u.id and x.term_id=u.term_id and ${rosterStatus('u.')}
 where x.term_id=? and x.withdrawn_at is null and u.status='ACTIVE' and u.is_student=1
 and (u.member_status='GRADUATED' or exists(select 1 from participation_periods p join term_module_configs mc using(term_id,module_code)
 where p.term_id=x.term_id and p.user_id=x.user_id and mc.is_enabled=1 and p.ends_at is null and (x.module_code is null or p.module_code=x.module_code)))
 and (x.module_code is null or exists(select 1 from term_module_configs m where m.term_id=x.term_id and m.module_code=x.module_code and m.is_enabled=1)) order by x.id desc limit ?`,
      t,
      limit,
    )
    .map(({ goalJson, ...x }) => ({ ...x, goal: goalJson ? JSON.parse(goalJson) : null }))
}

export function communityRoutes(r: Register) {
  const path = '/partner-pairs',
    requests = '/support-requests'
  for (const admin of [false, true]) {
    const url = (admin ? '/admin' : '') + path
    r('POST', url, (c, b) => invite(c, b, admin))
    r('GET', url, (c, b) => {
      allowOnly(b, ['termId'])
      const t = current(c, b),
        u = c.actor.id
      if (!admin) check(c.actor.isStudent, 'FORBIDDEN', 403)
      return c.db.all(
        `select p.*,a.display_name inviter_name,b.display_name invitee_name from partner_pairs p join users a on a.id=p.inviter_id join users b on b.id=p.invitee_id where p.term_id=?` +
          (admin ? '' : ' and ? in (inviter_id,invitee_id)') +
          ' order by p.id desc',
        t,
        ...(admin ? [] : [u]),
      )
    })
  }
  r('GET', path + '/candidates', (c, b) => {
    const t = current(c, b)
    if (!features(c, t).partnersEnabled) return []
    const net = network(c, t)
    if (!c.actor.isAdmin) net.requireStudent(c.actor.id)
    return [...net.users.values()]
      .filter(
        (x) => net.eligible(x.id) && !net.byUser.has(x.id) && (x.id !== c.actor.id || c.actor.isAdmin),
      )
      .map(person)
  })
  r('PATCH', path + '/:id', (c, b, p) => decide(c, b, id(p.id)))
  r('GET', path + '/:id/shared', (c, b, p) => shared(c, b, id(p.id)))
  r('GET', path + '/shared', (c, b) => shared(c, b))
  r('GET', requests + '/candidates', (c, b) => {
    allowOnly(b, ['termId', 'moduleCode'])
    const t = current(c, b)
    if (!features(c, t).supportEnabled) return []
    const net = network(c, t),
      m = b.moduleCode ?? null
    net.requireStudent(c.actor.id, m)
    return [...net.users.values()].flatMap((x) => {
      const role = net.channel(c.actor.id, x.id, m)
      return role ? [{ ...person(x), roleLabel: role.roleLabel }] : []
    })
  })
  r('POST', requests, (c, b) => support(c, b))
  r('GET', requests, (c, b) => {
    allowOnly(b, ['termId'])
    const net = network(c, current(c, b))
    return net.requests().map((x) => ({
      ...x,
      requesterName: net.users.get(x.requesterId)?.displayName,
      supporterName: net.users.get(x.supporterId)?.displayName,
    }))
  })
  r('GET', requests + '/:id', (c, b, p) => support(c, b, id(p.id), true))
  r('PATCH', requests + '/:id', (c, b, p) => support(c, b, id(p.id)))
  r('GET', '/terms/:termId/team', (c, b, p) => team(c, id(p.termId)))
  r('POST', '/terms/:termId/moments', (c, b, p) => moment(c, id(p.termId), b))
  r('PATCH', '/terms/:termId/moments/:id', (c, b, p) => moment(c, id(p.termId), b, id(p.id)))
}

export function supportQueue(c: Ctx, data: import('../../shared/types.js').ReportPanoramaDTO) {
  const t = data.term.id,
    m = data.focusWeek.moduleCode
  const net = data.term.isCurrent && !data.term.isArchived ? network(c, t) : null
  const requests =
    net
      ?.requests()
      .filter(
        (x) =>
          x.supporterId === c.actor.id &&
          (!x.moduleCode ? net.eligible(x.requesterId, m) : x.moduleCode === m) &&
          ['PENDING', 'RESPONDED'].includes(x.status),
      ) ?? []
  // Only the selected week's submitted structures are needed. Sealed revisions override live rows.
  const unplanned = new Map<number, { goalId: number; content: string }[]>()
  const args = [t, m, data.focusWeek.weekStart]
  for (const row of c.db.all(
    `select s.user_id,g.id,g.content from week_submissions s join week_goals g on g.submission_id=s.id
   where s.term_id=? and s.module_code=? and s.week_start_date=? and s.submitted_at is not null
   and g.no_action_needed=0 and not exists(select 1 from daily_tasks d where d.submission_id=s.id and d.week_goal_id=g.id
     and d.task_date in (select value from json_each(s.required_dates_json))) order by g.sort_order`,
    ...args,
  )) {
    const list = unplanned.get(row.userId) ?? []
    list.push({ goalId: row.id, content: row.content })
    unplanned.set(row.userId, list)
  }
  for (const row of c.db.all(
    'select user_id,detail_json from effective_snapshots where term_id=? and module_code=? and week_start_date=?',
    ...args,
  )) {
    const d = JSON.parse(row.detailJson)
    unplanned.set(
      row.userId,
      linkActions(d.weekGoals, d.dailyTasks, d.participation.requiredDates, true)
        .filter((x) => x.needsActionPlan)
        .map((x: Row) => ({ goalId: x.id, content: x.content })),
    )
  }
  const following = new Set(
    c.db
      .all(
        "select distinct user_id from weekly_followups where term_id=? and module_code=? and week_start_date=? and followup_status='FOLLOWING'",
        t,
        m,
        data.focusWeek.weekStart,
      )
      .map((x) => x.userId),
  )
  const warnings = new Map(data.followupsQueue?.map((x) => [x.userId, x]))
  return data.rows.flatMap(({ user, focusWeek: w }) => {
    const mine = requests.filter((x) => x.requesterId === user.id)
    if ((!w.participating || w.isFuture) && !mine.length) return []
    const warning = warnings.get(user.id)
    const assisted = mine.some((x) => x.responseKind === 'ASSIST')
    const arranged = following.has(user.id) || assisted
    const completed = w.submitted && w.total > 0 && w.done === w.total
    const overdue = w.daily?.filter((d) => d.overdue).reduce((n, d) => n + d.total - d.done, 0) ?? 0
    const unplannedCommitments = w.submitted ? (unplanned.get(user.id) ?? []) : []
    const pending = mine.some((x) => x.status === 'PENDING')
    if (
      !unplannedCommitments.length &&
      !mine.length &&
      !warning &&
      !arranged &&
      !completed &&
      w.submitted &&
      !overdue &&
      !w.followupCount
    )
      return []
    return [
      {
        user: person(user),
        weekStart: w.weekStart,
        submitted: w.submitted,
        overdue,
        done: w.done,
        total: w.total,
        following: following.has(user.id),
        warning: warning ?? null,
        unplannedCommitments,
        unplannedCommitmentCount: unplannedCommitments.length,
        actionStatus: !w.submitted
          ? w.status === 'UNLOCKED' && w.unlockKind !== 'ONBOARDING'
            ? 'MAKEUP_UNLOCKED'
            : 'UNSUBMITTED'
          : completed
            ? 'COMPLETED'
            : overdue
              ? 'OVERDUE'
              : 'IN_PROGRESS',
        coachFollowupStatus: following.has(user.id)
          ? 'FOLLOWING'
          : (w.latestFollowupStatus ?? 'NONE'),
        supportRequestStatus: pending ? 'PENDING' : mine.length ? 'RESPONDED' : 'NONE',
        status: pending
          ? 'NEEDS_ACTION'
          : assisted
            ? 'SUPPORT_ARRANGED'
            : completed
              ? 'COMPLETED'
              : arranged
                ? 'SUPPORT_ARRANGED'
                : 'NEEDS_ACTION',
        requests: mine.map((x) => ({
          id: x.id,
          status: x.status,
          responseKind: x.responseKind,
          viewedAt: x.viewedAt,
        })),
      },
    ]
  })
}
