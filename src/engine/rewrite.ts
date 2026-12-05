import { baseName, dirName, resolveReference } from './ocf'

const ATTR = /(\s(?:[a-z0-9_.-]+:)?(?:href|src|poster)\s*=\s*)("([^"]*)"|'([^']*)')/gi
const SRCSET = /(\ssrcset\s*=\s*)("([^"]*)"|'([^']*)')/gi
const STYLE = /(\sstyle\s*=\s*)("([^"]*)"|'([^']*)')/gi
const CSS_URL = /url\(\s*(?:'([^']*)'|"([^"]*)"|([^)'"]*?))\s*\)/gi

export type Renames = Map<string, string>

export function rewriteReference(reference: string, containerPath: string, renames: Renames): string {
  if (!reference || renames.size === 0) return reference
  const value = reference.trim()
  const lower = value.toLowerCase()
  if (
    lower.startsWith('#') ||
    lower.startsWith('data:') ||
    lower.startsWith('javascript:') ||
    lower.startsWith('mailto:') ||
    lower.startsWith('tel:') ||
    lower.startsWith('http:') ||
    lower.startsWith('https:')
  ) {
    return reference
  }
  const suffixIndex = firstIndex(value, '?', '#')
  const suffix = suffixIndex < 0 ? '' : value.slice(suffixIndex)
  const pathPart = suffixIndex < 0 ? value : value.slice(0, suffixIndex)
  if (!pathPart) return reference
  const resolved = resolveReference(dirName(containerPath), pathPart)
  if (!resolved) return reference
  const renamed = renames.get(resolved)
  if (!renamed) return reference
  const newSegment = baseName(renamed)
  const slash = pathPart.lastIndexOf('/')
  const rewritten = (slash < 0 ? '' : pathPart.slice(0, slash + 1)) + newSegment
  const leading = reference.length - reference.trimStart().length
  return reference.slice(0, leading) + rewritten + suffix
}

export function rewriteCss(css: string, containerPath: string, renames: Renames): string {
  if (!css || renames.size === 0) return css
  return css.replace(CSS_URL, (match, single: string | undefined, double: string | undefined, bare: string | undefined) => {
    const value = single ?? double ?? bare ?? ''
    const quote = single != null ? "'" : double != null ? '"' : ''
    const rewritten = rewriteReference(value, containerPath, renames)
    if (rewritten === value) return match
    return `url(${quote}${rewritten}${quote})`
  })
}

export function rewriteMarkup(text: string, containerPath: string, renames: Renames): string {
  if (!text || renames.size === 0) return text
  let output = ''
  let index = 0
  while (index < text.length) {
    const lt = text.indexOf('<', index)
    if (lt < 0) {
      output += text.slice(index)
      break
    }
    output += text.slice(index, lt)
    const gt = findTagEnd(text, lt)
    if (gt < 0) {
      output += text.slice(lt)
      break
    }
    output += rewriteTag(text.slice(lt, gt + 1), containerPath, renames)
    index = gt + 1
  }
  return output
}

function rewriteTag(tag: string, containerPath: string, renames: Renames): string {
  if (tag.startsWith('<!--') || tag.startsWith('<![CDATA[')) return tag
  let result = tag
  result = rewriteAttribute(result, ATTR, containerPath, renames)
  result = rewriteAttribute(result, SRCSET, containerPath, renames)
  result = rewriteStyleAttribute(result, containerPath, renames)
  return result
}

function rewriteAttribute(tag: string, pattern: RegExp, containerPath: string, renames: Renames): string {
  return tag.replace(pattern, (match, prefix: string, quoted: string, doubleValue?: string, singleValue?: string) => {
    const value = doubleValue ?? singleValue ?? ''
    const rewritten = pattern === SRCSET
      ? rewriteSrcset(value, containerPath, renames)
      : rewriteReference(value, containerPath, renames)
    if (rewritten === value) return match
    const quote = quoted[0]
    return `${prefix}${quote}${rewritten}${quote}`
  })
}

function rewriteStyleAttribute(tag: string, containerPath: string, renames: Renames): string {
  return tag.replace(STYLE, (match, prefix: string, quoted: string, doubleValue?: string, singleValue?: string) => {
    const value = doubleValue ?? singleValue ?? ''
    const rewritten = rewriteCss(value, containerPath, renames)
    if (rewritten === value) return match
    const quote = quoted[0]
    return `${prefix}${quote}${rewritten}${quote}`
  })
}

function rewriteSrcset(value: string, containerPath: string, renames: Renames): string {
  if (!value || value.toLowerCase().includes('data:')) return value
  return value
    .split(',')
    .map((candidate) => {
      const trimmed = candidate.trim()
      if (!trimmed) return ''
      const space = trimmed.search(/\s/)
      const url = space < 0 ? trimmed : trimmed.slice(0, space)
      const descriptor = space < 0 ? '' : trimmed.slice(space)
      return `${rewriteReference(url, containerPath, renames)}${descriptor}`
    })
    .join(', ')
}

export function rewriteOpf(
  text: string,
  opfPath: string,
  renames: Renames,
  mediaTypes: Map<string, string>,
): string {
  if (!text || renames.size === 0) return text
  let output = ''
  let index = 0
  while (index < text.length) {
    const lt = text.indexOf('<', index)
    if (lt < 0) {
      output += text.slice(index)
      break
    }
    output += text.slice(index, lt)
    const gt = findTagEnd(text, lt)
    if (gt < 0) {
      output += text.slice(lt)
      break
    }
    const tag = text.slice(lt, gt + 1)
    output += isItemTag(tag) ? rewriteItemTag(tag, opfPath, renames, mediaTypes) : tag
    index = gt + 1
  }
  return output
}

function rewriteItemTag(tag: string, opfPath: string, renames: Renames, mediaTypes: Map<string, string>): string {
  const hrefMatch = tag.match(/(\shref\s*=\s*)("([^"]*)"|'([^']*)')/i)
  if (!hrefMatch) return tag
  const href = hrefMatch[3] ?? hrefMatch[4] ?? ''
  const resolved = resolveReference(dirName(opfPath), href)
  if (!resolved || !renames.has(resolved)) return tag
  const newHref = rewriteReference(href, opfPath, renames)
  const newMediaType = mediaTypes.get(resolved) || ''
  let result = tag.replace(
    /(\shref\s*=\s*)("([^"]*)"|'([^']*)')/i,
    (match, prefix: string, quoted: string) => {
      const quote = quoted[0]
      const replacement = `${prefix}${quote}${newHref}${quote}`
      return replacement === match ? match : replacement
    },
  )
  if (!newMediaType) return result
  if (/\smedia-type\s*=\s*("([^"]*)"|'([^']*)')/i.test(result)) {
    result = result.replace(
      /(\smedia-type\s*=\s*)("([^"]*)"|'([^']*)')/i,
      (_match, prefix: string, quoted: string) => `${prefix}${quoted[0]}${newMediaType}${quoted[0]}`,
    )
  } else {
    result = result.replace(/\s*\/?>$/, (ending) => ` media-type="${newMediaType}"${ending}`)
  }
  return result
}

function isItemTag(tag: string): boolean {
  if (!tag.startsWith('<')) return false
  let index = 1
  while (index < tag.length && /\s/.test(tag[index])) index += 1
  const start = index
  while (index < tag.length && !/[\s>/]/.test(tag[index])) index += 1
  const name = tag.slice(start, index).toLowerCase()
  return name === 'item' || name.endsWith(':item')
}

function findTagEnd(text: string, start: number): number {
  let quote = ''
  for (let index = start + 1; index < text.length; index += 1) {
    const char = text[index]
    if (quote) {
      if (char === quote) quote = ''
    } else if (char === '"' || char === "'") {
      quote = char
    } else if (char === '>') {
      return index
    } else if (char === '<') {
      return -1
    }
  }
  return -1
}

function firstIndex(value: string, a: string, b: string): number {
  const ia = value.indexOf(a)
  const ib = value.indexOf(b)
  if (ia < 0) return ib
  if (ib < 0) return ia
  return Math.min(ia, ib)
}
