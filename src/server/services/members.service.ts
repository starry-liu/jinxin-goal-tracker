import { modules } from '../../shared/types.js'
import { writableClass, audit, check, flag, found, hash, id, iso, type Ctx, type Row } from '../core.js'
import { syncParticipants } from './participation.service.js'
export function members(c: Ctx, t: number) {
  return c.db
    .all(
      `select m.*,u.status,u.display_name,u.title,u.avatar_bg,
 (select json_group_array(module_code) from term_module_directors d where d.term_id=m.term_id and d.user_id=m.user_id) directors
 from term_members m join users u on u.id=m.user_id where m.term_id=? order by m.sort_order,m.user_id`,
      t,
    )
    .map(({ directors, ...x }): Row => ({ ...x, directorModules: JSON.parse(directors).sort() }))
}
export function changeMembers(c: Ctx, t: number, b: Row, preview = false, compat = false) {
  const { db, now } = c
  const term = found(db.one('select * from terms where id=?', t))
  const items: Row[] =
    b.members ?? (Array.isArray(b.userIds) ? b.userIds.map((userId: number) => ({ ...b, userId })) : [b])
  check(Array.isArray(items) && items.length)
  const ids = items.map((x) => id(x?.userId))
  check(new Set(ids).size === ids.length)
  const current = members(c, t)
  const users = new Map(
    db
      .all(
        'select id,status from users where id in (select value from json_each(?))',
        JSON.stringify(ids),
      )
      .map((u) => [u.id, u.status]),
  )
  const existing = new Map(current.map((x) => [x.userId, x]))
  let last = Math.max(0, ...current.map((x) => x.sortOrder))
  const changes = items.map((x, i) => {
    const userId = ids[i],
      before = existing.get(userId)
    const status = found(users.get(userId))
    if (x.revision !== undefined)
      check(x.revision === (before?.revision ?? 0), 'VERSION_CONFLICT', 409, before)
    const memberStatus = x.memberStatus ?? before?.memberStatus ?? 'ACTIVE'
    check(
      ['ACTIVE', 'EXITED', 'GRADUATED'].includes(memberStatus) && (before || memberStatus === 'ACTIVE'),
    )
    if (term.isArchived)
      check(
        before?.memberStatus === 'EXITED' &&
          x.allowExitedHistory !== undefined &&
          Object.keys(x).every((k) =>
            [
              'userId',
              'termId',
              'revision',
              'allowExitedHistory',
              'previewVersion',
              'previewOnly',
            ].includes(k),
          ),
        'TERM_READ_ONLY',
        409,
      )
    const join = memberStatus === 'ACTIVE' && before?.memberStatus !== 'ACTIVE'
    if (join && !compat) check(status === 'ACTIVE')
    const isCoach = flag(x.isCoach ?? before?.isCoach ?? false)
    const isStudent = flag(x.isStudent ?? (x.isCoach ? false : (before?.isStudent ?? !isCoach)))
    const directorModules = x.directorModules ?? (x.isCoach ? [] : (before?.directorModules ?? []))
    check(
      Array.isArray(directorModules) &&
        directorModules.every((m) => modules.includes(m)) &&
        new Set(directorModules).size === directorModules.length,
    )
    check(!isCoach || (!isStudent && !directorModules.length))
    if (x.allowExitedHistory !== undefined)
      check(!flag(x.allowExitedHistory) || memberStatus === 'EXITED')
    const allowExitedHistory =
      memberStatus === 'EXITED' && flag(x.allowExitedHistory ?? before?.allowExitedHistory ?? false)
    const sortOrder =
      x.sortOrder ?? (join || (!before?.isStudent && isStudent) ? (last += 10) : before!.sortOrder)
    check(Number.isSafeInteger(sortOrder) && sortOrder >= 0)
    const after = {
      memberStatus,
      isCoach,
      isStudent,
      sortOrder,
      directorModules: [...directorModules].sort(),
      allowExitedHistory,
    }
    return { userId, status, before, after, join }
  })
  const scope = JSON.stringify(ids)
  const impact = {
    weeks: db.all(
      'select module_code,week_start_date,week_lock_at from week_rules where term_id=? and sealed_at is null order by module_code,week_start_date',
      t,
    ),
    periods: db.all(
      'select * from participation_periods where term_id=? and ends_at is null and user_id in (select value from json_each(?)) order by id',
      t,
      scope,
    ),
    pairs: db.all(
      "select id,status,revision from partner_pairs where term_id=? and status in ('PENDING','ACTIVE') and (inviter_id in (select value from json_each(?)) or invitee_id in (select value from json_each(?))) order by id",
      t,
      scope,
      scope,
    ),
    support: db.all(
      "select id,status,revision from support_requests where term_id=? and status in ('PENDING','RESPONDED') and (requester_id in (select value from json_each(?)) or supporter_id in (select value from json_each(?))) order by id",
      t,
      scope,
      scope,
    ),
  }
  const previewVersion = hash([
    term,
    changes,
    impact,
    db.all(
      'select module_code,revision from term_module_configs where term_id=? order by module_code',
      t,
    ),
  ])
  if (preview) return { termId: t, changes, impact, previewVersion }
  if (!compat && (b.previewVersion !== undefined || changes.some((x) => x.before)))
    check(previewVersion === b.previewVersion, 'VERSION_CONFLICT', 409, {
      previewVersion,
      changes,
      impact,
    })
  for (const { userId, before, after, join } of changes) {
    const { directorModules, ...fields } = after
    const record = {
      ...fields,
      joinedAt: join ? now : before?.joinedAt,
      endedAt:
        after.memberStatus === 'ACTIVE'
          ? null
          : before && before.memberStatus === after.memberStatus
            ? before.endedAt
            : now,
      roleSource: term.isArchived ? before!.roleSource : 'CONFIRMED',
      updatedAt: now,
      revision: (before?.revision ?? 0) + 1,
    }
    const reassign = before?.directorModules.join() !== directorModules.join()
    if (before && reassign)
      db.run('delete from term_module_directors where term_id=? and user_id=?', t, userId)
    if (before) db.update('term_members', record, 'term_id=? and user_id=?', t, userId)
    else db.insert('term_members', { termId: t, userId, createdAt: now, ...record })
    if (reassign)
      for (const moduleCode of directorModules)
        db.insert('term_module_directors', { termId: t, userId, moduleCode, createdAt: now })
    const action = !before
      ? 'JOIN'
      : join
        ? 'REJOIN'
        : after.memberStatus !== before.memberStatus
          ? after.memberStatus
          : 'UPDATE'
    const detail = { termId: t, userId, before, after }
    db.insert('term_member_events', {
      termId: t,
      userId,
      action,
      operatorId: c.actor.id,
      detailJson: JSON.stringify(detail),
      createdAt: now,
    })
    audit(c, 'MEMBER_' + action, 'term', t, detail)
    if (
      before?.memberStatus === 'ACTIVE' &&
      before.isStudent &&
      (!after.isStudent || after.memberStatus !== 'ACTIVE')
    ) {
      // A switched class can still have an ongoing assessment. Explicit exit closes its interval.
      if (!term.isCurrent) {
        db.run(
          'delete from participation_periods where term_id=? and user_id=? and starts_at=? and ends_at is null',
          t,
          userId,
          iso(now),
        )
        db.run(
          'update participation_periods set ends_at=? where term_id=? and user_id=? and ends_at is null',
          iso(now),
          t,
          userId,
        )
      }
      db.run(
        `update partner_pairs set status=case when status='ACTIVE' then 'ENDED' else 'DECLINED' end,ended_at=?,revision=revision+1,updated_at=? where term_id=? and status in ('ACTIVE','PENDING') and (inviter_id=? or invitee_id=?)`,
        iso(now),
        iso(now),
        t,
        userId,
        userId,
      )
    }
  }
  const participation = syncParticipants(c, t, ids)
  return {
    termId: t,
    members: members(c, t).filter((x) => ids.includes(x.userId)),
    changes: participation,
  }
}
export function graduateClass(c: Ctx, t: number, students: Row[]) {
  const { db, now } = c
  db.run(
    "update term_members set member_status='GRADUATED',ended_at=?,updated_at=?,revision=revision+1 where term_id=? and member_status='ACTIVE' and is_student=1",
    iso(now),
    iso(now),
    t,
  )
  db.run(
    `update partner_pairs set status=case when status='ACTIVE' then 'ENDED' else 'DECLINED' end,
  ended_at=?,updated_at=?,revision=revision+1 where term_id=? and status in ('ACTIVE','PENDING')`,
    iso(now),
    iso(now),
    t,
  )
  // Capture actual participation before archive closes the intervals, even for same-ms exits.
  const activeModules = new Map<number, string[]>()
  for (const p of db.all(
    'select user_id,module_code from participation_periods where term_id=? and ends_at is null and starts_at<=?',
    t,
    iso(now),
  )) {
    const codes = activeModules.get(p.userId) ?? []
    codes.push(p.moduleCode)
    activeModules.set(p.userId, codes)
  }
  for (const student of students) {
    const detail = {
      termId: t,
      userId: student.id,
      reason: 'ARCHIVE',
      activeModules: activeModules.get(student.id) ?? [],
      before: 'ACTIVE',
      after: 'GRADUATED',
      revision: student.revision + 1,
    }
    db.insert('term_member_events', {
      termId: t,
      userId: student.id,
      action: 'GRADUATED',
      operatorId: c.actor.id,
      createdAt: now,
      detailJson: JSON.stringify(detail),
    })
  }
  audit(c, 'CLASS_GRADUATED', 'term', t, { termId: t, userIds: students.map((u) => u.id) })
}
export function assign(c: Ctx, t: number, m: string, userIds: unknown) {
  check(modules.includes(m as any) && Array.isArray(userIds))
  writableClass(c, t)
  const next = [...new Set<number>(userIds.map(id))]
  const old = members(c, t),
    updates: Row[] = []
  const current = c.db.one('select 1 from terms where id=? and is_current=1', t)
  const eligible = new Set(
    c.db
      .all(
        "select id from users where status='ACTIVE' and id in (select value from json_each(?))",
        JSON.stringify(next),
      )
      .map((x) => x.id),
  )
  for (const u of new Set([
    ...next,
    ...old.filter((x) => x.directorModules.includes(m)).map((x) => x.userId),
  ])) {
    const member = old.find((x) => x.userId === u)
    if (next.includes(u))
      check(!member?.isCoach && (!member || member.memberStatus === 'ACTIVE') && eligible.has(u))
    const dirs: string[] = member?.directorModules ?? []
    if (dirs.includes(m) === next.includes(u)) continue
    updates.push({
      userId: u,
      isStudent: member?.isStudent ?? false,
      directorModules: next.includes(u) ? [...dirs, m] : dirs.filter((x) => x !== m),
    })
    if (current) c.db.run('update users set session_version=session_version+1 where id=?', u)
  }
  if (updates.length) changeMembers(c, t, { members: updates }, false, true)
  audit(c, 'DIRECTORS', 'module', m, {
    termId: t,
    old: old.filter((x) => x.directorModules.includes(m)).map((x) => x.userId),
    next,
  })
  return { userIds: next }
}
