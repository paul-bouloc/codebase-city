// The picture of the view the Share panel downloads: its size, and its pixels as WebGL reads them
// turned into a PNG.

/**
 * The picture's size in pixels, and the density it is drawn at: a canvas of half that in CSS
 * pixels, its labels as legible as on a screen of that size.
 */
export const VIEW_IMAGE = { width: 2400, height: 1500, ratio: 2 } as const

/**
 * The pixels of a picture read from WebGL, its rows bottom up, turned top down as a canvas takes
 * them, in place: no second copy of the picture. Every pixel is made opaque, in case the context
 * is ever made with alpha (a blended edge would then let the page show through).
 */
export function picturePixels(
  rows: Uint8Array<ArrayBuffer>,
  width: number,
  height: number,
): Uint8ClampedArray<ArrayBuffer> {
  const stride = width * 4
  if (rows.length !== stride * height) {
    throw new Error(`expected ${stride * height} bytes, got ${rows.length}`)
  }
  const pixels = new Uint8ClampedArray(rows.buffer, rows.byteOffset, rows.length)
  const spare = new Uint8ClampedArray(stride)
  for (let top = 0, bottom = height - 1; top < bottom; top += 1, bottom -= 1) {
    const upper = pixels.subarray(top * stride, (top + 1) * stride)
    const lower = pixels.subarray(bottom * stride, (bottom + 1) * stride)
    spare.set(upper)
    upper.set(lower)
    lower.set(spare)
  }
  for (let alpha = 3; alpha < pixels.length; alpha += 4) {
    pixels[alpha] = 255
  }
  return pixels
}

/** A PNG of these pixels, top down, `width` by `height`. */
export function encodePng(
  pixels: Uint8ClampedArray<ArrayBuffer>,
  width: number,
  height: number,
): Promise<Blob> {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')
  if (!context) {
    return Promise.reject(new Error('no 2D context to encode the picture'))
  }
  context.putImageData(new ImageData(pixels, width, height), 0, 0)
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) {
        resolve(blob)
      } else {
        reject(new Error('the picture could not be encoded'))
      }
    }, 'image/png')
  })
}
