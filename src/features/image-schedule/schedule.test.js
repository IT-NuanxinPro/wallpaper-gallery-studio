import { describe, expect, it, vi } from 'vitest'
import { createImageScheduleApi } from './api'
import { createImageScheduleWorkspace } from './workspace'
import { freezeImageManifest, chinaDateTimeToIso, isImageScheduleEnabled } from './domain'
import { sha256Hex } from '@/utils/file-hash'

const repository = { owner: 'example', repo: 'pictures', branch: 'main' }
const image = (id = 'one') => ({
  id,
  name: `${id}.jpg`,
  file: new globalThis.File(['photo'], `${id}.jpg`, { type: 'image/jpeg' }),
  fileHash: 'a'.repeat(64),
  targetSeries: 'desktop',
  targetL1: '风景',
  targetL2: '山川',
  aiMetadata: { description: '已审核的图片', apiKey: 'must-not-leave-browser' }
})
function fixture() {
  const records = new Map()
  const cache = {
    list: async () => [...records.values()],
    save: async record => {
      records.set(record.idempotencyKey, record)
    },
    remove: async key => {
      records.delete(key)
    }
  }
  let batch
  const received = new Set()
  const api = {
    configured: true,
    assertReady: () => {},
    listBatches: async () => ({ batches: batch ? [batch] : [] }),
    createBatch: vi.fn(
      async manifest =>
        (batch ||= { ...manifest, id: 'batch-one', status: 'uploading', revision: 1 })
    ),
    getBatch: async () => batch,
    getUpload: vi.fn(async (id, ids) => ({
      files: ids.map(id => ({ id, uploaded: received.has(id), url: `https://r2.test/${id}` }))
    })),
    complete: vi.fn(async () => (batch = { ...batch, status: 'queued' }))
  }
  const putFile = vi.fn(async url => {
    received.add(url.split('/').at(-1))
  })
  const create = () =>
    createImageScheduleWorkspace({ api, repository, cache, putFile, makeId: () => 'stable-key' })
  return { api, putFile, create, received, records }
}

describe('图片预约边界', () => {
  it('符合单图长度但总清单超过持久化预算时在冻结前拒绝', async () => {
    const { create, records, api } = fixture()
    const files = Array.from({ length: 100 }, (_, i) => ({
      ...image(String(i)),
      aiMetadata: { description: '雪'.repeat(4000) }
    }))
    const onFrozen = vi.fn()
    await expect(create().submit(files, { reviewed: true, onFrozen })).rejects.toThrow('1 MiB')
    expect(onFrozen).not.toHaveBeenCalled()
    expect(api.createBatch).not.toHaveBeenCalled()
    expect(records.size).toBe(0)
  })
  it('清单只发送服务端使用的 AI 字段，超长人工描述不会静默截断', () => {
    const input = image()
    input.aiMetadata = {
      ...input.aiMetadata,
      title: '标题',
      model: 'vision',
      analyzedAt: '2026-12-11',
      secondary: '删除字段',
      reasoning: '私有中间信息'
    }
    const manifest = freezeImageManifest([input], repository, true)
    expect(manifest.files[0].ai).toEqual({
      description: '已审核的图片',
      title: '标题',
      model: 'vision',
      analyzedAt: '2026-12-11'
    })
    input.aiMetadata.description = '雪'.repeat(5001)
    expect(() => freezeImageManifest([input], repository, true)).toThrow('5000')
  })
  it('预约只接受 JPEG、PNG 与 WebP，拒绝零字节和扩展名伪装', () => {
    for (const [name, type] of [
      ['a.gif', 'image/gif'],
      ['a.avif', 'image/avif'],
      ['a.jpg', 'image/gif']
    ]) {
      expect(() =>
        freezeImageManifest(
          [{ ...image(), name, file: new globalThis.File(['x'], name, { type }) }],
          repository,
          true
        )
      ).toThrow('JPEG')
    }
    expect(() =>
      freezeImageManifest(
        [{ ...image(), file: new globalThis.File([], 'empty.jpg', { type: 'image/jpeg' }) }],
        repository,
        true
      )
    ).toThrow('空文件')
  })
  it('默认关闭，指定日期始终按中国时间解释', () => {
    expect(isImageScheduleEnabled(undefined)).toBe(false)
    expect(isImageScheduleEnabled('true')).toBe(true)
    expect(chinaDateTimeToIso('2026-12-20T09:00')).toBe('2026-12-20T01:00:00.000Z')
  })
  it('要求完整 AI、分类审核和大小限制，清单不包含凭据', () => {
    expect(() => freezeImageManifest([image()], repository, false)).toThrow('审核')
    expect(() => freezeImageManifest([{ ...image(), aiMetadata: null }], repository, true)).toThrow(
      'AI'
    )
    expect(() => freezeImageManifest([{ ...image(), targetL1: '' }], repository, true)).toThrow(
      '分类'
    )
    expect(() =>
      freezeImageManifest(
        Array.from({ length: 101 }, (_, i) => image(String(i))),
        repository,
        true
      )
    ).toThrow('100')
    expect(() =>
      freezeImageManifest([{ ...image(), file: { size: 26 * 1024 ** 2 } }], repository, true)
    ).toThrow('25')
    const original = image()
    const manifest = freezeImageManifest([original], repository, true)
    original.aiMetadata.description = 'changed'
    expect(manifest.files[0].ai.description).toBe('已审核的图片')
    expect(JSON.stringify(manifest)).not.toContain('must-not-leave-browser')
    expect(manifest).not.toHaveProperty('scheduledAt')
  })
  it('每个请求携带仓库信息并拒绝其他仓库返回的批次', async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      json: async () => ({ id: 'other', repository: { ...repository, repo: 'wrong' } })
    }))
    const api = createImageScheduleApi({
      baseUrl: 'https://service.test',
      getToken: () => 'github-token',
      repository,
      fetchImpl
    })
    await expect(api.getBatch('other')).rejects.toThrow('仓库')
    expect(fetchImpl.mock.calls[0][1].headers.Authorization).toBe('Bearer github-token')
    expect(fetchImpl.mock.calls[0][0]).toContain('repo=pictures')
  })
})

describe('固定批次续传', () => {
  it('异常大的清单在冻结前拒绝，保留即时上传文件', async () => {
    const { create, records } = fixture()
    const onFrozen = vi.fn()
    await expect(
      create()
        .submit([{ ...image(), name: '雪'.repeat(1500000) + '.jpg' }], { reviewed: true, onFrozen })
        .then(() => undefined)
    ).rejects.toThrow('1 MiB')
    expect(onFrozen).not.toHaveBeenCalled()
    expect(records.size).toBe(0)
  })
  it.each(['verified', 'cancelled'])(
    '云端%s后释放预约缓存，不让历史会话重新出现',
    async terminal => {
      const { api, create, records } = fixture()
      const workspace = create()
      await workspace.submit([image()], { reviewed: true })
      expect(records.size).toBe(1)
      const batch = workspace.batches.value[0]
      api.listBatches = async () => ({
        batches: [
          {
            ...batch,
            status: terminal === 'verified' ? 'scheduled' : 'cancelled',
            ...(terminal === 'verified' ? { verifiedAt: '2026-12-11T01:00:00Z' } : {})
          }
        ]
      })
      await workspace.refresh()
      expect(records.size).toBe(0)
      expect(workspace.sessions.value).toEqual([])
    }
  )
  it('轮询不会反复从 IndexedDB 读取整批原图', async () => {
    const { api } = fixture()
    const cache = { list: vi.fn().mockResolvedValue([]) }
    const workspace = createImageScheduleWorkspace({ api, repository, cache })
    await workspace.refresh()
    await workspace.refresh()
    expect(cache.list).toHaveBeenCalledTimes(1)
  })
  it('只有云端核验完成的本地来源批次才进入回执处理', async () => {
    const { api, records } = fixture()
    const onVerified = vi.fn()
    api.listBatches = async () => ({
      batches: [
        { id: 'queued', status: 'queued', files: [{ localSource: {} }] },
        {
          id: 'verified',
          status: 'scheduled',
          verifiedAt: '2026-12-11T01:00:00Z',
          files: [{ localSource: {} }]
        }
      ]
    })
    const workspace = createImageScheduleWorkspace({
      api,
      repository,
      cache: { list: async () => [...records.values()] },
      onVerified
    })
    await workspace.refresh()
    expect(onVerified).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'verified' }))
  })
  it('云端轮询不清除尚待处理的上传错误', async () => {
    const { create, putFile } = fixture()
    putFile.mockRejectedValueOnce(new Error('上传中断'))
    const workspace = create()
    await expect(workspace.submit([image()], { reviewed: true })).rejects.toThrow('上传中断')
    await workspace.refresh()
    expect(workspace.error.value).toBe('上传中断')
  })
  it('另一台设备续传必须匹配冻结清单中的 SHA-256', async () => {
    const { create } = fixture()
    const bytes = new Uint8Array([1, 2, 3]).buffer
    const file = {
      name: 'original.jpg',
      size: 3,
      type: 'image/jpeg',
      arrayBuffer: async () => bytes
    }
    const batch = {
      id: 'remote-batch',
      repository,
      files: [{ id: 'remote-file', size: 3, sha256: await sha256Hex(bytes) }]
    }
    const workspace = create()
    const session = await workspace.attachSources(batch, [file])
    expect(session.batchId).toBe('remote-batch')
    expect(session.sources[0].id).toBe('remote-file')
    await expect(
      workspace.attachSources(
        { ...batch, files: [{ ...batch.files[0], sha256: 'b'.repeat(64) }] },
        [file]
      )
    ).rejects.toThrow('不匹配')
  })
  it('创建响应丢失后刷新仍复用相同幂等键和冻结清单', async () => {
    const { api, create } = fixture()
    const createOriginal = api.createBatch.getMockImplementation()
    api.createBatch.mockImplementationOnce(async manifest => {
      await createOriginal(manifest)
      throw new Error('网络中断')
    })
    const workspace = create()
    await expect(workspace.submit([image()], { reviewed: true })).rejects.toThrow('网络中断')
    const restored = create()
    await restored.refresh()
    expect(restored.sessions.value[0].manifest.files).toHaveLength(1)
    await restored.resume(restored.sessions.value[0])
    expect(api.createBatch.mock.calls.map(([body]) => body.idempotencyKey)).toEqual([
      'stable-key',
      'stable-key'
    ])
    expect(restored.batches.value[0].status).toBe('queued')
  })
  it('部分失败只续传缺失对象，原始文件在 complete 后仍可恢复', async () => {
    const { api, create, putFile, records } = fixture()
    putFile.mockRejectedValueOnce(new Error('上传中断'))
    const workspace = create()
    await expect(
      workspace.submit([image('one'), image('two')], { reviewed: true })
    ).rejects.toThrow('上传中断')
    expect(api.complete).not.toHaveBeenCalled()
    await workspace.resume(workspace.sessions.value[0])
    expect(api.createBatch).toHaveBeenCalledTimes(1)
    expect(api.complete).toHaveBeenCalledTimes(1)
    expect(records.get('stable-key').sources).toHaveLength(2)
    expect(workspace.batches.value[0].status).toBe('queued')
  })
  it('PUT 同时最多两个，不向私有 R2 请求发送 GitHub token', async () => {
    const { create, putFile } = fixture()
    let active = 0
    let maxActive = 0
    putFile.mockImplementation(async () => {
      active++
      maxActive = Math.max(maxActive, active)
      await new Promise(resolve => setTimeout(resolve, 5))
      active--
    })
    await create().submit([image('a'), image('b'), image('c'), image('d')], { reviewed: true })
    expect(maxActive).toBe(2)
    expect(putFile.mock.calls.every(args => args.length === 2)).toBe(true)
  })
})
