import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

vi.mock('@/services/ai/task-storage', () => ({
  clearAiTaskRecords: vi.fn(async () => {}),
  deleteAiTaskRecord: vi.fn(async () => {}),
  formatTaskStorageError: vi.fn(err => String(err)),
  listAiTaskRecords: vi.fn(async () => []),
  putAiTaskRecord: vi.fn(async () => {})
}))

import { AI_TASK_STATUS, useAiTasksStore } from './ai-tasks'

describe('useAiTasksStore 队列与索引映射', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('按 createdAt 预计算 O(1) 排队序号 Map 与 fileId 索引', () => {
    const store = useAiTasksStore()
    store.tasks = [
      { id: 't3', fileId: 'f3', status: AI_TASK_STATUS.QUEUED, createdAt: 300 },
      { id: 't1', fileId: 'f1', status: AI_TASK_STATUS.ANALYZING, createdAt: 100 },
      { id: 't2', fileId: 'f2', status: AI_TASK_STATUS.QUEUED, createdAt: 200 },
      { id: 't4', fileId: 'f4', status: AI_TASK_STATUS.COMPLETED, createdAt: 50 }
    ]

    expect(store.getTaskByFileId('f2')?.id).toBe('t2')
    expect(store.getTaskByFileId('missing')).toBeNull()

    expect(store.queuedPositionByFileId.get('f2')).toBe(1)
    expect(store.queuedPositionByFileId.get('f3')).toBe(2)
    expect(store.queuedPositionByFileId.has('f1')).toBe(false)
    expect(store.queuedPositionByFileId.has('f4')).toBe(false)

    expect(store.queuedPositionByTaskId.get('t2')).toBe(1)
    expect(store.queuedPositionByTaskId.get('t3')).toBe(2)
  })
})
