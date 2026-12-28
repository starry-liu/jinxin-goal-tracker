import { cultureContext } from '../services/culture.service.js'
import bcrypt from 'bcryptjs'
import { check, id, found, str, setting, audit, type Ctx, type Row } from '../core.js'
import { identity } from '../middlewares/auth.js'
import { termInfo } from '../services/config.service.js'
import type { Register } from '../app.js'
export function password(value: any) {
  check(typeof value === 'string' && value.trim().length >= 8 && Buffer.byteLength(value) <= 72)
  return bcrypt.hashSync(value, 10)
}
export function publicUser(c: Ctx, u: Row) {
  return {
    ...identity(c.db, u),
    sortOrder: u.sortOrder,
    username: u.username,
    mustChangePassword: u.mustChangePassword,
  }
}
export function authRoutes(route: Register) {
  function session(c: Ctx, u: Row, setup = false) {
    const ttl = setup ? 900 : 86400
    const token = route.app.jwt.sign(
      { uid: u.id, version: u.sessionVersion, setup, until: c.now + ttl * 1000 },
      { expiresIn: ttl },
    )
    return { token, user: publicUser(c, u) }
  }
  route('POST', '/auth/login', (c, b) => {
    const u = c.db.one('select * from users where username=?', str(b.username, 100))
    check(
      u && typeof b.password === 'string' && bcrypt.compareSync(b.password, u.passwordHash),
      'UNAUTHORIZED',
      401,
    )
    check(u.status === 'ACTIVE', 'ACCOUNT_DISABLED', 403)
    const setup = u.isSetupPending && u.mustChangePassword
    if (setup) {
      check(u.setupExpiresAt && u.setupExpiresAt > c.now, 'UNAUTHORIZED', 401)
      c.db.update(
        'users',
        { setupExpiresAt: null, sessionVersion: ++u.sessionVersion, updatedAt: c.now },
        'id=?',
        u.id,
      )
    }
    return session(c, u, setup)
  })
  route('POST', '/auth/change-password', (c, b) => {
    const u = c.user
    check(
      c.claims.setup ||
        (typeof b.oldPassword === 'string' && bcrypt.compareSync(b.oldPassword, u.passwordHash)),
      'UNAUTHORIZED',
      401,
    )
    const passwordHash = password(b.newPassword)
    check(!bcrypt.compareSync(b.newPassword, u.passwordHash))
    c.db.update(
      'users',
      {
        passwordHash,
        setupExpiresAt: null,
        isSetupPending: false,
        mustChangePassword: false,
        sessionVersion: u.sessionVersion + 1,
        updatedAt: c.now,
      },
      'id=?',
      u.id,
    )
    audit(c, 'PASSWORD_CHANGED', 'user', u.id)
    return session(c, found(c.db.one('select * from users where id=?', u.id)))
  })
  route('POST', '/auth/logout', (c) => {
    c.db.run('update users set session_version=session_version+1 where id=?', c.actor.id)
    return { loggedOut: true }
  })
  route('GET', '/auth/bootstrap', (c, b) => {
    const currentUser = publicUser(c, c.user)
    if (c.user.mustChangePassword)
      return {
        currentUser: {
          id: currentUser.id,
          displayName: currentUser.displayName,
          mustChangePassword: true,
        },
        mustChangePassword: true,
      }
    const terms = c.db
      .all('select * from terms where is_confirmed=1 order by start_date desc')
      .map((t) => termInfo(c, t))
    const currentTerm = terms.find((t) => t.isCurrent) ?? null
    const selected =
      b.termId === undefined ? currentTerm : found(terms.find((t) => t.id === id(b.termId)))
    return {
      ...cultureContext(c, selected),
      currentUser,
      terms,
      currentTerm,
      serverTime: c.now,
      systemTitle: setting(c.db, 'system_title'),
      modules: c.db.all(
        "select module_code,module_name,is_enabled,disabled_tab_display,sort_order, (is_enabled=1 and not exists(select 1 from module_directors d join users u on u.id=d.user_id where u.status='ACTIVE' and d.module_code=module_configs.module_code)) is_missing_director from module_configs order by sort_order",
      ),
    }
  })
}
