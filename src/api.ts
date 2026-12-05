import type { ConvertOptions, ConvertResult, EpubzInfo, Health, Upload } from './types'

export class ApiError extends Error {
  detail?: string

  constructor(message: string, detail?: string) {
    super(message)
    this.name = 'ApiError'
    this.detail = detail
  }
}

async function parse<T>(response: Response): Promise<T> {
  let payload: unknown = null
  try {
    payload = await response.json()
  } catch {
    // ignore non JSON responses
  }
  if (!response.ok) {
    const record = (payload ?? {}) as { error?: string; detail?: string }
    throw new ApiError(record.error || `Request failed (HTTP ${response.status})`, record.detail)
  }
  return payload as T
}

export async function fetchHealth(signal?: AbortSignal): Promise<Health> {
  return parse<Health>(await fetch('/api/health', { cache: 'no-store', signal }))
}

export function uploadFile(file: File, onProgress: (percent: number) => void): Promise<Upload> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest()
    request.open('POST', '/api/upload')
    request.setRequestHeader('Content-Type', 'application/octet-stream')
    request.setRequestHeader('X-Filename', encodeURIComponent(file.name))
    request.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) {
        onProgress(Math.round((event.loaded / event.total) * 100))
      }
    }
    request.onerror = () => reject(new ApiError('Could not reach the local converter server'))
    request.onabort = () => reject(new ApiError('Upload cancelled'))
    request.onload = () => {
      let payload: unknown = null
      try {
        payload = JSON.parse(request.responseText)
      } catch {
        // handled below
      }
      if (request.status >= 200 && request.status < 300) {
        resolve(payload as Upload)
        return
      }
      const record = (payload ?? {}) as { error?: string; detail?: string }
      reject(new ApiError(record.error || `Upload failed (HTTP ${request.status})`, record.detail))
    }
    onProgress(0)
    request.send(file)
  })
}

export async function inspect(uploadId: string): Promise<EpubzInfo> {
  return parse<EpubzInfo>(
    await fetch('/api/inspect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ uploadId }),
    }),
  )
}

export async function convert(uploadId: string, options: ConvertOptions): Promise<ConvertResult> {
  return parse<ConvertResult>(
    await fetch('/api/convert', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ uploadId, ...options }),
    }),
  )
}

export function downloadUrl(downloadId: string): string {
  return `/api/download/${encodeURIComponent(downloadId)}`
}
