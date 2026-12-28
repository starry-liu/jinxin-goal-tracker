import type { BackupDTO } from '../../shared/types.js'
import Database from 'better-sqlite3'
import { mkdirSync, readdirSync, statSync, renameSync, unlinkSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { iso, snake, check, type Row } from '../core.js'
const bind = (v: any) => (typeof v === 'boolean' ? Number(v) : v)
function encode(k: string, v: any) {
  return typeof v === 'number' && k.endsWith('At') ? iso(v) : bind(v)
}
function decode(row: Row): Row {
  return Object.fromEntries(
    Object.entries(row).map(([k, v]) => [
      k.replace(/_([a-z])/g, (_, c) => c.toUpperCase()),
      v !== null && k.endsWith('_at')
        ? Date.parse(v)
        : /^(is_|must_|enable_|require_|shared_with_partner$|prompts_enabled$|allow_exited_history$|no_action_needed$|.*_enabled$)/.test(
              k,
            )
          ? !!v
          : v,
    ]),
  )
}
export class Store {
  raw: Database.Database
  dir: string
  constructor(dir = process.env.DATA_DIR || 'data') {
    this.dir = resolve(dir)
    mkdirSync(this.dir, { recursive: true })
    this.raw = new Database(join(this.dir, 'goal-tracker.db'))
    for (const p of [
      'journal_mode=WAL',
      'synchronous=NORMAL',
      'foreign_keys=ON',
      'busy_timeout=5000',
      'recursive_triggers=ON',
    ])
      this.raw.pragma(p)
  }
  one(q: string, ...args: any[]): Row | undefined {
    const r = this.raw.prepare(q).get(...args.map(bind))
    return r ? decode(r as Row) : undefined
  }
  all<T = Row>(q: string, ...args: any[]): T[] {
    return (this.raw.prepare(q).all(...args.map(bind)) as Row[]).map(decode) as T[]
  }
  run(q: string, ...args: any[]) {
    return this.raw.prepare(q).run(...args.map(bind))
  }
  // Only server-defined tables and field lists reach these builders.
  insert(table: string, row: Row) {
    const keys = Object.keys(row)
    return Number(
      this.run(
        'insert into ' + table + ' (' + keys.map(snake) + ') values (' + keys.map(() => '?') + ')',
        ...keys.map((k) => encode(k, row[k])),
      ).lastInsertRowid,
    )
  }
  update(table: string, row: Row, where: string, ...args: any[]) {
    const keys = Object.keys(row)
    return this.run(
      'update ' + table + ' set ' + keys.map((k) => snake(k) + '=?') + ' where ' + where,
      ...keys.map((k) => encode(k, row[k])),
      ...args,
    )
  }
  tx<T>(fn: () => T) {
    return this.raw.transaction(fn).immediate()
  }
  close() {
    this.raw.close()
  }
  get backups() {
    const path = join(this.dir, 'backups')
    mkdirSync(path, { recursive: true })
    return path
  }
  list(): BackupDTO[] {
    const checks = new Map(this.all('select * from backup_checks').map((x) => [x.filename, x]))
    return readdirSync(this.backups, { withFileTypes: true })
      .filter((f) => f.isFile() && /^goal-\d{13}-[a-f0-9-]+\.db$/.test(f.name))
      .map((f) => {
        const meta = checks.get(f.name),
          info = statSync(join(this.backups, f.name))
        const verified = meta?.size === info.size && meta?.mtimeMs === info.mtimeMs
        return {
          filename: f.name,
          createdAt: Number(f.name.split('-')[1]),
          size: info.size,
          type: meta?.type ?? 'UNKNOWN',
          verified,
          verifiedAt: meta?.verifiedAt ?? null,
        }
      })
      .sort((a, b) => b.createdAt - a.createdAt)
  }
  verify(path: string) {
    const copy = new Database(path, { readonly: true })
    try {
      check(
        copy.pragma('integrity_check', { simple: true }) === 'ok' &&
          !(copy.pragma('foreign_key_check') as unknown[]).length &&
          [1, 2, 3, 4, 5, 6, 7].includes(Number(copy.pragma('user_version', { simple: true }))),
      )
    } finally {
      copy.close()
    }
  }
  async backup(now: number, type: 'MANUAL' | 'SCHEDULED' = 'MANUAL'): Promise<BackupDTO> {
    const filename = 'goal-' + now + '-' + randomUUID() + '.db',
      path = join(this.backups, filename)
    await this.raw.backup(path + '.partial')
    this.verify(path + '.partial')
    renameSync(path + '.partial', path)
    const { size, mtimeMs } = statSync(path)
    this.insert('backup_checks', { filename, type, verifiedAt: now, size, mtimeMs })
    for (const f of this.list())
      if (f.createdAt < now - 14 * 86400000) {
        unlinkSync(join(this.backups, f.filename))
        this.run('delete from backup_checks where filename=?', f.filename)
      }
    return { filename, createdAt: now, size, type, verified: true, verifiedAt: now }
  }
}
