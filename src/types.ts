export type Kind = 'epub' | 'epubz'

export interface Upload {
  id: string
  name: string
  size: number
  kind: Kind
}

export interface Health {
  ok: boolean
  command: string | null
  version: string | null
  tools: {
    djxl: string | null
    cjxl: string | null
  }
}

export interface EpubzInfo {
  valid: boolean
  file?: string
  size?: number
  uncompressedSize?: number
  ratio?: number | null
  files?: number
  directories?: number
  epubVersion?: string
  opf?: string
  title?: string
  creators?: string[]
  language?: string
  identifier?: string
  publisher?: string
  cover?: string
  images?: number
  jxlImages?: number
  drm?: boolean
  errors?: string[]
  warnings?: string[]
}

export interface ConvertOptions {
  jxl: boolean
  jxlQuality: number | null
  image: 'png' | 'jpeg' | 'keep'
  jpegQuality: number
  level: number
  verify: boolean
}

export interface ConvertResult {
  downloadId?: string
  filename: string
  size: number
  sha256: string | null
  warnings: string[]
}
