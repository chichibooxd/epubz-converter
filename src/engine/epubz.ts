import type { ConvertOptions, EpubzInfo } from '../types'
import { encodeJxlImage, encodeRaster, decodeImage, decodeRaster, imageMimeForExtension, isJxlBytes } from './image'
import { baseName, dirName, first, isSafePath, mediaTypeForExtension, parseOcf, replaceExtension, textFor, type Ocf } from './ocf'
import { rewriteCss, rewriteMarkup, rewriteOpf, type Renames } from './rewrite'
import { createSevenZ, extractSevenZ } from './sevenzip'
import { readZip, writeZip } from './zip'

export type Progress = (stage: string, detail?: string) => void

export interface BrowserConversion {
  blob: Blob
  filename: string
  size: number
  sha256: string | null
  warnings: string[]
}

const TEXT_EXTENSIONS = ['.xhtml', '.html', '.htm', '.svg', '.xml', '.opf', '.ncx', '.css', '.smil']
const MIMETYPE = 'application/epub+zip'

export function kindOfName(name: string): 'epub' | 'epubz' | null {
  const lower = name.toLowerCase()
  if (lower.endsWith('.epubz')) return 'epubz'
  if (lower.endsWith('.epub') || lower.endsWith('.zip')) return 'epub'
  return null
}

export function isTextName(name: string): boolean {
  const lower = name.toLowerCase()
  return TEXT_EXTENSIONS.some((suffix) => lower.endsWith(suffix))
}

export async function inspectEpubz(bytes: Uint8Array, name: string): Promise<EpubzInfo> {
  const errors: string[] = []
  const warnings: string[] = []
  let entries: Map<string, Uint8Array>
  let listing
  try {
    const extracted = await extractSevenZ(bytes)
    entries = extracted.entries
    listing = extracted.listing
  } catch (error) {
    return {
      valid: false,
      file: name,
      size: bytes.length,
      errors: [error instanceof Error ? error.message : String(error)],
      warnings,
    }
  }

  const mimetype = entries.get('mimetype')
  const mimetypeText = mimetype ? new TextDecoder('ascii').decode(mimetype).trim() : ''
  if (!mimetype) {
    errors.push("Missing 'mimetype' entry")
  } else if (mimetypeText !== MIMETYPE) {
    errors.push(`Invalid mimetype entry: '${mimetypeText}'`)
  }
  if (entries.has('META-INF/encryption.xml')) {
    errors.push('META-INF/encryption.xml is present; encrypted/DRM publications are not supported')
  }
  const ordered = listing?.entries.filter((entry) => !entry.name.startsWith('/'))
  if (ordered && ordered.length > 0) {
    if (ordered[0].name.replace(/^\/+/, '') !== 'mimetype') {
      warnings.push(`The first archive entry is '${ordered[0].name}', not 'mimetype'`)
    }
    const mimetypeEntry = ordered.find((entry) => entry.name.replace(/^\/+/, '') === 'mimetype')
    if (mimetypeEntry && !/copy/i.test(mimetypeEntry.method)) {
      warnings.push(`'mimetype' is compressed (${mimetypeEntry.method}); readers still open it by name`)
    }
    if (listing?.solid) warnings.push('The 7z archive is solid; random access may be slow')
  }

  let ocf: Ocf | null = null
  try {
    ocf = parseOcf(entries)
  } catch (error) {
    errors.push(error instanceof Error ? error.message : String(error))
  }

  let images = 0
  let jxl = 0
  for (const [entryName] of entries) {
    const mediaType = ocf ? ocf.opf.items.find((item) => item.path === entryName)?.mediaType || '' : ''
    const effective = mediaType || mediaTypeForExtension(entryName)
    if (effective.startsWith('image/')) {
      images += 1
      if (effective === 'image/jxl' || entryName.toLowerCase().endsWith('.jxl')) jxl += 1
    }
  }
  if (jxl > 0) warnings.push(`${jxl} JPEG XL image(s) found`)

  const total = [...entries.values()].reduce((sum, data) => sum + data.length, 0)
  const metadata = ocf?.opf.metadata
  return {
    valid: errors.length === 0,
    file: name,
    size: bytes.length,
    uncompressedSize: total,
    ratio: total > 0 ? bytes.length / total : null,
    files: entries.size,
    directories: 0,
    epubVersion: ocf?.opf.version || '',
    opf: ocf?.opfPath || '',
    title: metadata ? first(metadata, 'title') : '',
    creators: metadata ? metadata.get('creator') || [] : [],
    language: metadata ? first(metadata, 'language') : '',
    identifier: metadata ? first(metadata, 'identifier') : '',
    publisher: metadata ? first(metadata, 'publisher') : '',
    cover: ocf?.opf.coverPath || '',
    images,
    jxlImages: jxl,
    drm: entries.has('META-INF/encryption.xml'),
    errors,
    warnings,
  }
}

export async function convertInBrowser(file: File, options: ConvertOptions, progress: Progress): Promise<BrowserConversion> {
  const bytes = new Uint8Array(await file.arrayBuffer())
  const kind = kindOfName(file.name) ?? (bytes[0] === 0x37 && bytes[1] === 0x7a ? 'epubz' : 'epub')
  const warnings: string[] = []
  let output: Uint8Array
  let outputName: string
  if (kind === 'epubz') {
    progress('Opening archive', file.name)
    const { entries, listing } = await extractSevenZ(bytes)
    output = await epubFromEntries(entries, options, progress, warnings, listing)
    outputName = `${stripExtension(file.name)}.epub`
  } else {
    progress('Reading EPUB', file.name)
    let entries: Map<string, Uint8Array>
    try {
      entries = readZip(bytes)
    } catch (error) {
      throw new Error(`This does not look like a valid EPUB/ZIP file: ${error instanceof Error ? error.message : error}`)
    }
    if (!entries.has('mimetype')) {
      entries.set('mimetype', new TextEncoder().encode(MIMETYPE))
    }
    output = await epubzFromEntries(entries, options, progress, warnings)
    outputName = `${stripExtension(file.name)}.epubz`
  }
  const sha256 = await sha256Hex(output)
  return {
    blob: new Blob([toArrayBuffer(output)], { type: kind === 'epubz' ? 'application/epub+zip' : 'application/x-epubz' }),
    filename: outputName,
    size: output.length,
    sha256,
    warnings,
  }
}

async function epubFromEntries(
  entries: Map<string, Uint8Array>,
  options: ConvertOptions,
  progress: Progress,
  warnings: string[],
  listing?: { solid: boolean; entries: { name: string; method: string }[] },
): Promise<Uint8Array> {
  if (listing?.solid) warnings.push('The source archive is solid; extraction may be slower')
  const ocf = parseOcf(entries)
  const declared = new Map<string, string>()
  for (const item of ocf.opf.items) {
    if (item.path) declared.set(item.path, item.mediaType)
  }
  const renames: Renames = new Map()
  const mediaTypes = new Map<string, string>()
  const transcoded = new Set<string>()
  const existing = new Set(entries.keys())
  const planned = new Set<string>()
  let remainingJxl = 0
  const jxlNames = [...entries.keys()].filter((name) => {
    const mediaType = declared.get(name) || mediaTypeForExtension(name)
    return mediaType === 'image/jxl' || name.toLowerCase().endsWith('.jxl')
  })
  progress('Planning images', `${jxlNames.length} JPEG XL image(s)`)
  if (options.image !== 'keep') {
    for (const name of jxlNames) {
      const data = entries.get(name)!
      if (!isJxlBytes(data)) {
        warnings.push(`${name}: declared as JPEG XL but the data is not JPEG XL; left unchanged`)
        remainingJxl += 1
        continue
      }
      const suffix = options.image === 'jpeg' ? '.jpg' : '.png'
      const newName = uniqueName(name, suffix, existing, planned)
      planned.add(newName)
      renames.set(name, newName)
      transcoded.add(name)
      mediaTypes.set(name, options.image === 'jpeg' ? 'image/jpeg' : 'image/png')
    }
  } else {
    remainingJxl = jxlNames.length
  }
  if (remainingJxl > 0) {
    warnings.push(`${remainingJxl} JPEG XL image(s) were not transcoded`)
  }

  const output = new Map<string, Uint8Array>()
  output.set('mimetype', new TextEncoder().encode(MIMETYPE))
  let index = 0
  for (const [name, data] of entries) {
    if (name === 'mimetype') continue
    if (!isSafePath(name)) throw new Error(`Unsafe entry name: ${name}`)
    index += 1
    if (transcoded.has(name)) {
      progress('Converting image', `${index}/${entries.size} · ${name}`)
      const image = await decodeImage(data, 'image/jxl')
      output.set(renames.get(name)!, await encodeRaster(image, options.image === 'jpeg' ? 'jpeg' : 'png', options.jpegQuality))
      continue
    }
    if (renames.size > 0 && isTextName(name)) {
      const text = textFor(data)
      if (text != null) {
        const rewritten =
          name === ocf.opfPath
            ? rewriteOpf(text, name, renames, mediaTypes)
            : name.toLowerCase().endsWith('.css')
              ? rewriteCss(text, name, renames)
              : rewriteMarkup(text, name, renames)
        output.set(name, new TextEncoder().encode(rewritten))
        continue
      }
    }
    output.set(name, data)
  }
  if (output.size === 1) throw new Error('The publication is empty')
  progress('Writing EPUB', `${output.size} files`)
  return writeZip(output)
}

async function epubzFromEntries(
  entries: Map<string, Uint8Array>,
  options: ConvertOptions,
  progress: Progress,
  warnings: string[],
): Promise<Uint8Array> {
  const ocf = parseOcf(entries)
  const declared = new Map<string, string>()
  for (const item of ocf.opf.items) {
    if (item.path) declared.set(item.path, item.mediaType)
  }
  const renames: Renames = new Map()
  const mediaTypes = new Map<string, string>()
  const transcoded = new Set<string>()
  const existing = new Set(entries.keys())
  const planned = new Set<string>()
  const rasterNames = options.jxl
    ? [...entries.keys()].filter((name) => {
        const mediaType = declared.get(name) || mediaTypeForExtension(name)
        const lower = name.toLowerCase()
        return mediaType === 'image/png' || mediaType === 'image/jpeg' || lower.endsWith('.png') || lower.endsWith('.jpg') || lower.endsWith('.jpeg')
      })
    : []
  if (options.jxl && rasterNames.length === 0) {
    warnings.push('No PNG/JPEG images were found to convert to JPEG XL')
  }
  let index = 0
  for (const name of rasterNames) {
    index += 1
    progress('Encoding JPEG XL', `${index}/${rasterNames.length} · ${name}`)
    const data = entries.get(name)!
    const mime = imageMimeForExtension(name)
    const image = await decodeRaster(data, mime)
    const jxl = await encodeJxlImage(image, {
      lossless: options.jxlQuality == null,
      quality: options.jxlQuality ?? 90,
      effort: 7,
    })
    const newName = uniqueName(name, '.jxl', existing, planned)
    planned.add(newName)
    renames.set(name, newName)
    transcoded.add(name)
    mediaTypes.set(name, 'image/jxl')
    entries.set(name, jxl)
  }
  const output = new Map<string, Uint8Array>()
  output.set('mimetype', new TextEncoder().encode(MIMETYPE))
  for (const [name, data] of entries) {
    if (name === 'mimetype') continue
    if (!isSafePath(name)) throw new Error(`Unsafe entry name: ${name}`)
    const targetName = renames.get(name) ?? name
    if (transcoded.has(name)) {
      output.set(targetName, data)
      continue
    }
    if (renames.size > 0 && isTextName(name)) {
      const text = textFor(data)
      if (text != null) {
        const rewritten =
          name === ocf.opfPath
            ? rewriteOpf(text, name, renames, mediaTypes)
            : name.toLowerCase().endsWith('.css')
              ? rewriteCss(text, name, renames)
              : rewriteMarkup(text, name, renames)
        output.set(targetName, new TextEncoder().encode(rewritten))
        continue
      }
    }
    output.set(targetName, data)
  }
  progress('Packing 7z archive', `${output.size} files · LZMA2 level ${options.level}`)
  const archive = await createSevenZ(output, options.level)
  if (options.verify) {
    progress('Verifying archive')
    const check = await extractSevenZ(archive)
    const mimetype = check.entries.get('mimetype')
    if (!mimetype || new TextDecoder().decode(mimetype).trim() !== MIMETYPE) {
      throw new Error('Verification failed: archive has no valid mimetype entry')
    }
    parseOcf(check.entries)
    if (check.listing.entries[0]?.name.replace(/^\/+/, '') !== 'mimetype') {
      warnings.push('Verification warning: the mimetype entry is not first')
    }
  }
  return archive
}

function uniqueName(oldName: string, newExtension: string, existing: Set<string>, planned: Set<string>): string {
  let candidate = replaceExtension(oldName, newExtension)
  if (candidate === oldName) return candidate
  if (!existing.has(candidate) && !planned.has(candidate)) return candidate
  const dir = dirName(oldName)
  let base = baseName(oldName)
  const dot = base.lastIndexOf('.')
  if (dot > 0) base = base.slice(0, dot)
  for (let counter = 1; counter < 10_000; counter += 1) {
    const name = `${base}-${counter}${newExtension}`
    const path = dir ? `${dir}/${name}` : name
    if (!existing.has(path) && !planned.has(path)) return path
  }
  throw new Error(`Cannot find a free name for ${oldName}`)
}

function stripExtension(name: string): string {
  return name.replace(/\.(epubz|epub|zip)$/i, '').replace(/[^\w.\- ]+/g, '_').slice(0, 100) || 'book'
}

async function sha256Hex(bytes: Uint8Array): Promise<string | null> {
  if (!globalThis.crypto?.subtle) return null
  const digest = await crypto.subtle.digest('SHA-256', toArrayBuffer(bytes))
  return [...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, '0')).join('')
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return copy.buffer
}
