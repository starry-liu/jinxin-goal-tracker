import { Cron } from 'croner'
import { system, type Ctx } from '../core.js'
import type { ClockProvider, Week } from '../../shared/types.js'
import { zone } from './calendar.service.js'
import { events, pending, compensate, processWeek } from './lock.service.js'
import { key, whereWeek } from './participation.service.js'
import { Queue } from './notification.service.js'
import type { Store } from '../db/connection.js'
import type { Transport } from './wecom.service.js'
export class Scheduler {
  jobs: Cron[] = []
  fixed: Cron[] = []
  queue: Queue
  constructor(
    public db: Store,
    public clock: ClockProvider,
    transport: Transport,
    public live: boolean,
  ) {
    this.queue = new Queue(this.context(), clock, transport)
  }
  context(): Ctx {
    return { db: this.db, now: this.clock.now(), actor: system }
  }
  start() {
    this.queue.recover()
    compensate(this.context(), 'startup')
    if (!this.live) return
    const opts = { timezone: zone, catch: () => console.error('定时任务执行失败') }
    this.fixed = [
      new Cron('*/5 * * * *', opts, () => {
        compensate(this.context())
        this.reload()
      }),
      new Cron('0 3 * * *', opts, async () => {
        await this.db.backup(this.clock.now(), 'SCHEDULED')
      }),
      new Cron('* * * * * *', opts, () => this.queue.drain()),
    ]
    this.reload()
  }
  fire(w: Week) {
    this.db.tx(() => processWeek(this.context(), w))
  }
  reload() {
    if (!this.live) return
    const jobs: Cron[] = [],
      c = this.context()
    try {
      for (const w of pending(c)) {
        const personal = this.db.all(
          'select coalesce(unlock_expires_at,deadline_at) at_time from week_submissions where ' +
            whereWeek +
            " and status in ('DRAFT','UNLOCKED')",
          ...key(w),
        )
        const times = new Set([
          ...events(w).map(([n]) => n),
          ...personal.map((r) => Date.parse(r.atTime)),
        ])
        for (const n of times)
          if (n > c.now)
            jobs.push(
              new Cron(new Date(n), { timezone: zone, catch: () => console.error('周事件待补偿') }, () =>
                this.fire(w),
              ),
            )
      }
    } catch (e) {
      jobs.forEach((j) => j.stop())
      throw e
    }
    this.jobs.forEach((j) => j.stop())
    this.jobs = jobs
  }
  stop() {
    ;[...this.jobs, ...this.fixed].forEach((j) => j.stop())
  }
}
