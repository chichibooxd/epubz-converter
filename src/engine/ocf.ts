export interface ManifestItem {
  id: string
  href: string
  path: string | null
  mediaType: string
  properties: string
}

export interface PackageDocument {
  path: string
  version: string
  items: ManifestItem[]
  spine: string[]
  metadata: Map<string, string[]>
  coverPath: string | null
}

export interface Ocf {
  opfPath: string
  opf: PackageDocument
}

const CONTAINER_PATH = 'META-INF/container.xml'
const MAX_XML = 8 * 1024 * 1024

export function normalizeName(name: string): string {
  let value = name.replace(/\\/g, '/')
  while (value.startsWith('./')) value = value.slice(2)
  return value.replace(/\/{2,}/g, '/')
}

export function dirName(path: string): string {
  const index = path.lastIndexOf('/')
  return index < 0 ? '' : path.slice(0, index)
}

export function baseName(path: string): string {
  const index = path.lastIndexOf('/')
  return index < 0 ? path : path.slice(index + 1)
}

export function extension(path: string): string {
  const base = baseName(path)
  const index = base.lastIndexOf('.')
  return index < 0 ? '' : base.slice(index)
}

export function replaceExtension(path: string, newExtension: string): string {
  const dir = dirName(path)
  let base = baseName(path)
  const index = base.lastIndexOf('.')
  if (index >= 0) base = base.slice(0, index)
  return dir ? `${dir}/${base}${newExtension}` : `${base}${newExtension}`
}

export function isSafePath(path: string): boolean {
  const value = normalizeName(path)
  if (!value || value.startsWith('/') || value.endsWith('/')) return false
  return value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
}

export function resolveReference(containingFileDir: string, reference: string): string | null {
  let ref = reference.trim()
  if (!ref) return null
  const lower = ref.toLowerCase()
  if (
    lower.startsWith('#') ||
    lower.startsWith('data:') ||
    lower.startsWith('javascript:') ||
    lower.startsWith('mailto:') ||
    lower.startsWith('tel:') ||
    lower.startsWith('file:') ||
    lower.startsWith('http:') ||
    lower.startsWith('https:')
  ) {
    return null
  }
  const cut = Math.min(...[ref.indexOf('?'), ref.indexOf('#')].filter((index) => index >= 0), Infinity)
  if (Number.isFinite(cut)) ref = ref.slice(0, cut)
  if (!ref) return null
  try {
    ref = decodeURIComponent(ref)
  } catch {
    // keep as-is
  }
  const path = ref.startsWith('/') ? ref.slice(1) : containingFileDir ? `${containingFileDir}/${ref}` : ref
  return normalizeRelative(path)
}

function normalizeRelative(path: string): string | null {
  const stack: string[] = []
  for (const part of normalizeName(path).split('/')) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (stack.length === 0) return null
      stack.pop()
    } else {
      stack.push(part)
    }
  }
  return stack.join('/')
}

export function parseOcf(entries: Map<string, Uint8Array>): Ocf {
  const container = entries.get(CONTAINER_PATH)
  if (!container) throw new Error(`Missing ${CONTAINER_PATH}`)
  const containerDoc = parseXml(container, CONTAINER_PATH)
  const rootfiles = [...containerDoc.getElementsByTagName('*')].filter((element) => element.localName === 'rootfile')
  const fullPath = rootfiles[0]?.getAttribute('full-path') || ''
  if (!fullPath) throw new Error('container.xml does not declare a rootfile')
  const opfPath = normalizeName(fullPath)
  if (!isSafePath(opfPath)) throw new Error(`Unsafe rootfile path: ${opfPath}`)
  const opfBytes = entries.get(opfPath)
  if (!opfBytes) throw new Error(`Rootfile not found: ${opfPath}`)
  return { opfPath, opf: parseOpf(opfBytes, opfPath) }
}

function parseXml(bytes: Uint8Array, source: string): Document {
  if (bytes.length > MAX_XML) throw new Error(`${source} is too large`)
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  const doc = new DOMParser().parseFromString(text, 'application/xml')
  if (doc.getElementsByTagName('parsererror').length > 0) {
    throw new Error(`Cannot parse XML: ${source}`)
  }
  return doc
}

function parseOpf(bytes: Uint8Array, opfPath: string): PackageDocument {
  const doc = parseXml(bytes, opfPath)
  const root = doc.documentElement
  if (!root) throw new Error(`Empty OPF document: ${opfPath}`)
  const version = root.getAttribute('version') || '2.0'
  const opfDir = dirName(opfPath)
  const items: ManifestItem[] = []
  for (const element of elements(doc, 'item')) {
    const href = element.getAttribute('href') || ''
    const resolved = resolveReference(opfDir, href)
    const path = resolved && isSafePath(resolved) ? resolved : null
    const mediaType = element.getAttribute('media-type') || (path ? mediaTypeForExtension(path) : '')
    items.push({
      id: element.getAttribute('id') || '',
      href,
      path,
      mediaType,
      properties: element.getAttribute('properties') || '',
    })
  }
  const spine: string[] = []
  for (const element of elements(doc, 'itemref')) {
    const idref = element.getAttribute('idref')
    if (idref) spine.push(idref)
  }
  const metadata = new Map<string, string[]>()
  let coverId = ''
  for (const element of elements(doc, 'metadata')) {
    for (const child of [...element.children]) {
      const tag = (child.localName || child.tagName).toLowerCase()
      if (tag === 'meta') {
        const name = child.getAttribute('name') || ''
        const property = child.getAttribute('property') || ''
        const content = child.getAttribute('content') || child.textContent?.trim() || ''
        if (name.toLowerCase() === 'cover' && content) coverId = content
        if (content && name) add(metadata, name, content)
        if (content && property) add(metadata, property, content)
      } else {
        const text = child.textContent?.trim() || ''
        if (text) add(metadata, tag, text)
      }
    }
  }
  const coverPath = findCover(items, coverId, doc, opfPath)
  return { path: opfPath, version, items, spine, metadata, coverPath }
}

function elements(doc: Document, localName: string): Element[] {
  return [...doc.getElementsByTagName('*')].filter((element) => (element.localName || element.tagName).toLowerCase() === localName)
}

function add(map: Map<string, string[]>, key: string, value: string) {
  const normalized = key.toLowerCase()
  const list = map.get(normalized) || []
  list.push(value)
  map.set(normalized, list)
}

function findCover(items: ManifestItem[], coverId: string, doc: Document, opfPath: string): string | null {
  for (const item of items) {
    if (item.properties.split(/\s+/).some((token) => token.toLowerCase() === 'cover-image') && item.path) return item.path
  }
  if (coverId) {
    const item = items.find((candidate) => candidate.id === coverId)
    if (item?.path) return item.path
  }
  for (const item of items) {
    if (item.id.toLowerCase().includes('cover') && isImageItem(item) && item.path) return item.path
  }
  for (const reference of elements(doc, 'reference')) {
    if ((reference.getAttribute('type') || '').toLowerCase() === 'cover') {
      const resolved = resolveReference(dirName(opfPath), reference.getAttribute('href') || '')
      const item = items.find((candidate) => candidate.path === resolved)
      if (item?.path) return item.path
    }
  }
  return null
}

export function isImageItem(item: ManifestItem): boolean {
  return item.mediaType.startsWith('image/') || mediaTypeForExtension(item.href).startsWith('image/')
}

export function mediaTypeForExtension(path: string): string {
  switch (extension(path).toLowerCase()) {
    case '.png':
      return 'image/png'
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg'
    case '.gif':
      return 'image/gif'
    case '.webp':
      return 'image/webp'
    case '.jxl':
      return 'image/jxl'
    case '.svg':
      return 'image/svg+xml'
    case '.xhtml':
      return 'application/xhtml+xml'
    case '.html':
      return 'text/html'
    case '.css':
      return 'text/css'
    case '.opf':
      return 'application/oebps-package+xml'
    default:
      return ''
  }
}

export function first(metadata: Map<string, string[]>, key: string): string {
  return metadata.get(key.toLowerCase())?.[0] || ''
}

export function textFor(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return null
  }
}
