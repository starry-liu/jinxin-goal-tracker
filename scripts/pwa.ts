import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import type { Plugin } from 'vite'

// Include the worker itself so a strategy change also rotates the shell cache.
export function shellWorker(): Plugin {
  return {
    name: 'jinxin-pwa',
    apply: 'build',
    writeBundle({ dir }) {
      if (!dir) throw new Error('Missing build output directory')
      const source = readFileSync('scripts/sw.js', 'utf8').replaceAll('\r\n', '\n')
      const hash = createHash('sha256').update(source)
      const shell = readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => '/' + relative(dir, join(entry.parentPath, entry.name)).replaceAll('\\', '/'))
        .filter(
          (path) =>
            path.startsWith('/assets/') ||
            path.startsWith('/icons/') ||
            ['/index.html', '/manifest.webmanifest', '/apple-touch-icon.png', '/favicon.svg'].includes(
              path,
            ),
        )
        .sort()
      for (const path of shell) hash.update(path).update(readFileSync(join(dir, path)))
      const version = hash.digest('hex').slice(0, 12)
      writeFileSync(
        join(dir, 'sw.js'),
        source.replace('__VERSION__', version).replace('__SHELL__', JSON.stringify(shell)),
      )
    },
  }
}
