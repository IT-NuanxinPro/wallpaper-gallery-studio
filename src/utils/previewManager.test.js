import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { previewManager } from './previewManager'

describe('previewManager', () => {
  const originalCreateObjectURL = URL.createObjectURL
  const originalRevokeObjectURL = URL.revokeObjectURL
  const originalCreateImageBitmap = globalThis.createImageBitmap
  const originalOffscreenCanvas = globalThis.OffscreenCanvas

  let urlSeq = 0
  let createdUrls = []
  let revokedUrls = []

  beforeEach(() => {
    urlSeq = 0
    createdUrls = []
    revokedUrls = []
    previewManager.revokeAll()

    URL.createObjectURL = vi.fn(blob => {
      const url = `blob:mock-${++urlSeq}-${blob.size}`
      createdUrls.push({ url, blob })
      return url
    })
    URL.revokeObjectURL = vi.fn(url => {
      revokedUrls.push(url)
    })
  })

  afterEach(() => {
    previewManager.revokeAll()
    URL.createObjectURL = originalCreateObjectURL
    URL.revokeObjectURL = originalRevokeObjectURL
    globalThis.createImageBitmap = originalCreateImageBitmap
    globalThis.OffscreenCanvas = originalOffscreenCanvas
  })

  it('将超大图片降采样生成缩略图，并在 revokePreview 时同时清理 thumb/full/原始 URL', async () => {
    const closeSpy = vi.fn()
    const drawImageSpy = vi.fn()
    const thumbBlob = new Blob(['thumb'], { type: 'image/webp' })

    globalThis.createImageBitmap = vi.fn(async () => ({
      width: 3840,
      height: 2160,
      close: closeSpy
    }))
    globalThis.OffscreenCanvas = class MockOffscreenCanvas {
      constructor(width, height) {
        this.width = width
        this.height = height
      }
      getContext() {
        return { drawImage: drawImageSpy }
      }
      async convertToBlob() {
        return thumbBlob
      }
    }

    const originalBlob = new Blob([new Uint8Array(1024)], { type: 'image/jpeg' })
    const thumbUrl = await previewManager.createThumbnail('file-1', originalBlob, { maxSide: 320 })

    expect(drawImageSpy).toHaveBeenCalledWith(expect.anything(), 0, 0, 320, 180)
    expect(closeSpy).toHaveBeenCalledTimes(1)
    expect(createdUrls[0].blob).toBe(thumbBlob)
    expect(previewManager.getPreviewUrl('file-1')).toBe(thumbUrl)

    const fullUrl = previewManager.createPreview('full:file-1', originalBlob)
    previewManager.revokePreview('file-1')

    expect(revokedUrls).toEqual(expect.arrayContaining([thumbUrl, fullUrl]))
    expect(previewManager.getPreviewUrl('file-1')).toBeNull()
  })

  it('在异步生成缩略图期间若已取消该文件，不泄漏新创建的 Blob URL', async () => {
    let resolveBitmap
    const closeSpy = vi.fn()

    globalThis.createImageBitmap = vi.fn(
      () =>
        new Promise(resolve => {
          resolveBitmap = () =>
            resolve({
              width: 1920,
              height: 1080,
              close: closeSpy
            })
        })
    )
    globalThis.OffscreenCanvas = class MockOffscreenCanvas {
      getContext() {
        return { drawImage: vi.fn() }
      }
      async convertToBlob() {
        return new Blob(['late-thumb'], { type: 'image/webp' })
      }
    }

    const pending = previewManager.createThumbnail(
      'file-race',
      new Blob(['orig'], { type: 'image/png' })
    )
    previewManager.revokePreview('file-race')
    resolveBitmap()

    const url = await pending
    expect(url).toBe('')
    expect(previewManager.getPreviewUrl('file-race')).toBeNull()
    expect(createdUrls).toHaveLength(0)
  })

  it('缺少 createImageBitmap 时优雅回退到 createPreview', async () => {
    globalThis.createImageBitmap = undefined
    const blob = new Blob(['fallback'], { type: 'image/png' })

    const url = await previewManager.createThumbnail('file-fallback', blob)

    expect(url).toMatch(/^blob:mock-/)
    expect(previewManager.getPreviewUrl('file-fallback')).toBe(url)
  })
})
