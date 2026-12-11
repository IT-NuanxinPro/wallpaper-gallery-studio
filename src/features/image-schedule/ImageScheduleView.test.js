import { mount, flushPromises } from '@vue/test-utils'
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest'
import { ref, shallowRef } from 'vue'
import ImageScheduleView from './ImageScheduleView.vue'
import ScheduleDialog from './ScheduleDialog.vue'

const state = vi.hoisted(() => ({ workspace: null }))
vi.mock('./use-image-schedule', () => ({ useImageSchedule: () => state.workspace }))
vi.mock('@/stores/config', () => ({
  useConfigStore: () => ({ config: { owner: 'example', repo: 'pictures', branch: 'main' } })
}))
const batch = status => ({
  id: status,
  status,
  revision: 1,
  files: [{ id: 'one', name: '山川.jpg' }],
  scheduledAt: '2026-12-20T01:00:00Z'
})
let wrapper
beforeEach(() => {
  state.workspace = {
    api: { configured: true },
    batches: shallowRef([]),
    sessions: shallowRef([]),
    busy: ref(false),
    loading: ref(false),
    error: ref(''),
    progress: ref({ completed: 0, total: 0 }),
    refresh: vi.fn().mockResolvedValue(),
    updateBatch: vi.fn().mockResolvedValue()
  }
})
afterEach(() => wrapper?.unmount())
const stubs = {
  MainLayout: { template: '<main><slot /></main>' },
  RouterLink: { template: '<a><slot /></a>' },
  ElDialog: { template: '<section><slot /><slot name="footer" /></section>' },
  ElDatePicker: true,
  CustomSelect: true
}
describe('图片排期界面', () => {
  it('云端准备与部署不显示已上线，处理中的批次不开放取消/改期', async () => {
    state.workspace.batches.value = [
      'queued',
      'preparing',
      'scheduled',
      'deploying',
      'published'
    ].map(batch)
    wrapper = mount(ImageScheduleView, { global: { stubs } })
    await flushPromises()
    const rows = wrapper.findAll('article')
    expect(rows.map(row => row.find('.image-schedule__status').text())).toEqual([
      '等待准备',
      '准备中',
      '已预约',
      '部署中',
      '已上线'
    ])
    expect(rows[1].findAll('button')).toHaveLength(0)
    expect(rows[3].findAll('button')).toHaveLength(0)
    expect(rows[4].findAll('button')).toHaveLength(0)
    expect(wrapper.find('[data-scroll-region]').exists()).toBe(true)
  })
  it('进入正式发布后即使失败也只允许原批次重试', async () => {
    state.workspace.batches.value = [
      { ...batch('failed'), phase: 'publish', error: { message: '正式对象上传失败，尚未提交目录' } }
    ]
    wrapper = mount(ImageScheduleView, { global: { stubs } })
    await flushPromises()
    expect(
      wrapper
        .find('article')
        .findAll('button')
        .map(button => button.text())
    ).toEqual(['重试此批'])
    await wrapper.find('article button').trigger('click')
    expect(state.workspace.updateBatch).toHaveBeenCalledWith(
      'retry',
      expect.objectContaining({ id: 'failed' }),
      undefined
    )
  })
  it('默认时间交给服务端，人工确认后才能提交固定批次', async () => {
    wrapper = mount(ScheduleDialog, {
      props: { modelValue: true, files: [{ id: 'one', name: '山川.jpg', targetL1: '风景' }] },
      global: { stubs }
    })
    const submit = wrapper.find('.schedule-button--primary')
    expect(submit.attributes('disabled')).toBeDefined()
    await wrapper.find('input[type=checkbox]').setValue(true)
    await submit.trigger('click')
    expect(wrapper.emitted('confirm')[0][0]).toEqual({ reviewed: true, scheduledAt: undefined })
    expect(wrapper.find('select').exists()).toBe(false)
  })
})
