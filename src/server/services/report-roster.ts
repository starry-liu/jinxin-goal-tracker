import { check, found, visible, type Ctx, type Row } from '../core.js'
import { date } from './calendar.service.js'

export function reportScope(c: Ctx, b: Row) {
  check(b.scope == null || b.scope === 'active' || b.scope === 'history')
  const scope = b.scope === 'active' ? ('active' as const) : ('history' as const)
  return {
    scope,
    asOfDate: date(c.now),
    notice:
      scope === 'active'
        ? '当前启用学员（仅在班）'
        : '当前启用学员及归档毕业学员，含本板块原封存人员，按有效修订统计',
  }
}

// A snapshot establishes read eligibility for this module only. Never use it to authorize writes.
export function readStudent(c: Ctx, t: number, m: string, u: number) {
  return found(
    c.db.one(
      `select u.id,u.display_name,u.title,u.avatar_bg from users u
    where u.id=? and (u.id in (select id from users where ${visible(c, t)})
    or exists(select 1 from weekly_snapshots s where s.term_id=? and s.module_code=? and s.user_id=u.id))`,
      u,
      t,
      m,
    ),
  )
}
export function population(c: Ctx, t: number, m: string, scope: 'active' | 'history') {
  return c.db.all(
    `select u.id,u.title,u.display_name,u.avatar_bg,u.status,tm.is_student,tm.member_status,
    exists(select 1 from active_class_directors d where d.term_id=? and d.module_code=? and d.user_id=u.id) as is_director
    from users u left join term_members tm on tm.user_id=u.id and tm.term_id=?
    where (u.status='ACTIVE' and tm.is_student=1 and (tm.member_status='ACTIVE'
       or (?='history' and tm.member_status='GRADUATED' and exists(select 1 from terms where id=? and is_archived=1))))
    or (?='history' and u.id in (select user_id from weekly_snapshots where term_id=? and module_code=?))
    order by tm.sort_order,u.id`,
    t,
    m,
    t,
    scope,
    t,
    scope,
    t,
    m,
  )
}
