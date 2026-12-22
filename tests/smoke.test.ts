import { test, expect } from 'vitest'
import { ready, start, reports, base } from './fixture'
test('实际 API 周流程', async () => {
  const { f, token } = await ready()
  const x = await f.submit(token)
  expect(x.submission.status).toBe('SUBMITTED')
  f.set(start)
  expect((await f.toggle(token, x)).progress.weekProgress).toBe(20)
  expect((await f.get(reports + '/panorama')).rows).toHaveLength(1)
  f.set('2027-01-16')
  expect((await f.read(token)).submission.submissionFinalStatus).toBe('ON_TIME')
  expect((await f.get(base + '/panorama', token)).weeks).toHaveLength(12)
})
