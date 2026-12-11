import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createImageScheduleApi } from './api'
import { createImageScheduleWorkspace } from './workspace'
import { sha256Hex } from '@/utils/file-hash'
import ImageScheduleView from './ImageScheduleView.vue'

const state = vi.hoisted(() => ({ workspace: null }))
vi.mock('./use-image-schedule', () => ({ useImageSchedule: () => state.workspace }))
vi.mock('@/stores/config', () => ({
  useConfigStore: () => ({ config: { owner: 'example', repo: 'pictures', branch: 'main' } })
}))
const repository = { owner: 'example', repo: 'pictures', branch: 'main' }
let wrapper
afterEach(() => wrapper?.unmount())
const stubs = {
  MainLayout: { template: '<main><slot /></main>' },
  RouterLink: { template: '<a><slot /></a>' },
  ScheduleDialog: true
}
function cacheFor(records = []) {
  const data = new Map(records.map(record => [record.idempotencyKey, record]))
  return {
    list: vi.fn(async () => [...data.values()]),
    save: vi.fn(async record => data.set(record.idempotencyKey, record)),
    remove: vi.fn(async key => data.delete(key))
  }
}
function original(name, value) {
  const bytes = new Uint8Array([value]).buffer
  return { name, type: 'image/jpeg', size: 1, arrayBuffer: async () => bytes }
}
async function resumable() {
  const sources = [original('a.jpg', 1), original('b.jpg', 2)]
  const batch = {
    id: 'cloud-batch',
    repository,
    status: 'uploading',
    files: await Promise.all(
      sources.map(async (file, index) => ({
        id: String(index),
        name: file.name,
        size: file.size,
        sha256: await sha256Hex(await file.arrayBuffer())
      }))
    )
  }
  const uploaded = new Set()
  const api = {
    configured: true,
    assertReady() {},
    listBatches: async () => ({ batches: [batch] }),
    getBatch: async () => batch,
    getUpload: async () => ({
      files: batch.files.map(file => ({
        id: file.id,
        uploaded: uploaded.has(file.id),
        url: file.id
      }))
    }),
    complete: async () => ({ ...batch, status: 'queued' })
  }
  const cache = cacheFor()
  const workspace = createImageScheduleWorkspace({
    repository,
    api,
    cache,
    putFile: async id => uploaded.add(id)
  })
  return { workspace, cache, batch, sources, uploaded }
}

describe('预约原图恢复', () => {
  it.each([
    ['', 'token', '服务地址'],
    ['https://example.test', '', '登录']
  ])('配置或登录缺失时不冻结图片、不写入预约缓存', async (baseUrl, token, message) => {
    const cache = cacheFor()
    const api = createImageScheduleApi({ baseUrl, repository, getToken: () => token })
    const workspace = createImageScheduleWorkspace({ repository, api, cache })
    const onFrozen = vi.fn()
    const file = {
      id: 'one',
      name: 'one.jpg',
      file: original('one.jpg', 1),
      fileHash: 'a'.repeat(64),
      targetSeries: 'desktop',
      targetL1: '风景',
      aiMetadata: { description: 'checked' }
    }
    await expect(workspace.submit([file], { reviewed: true, onFrozen })).rejects.toThrow(message)
    expect(onFrozen).not.toHaveBeenCalled()
    expect(cache.save).not.toHaveBeenCalled()
  })

  it('未配置服务的排期页仍从本地缓存恢复批次', async () => {
    const session = {
      idempotencyKey: 'cached',
      manifest: { repository, files: [{ id: 'one', name: '保留.jpg' }] },
      sources: []
    }
    const cache = cacheFor([session])
    const api = createImageScheduleApi({ baseUrl: '', repository, getToken: () => 'token' })
    state.workspace = createImageScheduleWorkspace({ repository, api, cache })
    wrapper = mount(ImageScheduleView, { global: { stubs } })
    await flushPromises()
    expect(cache.list).toHaveBeenCalledOnce()
    expect(wrapper.find('article').text()).toContain('保留.jpg')
  })

  it('不足来源补选后合并原图，原批次可继续完成', async () => {
    const { workspace, cache, batch, sources, uploaded } = await resumable()
    const first = await workspace.attachSources(batch, [sources[0]])
    await expect(workspace.resume(first)).rejects.toThrow('缺少原图')
    const completed = await workspace.attachSources(batch, [sources[1]])
    expect(completed.idempotencyKey).toBe(first.idempotencyKey)
    expect(completed.sources.map(item => item.id)).toEqual(['0', '1'])
    expect((await workspace.resume(completed)).status).toBe('queued')
    expect([...uploaded]).toEqual(['0', '1'])
    expect((await cache.list())[0].sources).toHaveLength(2)
  })

  it('空选择不创建或覆盖已有来源', async () => {
    const { workspace, cache, batch, sources } = await resumable()
    await workspace.attachSources(batch, [])
    expect(cache.save).not.toHaveBeenCalled()
    const session = await workspace.attachSources(batch, [sources[0]])
    const saves = cache.save.mock.calls.length
    await workspace.attachSources(batch, [])
    expect(cache.save).toHaveBeenCalledTimes(saves)
    expect(workspace.sessions.value[0]).toEqual(session)
  })

  it('已有缺图会话仍提供补选入口，取消文件选择不触发续传', async () => {
    const { workspace, batch, sources } = await resumable()
    await workspace.attachSources(batch, [sources[0]])
    await workspace.refresh()
    state.workspace = workspace
    wrapper = mount(ImageScheduleView, { global: { stubs } })
    await flushPromises()
    const supplement = wrapper
      .findAll('article button')
      .find(button => button.text() === '补选原图')
    expect(supplement).toBeDefined()
    const picker = wrapper.find('input[type=file]')
    const click = vi.spyOn(picker.element, 'click').mockImplementation(() => {})
    await supplement.trigger('click')
    expect(click).toHaveBeenCalledOnce()
    const attach = vi.spyOn(workspace, 'attachSources')
    Object.defineProperty(picker.element, 'files', { value: [], configurable: true })
    await picker.trigger('change')
    expect(attach).not.toHaveBeenCalled()
  })
})
