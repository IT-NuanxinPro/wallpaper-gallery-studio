import { useAuthStore } from '@/stores/auth'
import { useConfigStore } from '@/stores/config'
import { createImageScheduleApi } from './api'
import { createImageScheduleCache } from './cache'
import { createImageScheduleWorkspace } from './workspace'
import { isLocalCollectionEnabled } from '@/features/local-collection/availability'

const workspaces = new Map()
export function useImageSchedule() {
  const auth = useAuthStore()
  const config = useConfigStore().config
  const repository = { owner: config.owner, repo: config.repo, branch: config.branch }
  const baseUrl =
    import.meta.env.VITE_IMAGE_API_URL ||
    config.videoApiUrl ||
    import.meta.env.VITE_VIDEO_API_URL ||
    ''
  const key = JSON.stringify([repository, baseUrl])
  if (!workspaces.has(key)) {
    const receiptKey = `studio-scheduled-receipts:${key}`
    const queuedReceipts = new Set(JSON.parse(localStorage.getItem(receiptKey) || '[]'))
    workspaces.set(
      key,
      createImageScheduleWorkspace({
        repository,
        api: createImageScheduleApi({ baseUrl, repository, getToken: () => auth.token }),
        cache: createImageScheduleCache(repository),
        async onVerified(batch) {
          if (!import.meta.env.DEV || !isLocalCollectionEnabled()) return
          const { queueCollectorScheduledReceipts, flushCollectorReceipts } =
            await import('@/features/local-collection/receipts')
          if (!queuedReceipts.has(batch.id)) {
            queueCollectorScheduledReceipts(batch)
            queuedReceipts.add(batch.id)
            localStorage.setItem(receiptKey, JSON.stringify([...queuedReceipts]))
          }
          const result = await flushCollectorReceipts({ token: auth.token })
          if (result.errors.length) throw new Error(`本地清理待重试：${result.errors.join('；')}`)
        }
      })
    )
  }
  return workspaces.get(key)
}
