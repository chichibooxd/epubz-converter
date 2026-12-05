import { decode as decodeJxlWasm, encode as encodeJxlWasm } from '@jsquash/jxl'

export interface JxlOptions {
  lossless: boolean
  quality: number
  effort: number
}

export async function decodeJxl(bytes: Uint8Array): Promise<ImageData> {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return decodeJxlWasm(copy.buffer)
}

export async function encodeJxl(image: ImageData, options: JxlOptions): Promise<Uint8Array> {
  const buffer = await encodeJxlWasm(image, {
    lossless: options.lossless,
    quality: options.quality,
    effort: options.effort,
  })
  return new Uint8Array(buffer)
}
