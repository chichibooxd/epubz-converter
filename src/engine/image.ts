import { decodeJxl, encodeJxl, type JxlOptions } from './jxl'

export const MAX_PIXELS = 40_000_000

export type ImageOutput = 'png' | 'jpeg'

export function isJxlBytes(bytes: Uint8Array): boolean {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0x0a) return true
  const box = [0x00, 0x00, 0x00, 0x0c, 0x4a, 0x58, 0x4c, 0x20, 0x0d, 0x0a, 0x87, 0x0a]
  return bytes.length >= box.length && box.every((value, index) => bytes[index] === value)
}

export function isRasterBytes(bytes: Uint8Array): boolean {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return true
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return true
  return false
}

function canvasContext(width: number, height: number) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context) throw new Error('This browser does not support 2D canvas rendering')
  return { canvas, context }
}

async function bitmapToImageData(bitmap: ImageBitmap): Promise<ImageData> {
  if (bitmap.width * bitmap.height > MAX_PIXELS) {
    throw new Error(`Image is too large to convert (${bitmap.width}×${bitmap.height})`)
  }
  const { context } = canvasContext(bitmap.width, bitmap.height)
  context.drawImage(bitmap, 0, 0)
  return context.getImageData(0, 0, bitmap.width, bitmap.height)
}

export async function decodeRaster(bytes: Uint8Array, mime: string): Promise<ImageData> {
  const blob = new Blob([toArrayBuffer(bytes)], { type: mime })
  const bitmap = await createImageBitmap(blob)
  try {
    return await bitmapToImageData(bitmap)
  } finally {
    bitmap.close()
  }
}

export async function decodeImage(bytes: Uint8Array, mime: string): Promise<ImageData> {
  if (mime === 'image/jxl' || isJxlBytes(bytes)) {
    return decodeJxl(bytes)
  }
  return decodeRaster(bytes, mime)
}

function canvasToBytes(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error('Image encoding failed'))
          return
        }
        blob.arrayBuffer().then((buffer) => resolve(new Uint8Array(buffer)), reject)
      },
      type,
      quality,
    )
  })
}

export async function encodeRaster(image: ImageData, format: ImageOutput, quality: number): Promise<Uint8Array> {
  const { canvas, context } = canvasContext(image.width, image.height)
  if (format === 'jpeg') {
    context.fillStyle = '#ffffff'
    context.fillRect(0, 0, image.width, image.height)
  }
  context.putImageData(image, 0, 0)
  if (format === 'png') return canvasToBytes(canvas, 'image/png')
  return canvasToBytes(canvas, 'image/jpeg', Math.max(0.01, Math.min(1, quality / 100)))
}

export async function encodeJxlImage(image: ImageData, options: JxlOptions): Promise<Uint8Array> {
  return encodeJxl(image, options)
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return copy.buffer
}

export function imageMimeForExtension(name: string): string {
  const lower = name.toLowerCase()
  if (lower.endsWith('.png')) return 'image/png'
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg'
  if (lower.endsWith('.jxl')) return 'image/jxl'
  return 'application/octet-stream'
}
