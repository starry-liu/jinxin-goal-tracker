import { mkdirSync, readFileSync, readdirSync, copyFileSync, accessSync } from 'node:fs'
import { join } from 'node:path'
const src = 'src/server/db/sql',
  out = 'dist/server/db/sql'
mkdirSync(out, { recursive: true })
for (const file of readdirSync(src)) {
  const from = join(src, file),
    to = join(out, file)
  copyFileSync(from, to)
  if (!readFileSync(from).equals(readFileSync(to))) throw Error('SQL copy mismatch: ' + file)
}
for (const path of ['dist/server/index.js', 'dist/shared/types.js', 'dist/server/db/sql/001_init.sql'])
  accessSync(path)
