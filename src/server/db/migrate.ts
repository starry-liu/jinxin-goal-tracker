import { restoreClasses } from './classes.js'
import { readFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import bcrypt from 'bcryptjs'
import { modules } from '../../shared/types.js'
import { check } from '../core.js'
import { calendar, date, add } from '../services/calendar.service.js'
import type { Store } from './connection.js'
export function migrate(db: Store, now: number) {
  db.tx(() => {
    const v = db.raw.pragma('user_version', { simple: true })
    check(
      v === 0 || v === 1 || v === 2 || v === 3 || v === 4 || v === 5 || v === 6 || v === 7,
      'UNSUPPORTED_DB_VERSION',
      500,
    )
    if (!v) {
      db.raw.exec(readFileSync(new URL('./sql/001_init.sql', import.meta.url), 'utf8'))
    }
    if (v < 2) {
      db.raw.exec(readFileSync(new URL('./sql/002_lifecycle.sql', import.meta.url), 'utf8'))
    }
    if (v < 3) {
      db.raw.exec(readFileSync(new URL('./sql/003_review.sql', import.meta.url), 'utf8'))
      db.raw.pragma('user_version=3')
    }
    if (v < 4) {
      db.raw.exec(readFileSync(new URL('./sql/004_v24.sql', import.meta.url), 'utf8'))
      db.raw.pragma('user_version=4')
    }
    if (v < 5) {
      db.raw.exec(readFileSync(new URL('./sql/005_v25.sql', import.meta.url), 'utf8'))
      db.raw.pragma('user_version=5')
    }
    if (v < 6) {
      db.raw.exec(readFileSync(new URL('./sql/006_v27.sql', import.meta.url), 'utf8'))
      // Reserve the entire canonical range in both upper goal allocators, including empty tables.
      const ceiling = db.one('select max(canonical_goal_id) n from legacy_snapshot_goal_map')?.n
      if (ceiling != null) {
        check(Number.isSafeInteger(ceiling), 'INVALID_INPUT', 500)
        for (const name of ['term_goals', 'month_goals']) {
          if (!db.run('update sqlite_sequence set seq=max(seq,?) where name=?', ceiling, name).changes)
            db.run('insert into sqlite_sequence(name,seq) values(?,?)', name, ceiling)
        }
      }
      db.raw.pragma('user_version=6')
    }

    for (const [key, value] of [
      ['brand_title', '尽心致胜 · LP 领袖行动'],
      ['brand_subtitle', 'Leadership Program'],
      ['brand_slogan', '以承诺指引行动，以行动创造结果，以成长支持他人。'],
      ['jwt_secret', randomBytes(32).toString('hex')],
      ['system_title', '尽心致胜 · 学员目标管理与数据报表系统'],
    ])
      if (!db.one('select 1 from system_settings where key=?', key))
        db.insert('system_settings', { key, value, updatedAt: now })
    modules.forEach((moduleCode, i) => {
      if (!db.one('select 1 from module_configs where module_code=?', moduleCode))
        db.insert('module_configs', {
          moduleCode,
          moduleName: ['事业', '家庭', '健康', '感召'][i] + '模块',
          sortOrder: i + 1,
          isEnabled: !i,
          updatedAt: now,
        })
    })
    const timestamps = { createdAt: now, updatedAt: now }
    if (!db.one('select 1 from users'))
      db.insert('users', {
        username: 'admin',
        displayName: '管理员',
        passwordHash: bcrypt.hashSync(randomBytes(32).toString('hex'), 10),
        isAdmin: true,
        isStudent: false,
        isSetupPending: true,
        ...timestamps,
      })
    if (!db.one('select 1 from terms')) {
      const today = date(now),
        year = +today.slice(0, 4),
        q = Math.floor((+today.slice(5, 7) - 1) / 3)
      const { startDate, endDate } = calendar(
        date(Date.UTC(year, q * 3, 1)),
        add(date(Date.UTC(year, q * 3 + 3, 1)), -1),
        now,
      )
      db.insert('terms', { name: year + '年第' + (q + 1) + '季度', startDate, endDate, ...timestamps })
    }
    if (v < 7) {
      db.raw.exec(readFileSync(new URL('./sql/007_v271.sql', import.meta.url), 'utf8'))
      restoreClasses(db, now)
      db.raw.pragma('user_version=7')
    }
  })
}
export function issueAdmin(db: Store, now: number) {
  const password = randomBytes(24).toString('base64url')
  db.tx(() => {
    check(
      db.run(
        "update users set password_hash=?,setup_expires_at=?,session_version=session_version+1 where id=1 and username='admin' and is_setup_pending=1 and must_change_password=1 and is_admin=1 and status='ACTIVE'",
        bcrypt.hashSync(password, 10),
        new Date(now + 900000).toISOString(),
      ).changes === 1,
    )
  })
  return password
}
