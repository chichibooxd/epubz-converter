import { unzipSync, zipSync, type ZipOptions } from 'fflate'

export function readZip(bytes: Uint8Array): Map<string, Uint8Array> {
  const files = unzipSync(bytes)
  const entries = new Map<string, Uint8Array>()
  for (const [name, data] of Object.entries(files)) {
    if (name.endsWith('/')) continue
    entries.set(name, data)
  }
  return entries
}

export function writeZip(entries: Map<string, Uint8Array>): Uint8Array {
  const ordered: Record<string, [Uint8Array, ZipOptions]> = {}
  ordered['mimetype'] = [entries.get('mimetype') ?? new TextEncoder().encode('application/epub+zip'), { level: 0 }]
  for (const [name, data] of entries) {
    if (name === 'mimetype') continue
    ordered[name] = [data, { level: 6 }]
  }
  return zipSync(ordered)
}
