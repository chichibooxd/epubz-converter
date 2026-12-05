import express from 'express'
import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')
const DATA_DIR = path.join(os.tmpdir(), 'epubz-web')
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads')
const JOB_DIR = path.join(DATA_DIR, 'jobs')
const DIST_DIR = path.join(ROOT, 'dist')
const PORT = Number(process.env.PORT || 4174)
const HOST = process.env.HOST || '127.0.0.1'
const MAX_UPLOAD = 512 * 1024 * 1024
const MAX_AGE_MS = 2 * 60 * 60 * 1000
const CLI_TIMEOUT_MS = 20 * 60 * 1000

fs.mkdirSync(UPLOAD_DIR, { recursive: true })
fs.mkdirSync(JOB_DIR, { recursive: true })

/** @type {Map<string, {id:string,name:string,kind:'epub'|'epubz',path:string,size:number,created:number}>} */
const uploads = new Map()
/** @type {Map<string, {id:string,name:string,path:string,created:number}>} */
const jobs = new Map()

const app = express()
app.disable('x-powered-by')

// ------------------------------------------------------------------ CLI glue

function isExecutable(file) {
  try {
    return fs.statSync(file).isFile() && (fs.accessSync(file, fs.constants.X_OK), true)
  } catch {
    return false
  }
}

function findOnPath(name) {
  const pathValue = process.env.PATH || ''
  for (const dir of pathValue.split(path.delimiter)) {
    if (!dir) continue
    const candidate = path.join(dir, name)
    if (isExecutable(candidate)) return candidate
  }
  return null
}

function resolveCli() {
  const override = (process.env.EPUBZ_BIN || '').trim()
  if (override) return { command: override, prefix: [] }
  const onPath = findOnPath('epubz')
  if (onPath) return { command: onPath, prefix: [] }
  const jar = path.resolve(ROOT, '..', 'epubz-cli', 'build', 'libs', 'epubz-cli-all.jar')
  if (fs.existsSync(jar)) return { command: 'java', prefix: ['-jar', jar] }
  return null
}

let cli = resolveCli()

function runCli(args, timeoutMs = CLI_TIMEOUT_MS) {
  return new Promise((resolve) => {
    if (!cli) {
      resolve({ code: -1, stdout: '', stderr: 'epubz CLI not found. Install it or set EPUBZ_BIN.' })
      return
    }
    const child = spawn(cli.command, [...cli.prefix, ...args], {
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    let settled = false
    let timer
    const finish = (code, extra = {}) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ code, stdout, stderr, ...extra })
    }
    timer = setTimeout(() => {
      child.kill('SIGKILL')
      finish(-1, { timedOut: true, stderr: `${stderr}\nConversion timed out` })
    }, timeoutMs)
    child.stdout.on('data', (chunk) => {
      if (stdout.length < 2_000_000) stdout += chunk
    })
    child.stderr.on('data', (chunk) => {
      if (stderr.length < 2_000_000) stderr += chunk
    })
    child.on('error', (error) => finish(-1, { spawnError: error.message, stderr: error.message }))
    child.on('close', (code) => finish(code == null ? -1 : code))
  })
}

function resolveTool(name) {
  const envName = name === 'djxl' ? 'EPUBZ_DJXL' : 'EPUBZ_CJXL'
  const override = (process.env[envName] || '').trim()
  if (override && isExecutable(override)) return override
  const local = path.join(os.homedir(), '.local', 'share', 'epubz', 'tools', name)
  if (isExecutable(local)) return local
  return findOnPath(name)
}

async function health() {
  if (!cli) cli = resolveCli()
  if (cli && !cli.version) {
    const result = await runCli(['--version'], 20_000)
    if (result.code === 0) {
      cli.version = (result.stdout || result.stderr).trim().split('\n')[0]
    }
  }
  return {
    ok: Boolean(cli && cli.version),
    command: cli ? [cli.command, ...cli.prefix].join(' ') : null,
    version: cli?.version || null,
    tools: {
      djxl: resolveTool('djxl'),
      cjxl: resolveTool('cjxl'),
    },
  }
}

// ------------------------------------------------------------------ helpers

function safeName(raw) {
  let name = raw || 'book.epubz'
  try {
    name = decodeURIComponent(name)
  } catch {
    // keep as-is
  }
  name = path.basename(name.replace(/\\/g, '/'))
  name = name.replace(/[^\w.\- ()[\]]+/g, '_').slice(0, 180)
  return name || 'book.epubz'
}

function kindOf(name) {
  const ext = path.extname(name).toLowerCase()
  if (ext === '.epubz') return 'epubz'
  if (ext === '.epub' || ext === '.zip') return 'epub'
  return null
}

function removeUpload(id) {
  const upload = uploads.get(id)
  if (!upload) return
  uploads.delete(id)
  fsp.rm(upload.path, { force: true }).catch(() => {})
}

function clampInt(value, min, max, fallback) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.round(n)))
}

function optionsFromBody(body) {
  const image = ['png', 'jpeg', 'keep'].includes(body?.image) ? body.image : 'png'
  return {
    jxl: Boolean(body?.jxl),
    jxlQuality:
      body?.jxl && body?.jxlQuality != null
        ? clampInt(body.jxlQuality, 1, 100, 90)
        : null,
    image,
    jpegQuality: clampInt(body?.jpegQuality, 1, 100, 92),
    level: clampInt(body?.level, 0, 9, 9),
    verify: Boolean(body?.verify),
  }
}

function buildArgs(op, input, output, options) {
  if (op === 'pack') {
    const args = ['pack', input, output, `--level=${options.level}`]
    if (options.jxl) {
      args.push('--jxl')
      if (options.jxlQuality != null) args.push(`--jxl-quality=${options.jxlQuality}`)
    }
    if (options.verify) args.push('--verify')
    return args
  }
  const args = ['epub', input, output]
  if (options.image === 'keep') {
    args.push('--keep-jxl')
  } else {
    args.push(`--image=${options.image}`)
    if (options.image === 'jpeg') args.push(`--jpeg-quality=${options.jpegQuality}`)
  }
  return args
}

function outputName(inputName, op) {
  const base =
    inputName
      .replace(/\.(epubz|epub|zip)$/i, '')
      .replace(/[^\w.\- ]+/g, '_')
      .slice(0, 100) || 'book'
  return `${base}${op === 'pack' ? '.epubz' : '.epub'}`
}

function warningsFrom(stderr) {
  return (stderr || '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('warning:'))
    .map((line) => line.replace(/^warning:\s*/, ''))
}

function sha256(file) {
  return new Promise((resolve) => {
    const hash = createHash('sha256')
    const stream = fs.createReadStream(file)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('end', () => resolve(hash.digest('hex')))
    stream.on('error', () => resolve(null))
  })
}

function errorDetail(result) {
  const text = (result.stderr || result.stdout || '').trim()
  return text.split('\n').slice(-12).join('\n') || `exit code ${result.code}`
}

// ------------------------------------------------------------------ API

app.get('/api/health', async (_req, res) => {
  res.set('Cache-Control', 'no-store')
  res.json(await health())
})

app.post(
  '/api/upload',
  express.raw({ type: 'application/octet-stream', limit: MAX_UPLOAD }),
  async (req, res) => {
    try {
      const name = safeName(req.get('x-filename'))
      const kind = kindOf(name)
      if (!kind) {
        return res.status(400).json({
          error: 'Unsupported file type',
          detail: 'Choose an .epub (or .zip) to pack, or an .epubz to convert.',
        })
      }
      if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
        return res.status(400).json({ error: 'Empty upload' })
      }
      const id = randomUUID()
      const file = path.join(UPLOAD_DIR, `${id}${path.extname(name).toLowerCase()}`)
      await fsp.writeFile(file, req.body)
      uploads.set(id, { id, name, kind, path: file, size: req.body.length, created: Date.now() })
      res.json({ id, name, size: req.body.length, kind })
    } catch (error) {
      res.status(500).json({ error: 'Upload failed', detail: error.message })
    }
  },
)

app.post('/api/inspect', express.json({ limit: '1mb' }), async (req, res) => {
  const upload = uploads.get(req.body?.uploadId)
  if (!upload) return res.status(404).json({ error: 'Upload not found or expired' })
  if (upload.kind !== 'epubz') {
    return res.status(400).json({ error: 'Metadata inspection is only available for .epubz files' })
  }
  const result = await runCli(['info', upload.path, '--json'], 120_000)
  let info = null
  try {
    info = JSON.parse(result.stdout.trim())
  } catch {
    // fall through to the error below
  }
  if (!info) {
    return res.status(422).json({
      error: 'Could not read epubz metadata',
      detail: errorDetail(result),
    })
  }
  res.json(info)
})

app.post('/api/convert', express.json({ limit: '1mb' }), async (req, res) => {
  try {
    const upload = uploads.get(req.body?.uploadId)
    if (!upload) return res.status(404).json({ error: 'Upload not found or expired' })
    const options = optionsFromBody(req.body)
    const op = upload.kind === 'epubz' ? 'epub' : 'pack'
    const jobId = randomUUID()
    const filename = outputName(upload.name, op)
    const output = path.join(JOB_DIR, `${jobId}-${filename}`)

    const result = await runCli(buildArgs(op, upload.path, output, options))
    if (result.code !== 0) {
      await fsp.rm(output, { force: true }).catch(() => {})
      return res.status(422).json({
        error: 'Conversion failed',
        detail: errorDetail(result),
      })
    }

    let size = 0
    try {
      size = (await fsp.stat(output)).size
    } catch {
      return res.status(500).json({ error: 'Converter produced no output', detail: errorDetail(result) })
    }
    const checksum = await sha256(output)
    jobs.set(jobId, { id: jobId, name: filename, path: output, created: Date.now() })
    res.json({
      downloadId: jobId,
      filename,
      size,
      sha256: checksum,
      warnings: warningsFrom(result.stderr),
    })
  } catch (error) {
    res.status(500).json({ error: 'Conversion failed', detail: error.message })
  }
})

app.get('/api/download/:id', (req, res) => {
  const job = jobs.get(req.params.id)
  if (!job || !fs.existsSync(job.path)) {
    return res.status(404).json({ error: 'Download not found or expired' })
  }
  const stat = fs.statSync(job.path)
  res.setHeader('Content-Type', 'application/octet-stream')
  res.setHeader('Content-Length', stat.size)
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="${job.name.replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(job.name)}`,
  )
  fs.createReadStream(job.path).pipe(res)
})

// ------------------------------------------------------------------ static app

if (fs.existsSync(DIST_DIR)) {
  app.use(express.static(DIST_DIR))
  app.use((req, res, next) => {
    if (req.method === 'GET' && !req.path.startsWith('/api/')) {
      return res.sendFile(path.join(DIST_DIR, 'index.html'))
    }
    next()
  })
} else if (!process.env.EPUBZ_WEB_DEV) {
  app.get('/', (_req, res) => {
    res
      .status(503)
      .type('text/plain')
      .send('epubz-web is not built yet. Run `pnpm build`, or use `pnpm dev` for development.')
  })
}

app.use((err, _req, res, _next) => {
  if (res.headersSent) return
  const tooLarge = err?.type === 'entity.too.large'
  res.status(tooLarge ? 413 : 500).json({
    error: tooLarge ? 'File is too large' : 'Server error',
    detail: tooLarge ? `The upload limit is ${Math.round(MAX_UPLOAD / 1024 / 1024)} MB.` : err?.message,
  })
})

// ------------------------------------------------------------------ housekeeping

async function cleanup() {
  const now = Date.now()
  for (const upload of [...uploads.values()]) {
    if (now - upload.created > MAX_AGE_MS) removeUpload(upload.id)
  }
  for (const job of [...jobs.values()]) {
    if (now - job.created > MAX_AGE_MS) {
      jobs.delete(job.id)
      await fsp.rm(job.path, { force: true }).catch(() => {})
    }
  }
}
setInterval(cleanup, 10 * 60 * 1000).unref()
cleanup().catch(() => {})

const server = app.listen(PORT, HOST, () => {
  console.log(`epubz-web server: http://${HOST}:${PORT}`)
  console.log(`CLI: ${cli ? [cli.command, ...cli.prefix].join(' ') : 'not found'}`)
})

process.on('SIGINT', () => server.close(() => process.exit(0)))
process.on('SIGTERM', () => server.close(() => process.exit(0)))
