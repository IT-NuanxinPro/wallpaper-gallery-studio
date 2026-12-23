const THUMB_KEY_PREFIX = 'thumb:'
const FULL_KEY_PREFIX = 'full:'

async function encodeThumbnailBlob(blob, { maxSide = 320, quality = 0.82 } = {}) {
  if (!blob || typeof globalThis.createImageBitmap !== 'function') {
    return null
  }

  let bitmap = null
  try {
    bitmap = await globalThis.createImageBitmap(blob)
    const longestSide = Math.max(bitmap.width || 0, bitmap.height || 0)
    if (!longestSide || longestSide <= maxSide) {
      return blob
    }

    const scale = maxSide / longestSide
    const width = Math.max(1, Math.round(bitmap.width * scale))
    const height = Math.max(1, Math.round(bitmap.height * scale))

    if (typeof globalThis.OffscreenCanvas === 'function') {
      const canvas = new globalThis.OffscreenCanvas(width, height)
      const ctx = canvas.getContext('2d')
      if (ctx) {
        ctx.drawImage(bitmap, 0, 0, width, height)
        try {
          return await canvas.convertToBlob({ type: 'image/webp', quality })
        } catch {
          return await canvas.convertToBlob({ type: 'image/jpeg', quality })
        }
      }
    }

    if (typeof document !== 'undefined') {
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const ctx = canvas.getContext('2d')
      if (ctx) {
        ctx.drawImage(bitmap, 0, 0, width, height)
        const webpBlob = await new Promise(resolve => {
          canvas.toBlob(result => resolve(result), 'image/webp', quality)
        })
        if (webpBlob) return webpBlob
        const jpegBlob = await new Promise(resolve => {
          canvas.toBlob(result => resolve(result), 'image/jpeg', quality)
        })
        if (jpegBlob) return jpegBlob
      }
    }
  } catch {
    return null
  } finally {
    bitmap?.close?.()
  }

  return null
}

class PreviewManager {
  constructor() {
    this.urlMap = new Map()
    this.refCountMap = new Map()
    this.revokedIds = new Set()
    this.generation = 0
  }

  _registerUrl(key, blob) {
    if (this.urlMap.has(key)) {
      const refCount = this.refCountMap.get(key) || 1
      this.refCountMap.set(key, refCount + 1)
      return this.urlMap.get(key)
    }

    const url = URL.createObjectURL(blob)
    this.urlMap.set(key, url)
    this.refCountMap.set(key, 1)
    return url
  }

  _revokeKey(key) {
    if (!this.urlMap.has(key)) {
      return
    }

    const refCount = this.refCountMap.get(key) || 1
    if (refCount > 1) {
      this.refCountMap.set(key, refCount - 1)
      return
    }

    const url = this.urlMap.get(key)
    URL.revokeObjectURL(url)
    this.urlMap.delete(key)
    this.refCountMap.delete(key)
  }

  createPreview(fileId, blob) {
    this.revokedIds.delete(fileId)
    return this._registerUrl(fileId, blob)
  }

  async createThumbnail(fileId, blob, options = {}) {
    const thumbKey = `${THUMB_KEY_PREFIX}${fileId}`
    this.revokedIds.delete(fileId)

    if (this.urlMap.has(thumbKey)) {
      const refCount = this.refCountMap.get(thumbKey) || 1
      this.refCountMap.set(thumbKey, refCount + 1)
      return this.urlMap.get(thumbKey)
    }

    const token = this.generation
    const thumbBlob = await encodeThumbnailBlob(blob, options)
    if (token !== this.generation || this.revokedIds.has(fileId)) {
      return ''
    }

    if (!thumbBlob) {
      return this.createPreview(fileId, blob)
    }

    return this._registerUrl(thumbKey, thumbBlob)
  }

  revokePreview(fileId) {
    this.revokedIds.add(fileId)
    this._revokeKey(fileId)
    this._revokeKey(`${THUMB_KEY_PREFIX}${fileId}`)
    this._revokeKey(`${FULL_KEY_PREFIX}${fileId}`)
  }

  revokePreviews(fileIds) {
    fileIds.forEach(fileId => this.revokePreview(fileId))
  }

  revokeAll() {
    this.generation += 1
    this.revokedIds.clear()
    this.urlMap.forEach(url => {
      URL.revokeObjectURL(url)
    })
    this.urlMap.clear()
    this.refCountMap.clear()
  }

  getUrlCount() {
    return this.urlMap.size
  }

  getPreviewUrl(fileId) {
    return this.urlMap.get(fileId) || this.urlMap.get(`${THUMB_KEY_PREFIX}${fileId}`) || null
  }
}

export const previewManager = new PreviewManager()

export default PreviewManager
