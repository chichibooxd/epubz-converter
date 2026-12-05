import { spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const isWindows = process.platform === 'win32'
const vite = path.join(root, 'node_modules', '.bin', isWindows ? 'vite.cmd' : 'vite')

const backend = spawn(process.execPath, [path.join(root, 'server', 'index.mjs')], {
  stdio: 'inherit',
  env: { ...process.env, EPUBZ_WEB_DEV: '1' },
})
const frontend = spawn(vite, [], { stdio: 'inherit', env: process.env })

let closing = false
function shutdown(code = 0) {
  if (closing) return
  closing = true
  backend.kill('SIGTERM')
  frontend.kill('SIGTERM')
  setTimeout(() => process.exit(code), 250)
}
backend.on('exit', (code) => {
  if (!closing && code) shutdown(code)
})
frontend.on('exit', (code) => {
  if (!closing && code) shutdown(code)
})
process.on('SIGINT', () => shutdown(0))
process.on('SIGTERM', () => shutdown(0))
