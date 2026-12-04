import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'

const repoRoot = resolve(import.meta.dirname, '..')
const electronBin = resolve(
  repoRoot,
  'node_modules',
  '.bin',
  process.platform === 'win32' ? 'electron.cmd' : 'electron',
)
const vitestEntry = resolve(repoRoot, 'node_modules', 'vitest', 'vitest.mjs')

const res = spawnSync(electronBin, [vitestEntry, 'run', ...process.argv.slice(2)], {
  cwd: repoRoot,
  stdio: 'inherit',
  shell: process.platform === 'win32',
  env: {
    ...process.env,
    ELECTRON_RUN_AS_NODE: '1',
  },
})

if (res.error) {
  console.error(res.error)
  process.exit(1)
}
process.exit(res.status ?? 1)
