import SevenZip from '7z-wasm'
import type { SevenZipModule } from '7z-wasm'
import sevenZipWasm from '7z-wasm/7zz.wasm?url'

export interface ListingEntry {
  name: string
  method: string
  block: number
}

export interface Listing {
  solid: boolean
  entries: ListingEntry[]
}

let counter = 0

function nextRoot(): string {
  counter += 1
  return `/epubz-w${counter}`
}

function ensureDir(module: SevenZipModule, dir: string) {
  if (dir === '/' || dir === '') return
  const parts = dir.split('/').filter(Boolean)
  let current = ''
  for (const part of parts) {
    current += '/' + part
    try {
      module.FS.mkdir(current)
    } catch {
      // exists
    }
  }
}

function walk(module: SevenZipModule, dir: string, prefix: string, out: Map<string, Uint8Array>) {
  for (const name of module.FS.readdir(dir)) {
    if (name === '.' || name === '..') continue
    const full = `${dir}/${name}`
    const rel = prefix ? `${prefix}/${name}` : name
    const stat = module.FS.stat(full)
    if (module.FS.isDir(stat.mode)) {
      walk(module, full, rel, out)
    } else {
      out.set(rel.replace(/\\/g, '/'), module.FS.readFile(full))
    }
  }
}

function exitCode(value: unknown): number {
  if (typeof value === 'number') return value
  if (value && typeof value === 'object' && 'status' in value) {
    const status = (value as { status?: number }).status
    return typeof status === 'number' ? status : 1
  }
  return 1
}

function makeModule(): Promise<{ module: SevenZipModule; log: string[] }> {
  return new Promise((resolve, reject) => {
    const log: string[] = []
    SevenZip({
      noExitRuntime: true,
      locateFile: () => sevenZipWasm,
      print: (line: string) => {
        if (log.length < 4000) log.push(line)
      },
      printErr: (line: string) => {
        if (log.length < 4000) log.push(line)
      },
    })
      .then((module) => resolve({ module, log }))
      .catch(reject)
  })
}

function call(module: SevenZipModule, args: string[]) {
  try {
    return exitCode(module.callMain(args))
  } catch (error) {
    return exitCode(error)
  }
}

function parseListing(lines: string[]): Listing {
  const entries: ListingEntry[] = []
  let solid = false
  let current: Partial<ListingEntry> | null = null
  for (const raw of lines) {
    const line = raw.trimEnd()
    if (line.startsWith('Solid = ')) {
      solid = line.slice('Solid = '.length).trim().startsWith('+')
      continue
    }
    if (line.startsWith('Path = ')) {
      if (current?.block != null && current.name) {
        entries.push({ name: current.name, method: current.method || '', block: current.block })
      }
      current = { name: line.slice('Path = '.length) }
      continue
    }
    if (!current) continue
    if (line.startsWith('Method = ')) {
      current.method = line.slice('Method = '.length)
    } else if (line.startsWith('Block = ')) {
      const block = Number(line.slice('Block = '.length))
      if (Number.isFinite(block)) current.block = block
    }
  }
  if (current?.block != null && current.name) {
    entries.push({ name: current.name, method: current.method || '', block: current.block })
  }
  return { solid, entries }
}

/** Extracts a 7z archive into a Map of relative path → bytes, plus its listing. */
export async function extractSevenZ(archive: Uint8Array): Promise<{ entries: Map<string, Uint8Array>; listing: Listing }> {
  const { module, log } = await makeModule()
  const root = nextRoot()
  ensureDir(module, root)
  const archivePath = `${root}/input.7z`
  module.FS.writeFile(archivePath, archive)
  const outDir = `${root}/out`
  ensureDir(module, outDir)
  const code = call(module, ['x', archivePath, `-o${outDir}`, '-y', '-bd'])
  if (code !== 0) {
    throw new Error(`7z could not extract the archive (code ${code}). ${log.slice(-4).join(' ')}`)
  }
  const entries = new Map<string, Uint8Array>()
  walk(module, outDir, '', entries)
  log.length = 0
  call(module, ['l', '-slt', archivePath])
  return { entries, listing: parseListing(log) }
}

/**
 * Creates a spec-compliant epubz: `mimetype` is stored first, everything else is LZMA2
 * and non-solid. 7z-wasm keeps insertion order, so the two-step append preserves the
 * mimetype-first rule.
 */
export async function createSevenZ(entries: Map<string, Uint8Array>, level = 9): Promise<Uint8Array> {
  const { module, log } = await makeModule()
  const root = nextRoot()
  ensureDir(module, root)
  const mimetype = entries.get('mimetype') ?? new TextEncoder().encode('application/epub+zip')
  const sourceDir = `${root}/src`
  ensureDir(module, sourceDir)
  module.FS.writeFile(`${sourceDir}/mimetype`, mimetype)
  module.FS.chdir(sourceDir)
  const archivePath = `${root}/out.7z`
  let code = call(module, ['a', archivePath, 'mimetype', '-m0=Copy', '-y', '-bd'])
  if (code !== 0) throw new Error(`7z could not start the archive (code ${code})`)

  const names: string[] = []
  for (const name of entries.keys()) {
    if (name === 'mimetype') continue
    if (!isSafeName(name)) throw new Error(`Unsafe entry name: ${name}`)
    const full = `${sourceDir}/${name}`
    ensureDir(module, full.slice(0, full.lastIndexOf('/')))
    module.FS.writeFile(full, entries.get(name)!)
    names.push(name)
  }
  if (names.length > 0) {
    code = call(module, ['a', archivePath, ...names, '-m0=lzma2', `-mx=${Math.max(0, Math.min(9, level))}`, '-ms=off', '-y', '-bd'])
    if (code !== 0) {
      throw new Error(`7z could not pack the book (code ${code}). ${log.slice(-4).join(' ')}`)
    }
  }
  return module.FS.readFile(archivePath)
}

export function isSafeName(name: string): boolean {
  if (!name || name.startsWith('/') || name.includes('\\')) return false
  return name.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
}
