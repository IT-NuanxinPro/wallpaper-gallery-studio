import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ auth: {}, config: {} }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => state.auth }))
vi.mock('@/stores/config', () => ({ useConfigStore: () => state.config }))
vi.mock('@/features/local-collection/availability', () => ({
  isLocalCollectionEnabled: () => true
}))
vi.mock('@/features/local-collection/LocalCollectionView.vue', () => ({ default: {} }))
vi.mock('@/views/UploadView.vue', () => ({ default: {} }))
vi.mock('@/views/LoginView.vue', () => ({ default: {} }))
vi.mock('vue-router', async importOriginal => {
  const actual = await importOriginal()
  return { ...actual, createWebHistory: actual.createMemoryHistory }
})

let router
beforeEach(async () => {
  vi.resetModules()
  state.auth = {
    isAuthenticated: true,
    permissionChecked: false,
    checkPermission: vi.fn().mockResolvedValue('write')
  }
  state.config = { isConfigured: true, config: { owner: 'example', repo: 'wallpapers' } }
  router = (await import('./index')).default
})

describe('本地采集路由', () => {
  it('直接打开采集页不触发远端仓库权限检查', async () => {
    await router.push('/local-collection')
    expect(router.currentRoute.value.name).toBe('LocalCollection')
    expect(state.auth.checkPermission).not.toHaveBeenCalled()
  })

  it('直接打开上传页仍预取远端仓库权限', async () => {
    await router.push('/upload')
    expect(router.currentRoute.value.name).toBe('Upload')
    expect(state.auth.checkPermission).toHaveBeenCalledExactlyOnceWith('example', 'wallpapers')
  })

  it('未配置仓库时采集页仍进入初始化设置', async () => {
    state.config.isConfigured = false
    await router.push('/local-collection')
    expect(router.currentRoute.value.name).toBe('Login')
    expect(router.currentRoute.value.query).toEqual({ setup: '1', redirect: '/local-collection' })
    expect(state.auth.checkPermission).not.toHaveBeenCalled()
  })

  it('未登录时采集页仍要求登录', async () => {
    state.auth.isAuthenticated = false
    await router.push('/local-collection')
    expect(router.currentRoute.value.name).toBe('Login')
    expect(router.currentRoute.value.query).toEqual({ redirect: '/local-collection' })
    expect(state.auth.checkPermission).not.toHaveBeenCalled()
  })
})
