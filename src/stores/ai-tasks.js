import { computed, ref, toRaw } from 'vue'
import { defineStore } from 'pinia'
import { AI_PROVIDER } from '@/services/ai/model'
import {
  clearAiTaskRecords,
  deleteAiTaskRecord,
  formatTaskStorageError,
  listAiTaskRecords,
  putAiTaskRecord
} from '@/services/ai/task-storage'

export const AI_TASK_STATUS = Object.freeze({
  QUEUED: 'queued',
  ANALYZING: 'analyzing',
  RETRYING: 'retrying',
  COMPLETED: 'completed',
  FAILED: 'failed'
})

function generateTaskId() {
  return `ai_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`
}

// 持久化只接受任务业务字段，凭据和请求地址始终留在当前会话中。
const TASK_FIELDS = [
  'id',
  'fileId',
  'fileName',
  'fileType',
  'fileLastModified',
  'blob',
  'localSource',
  'fileHash',
  'originalSize',
  'compressed',
  'series',
  'provider',
  'modelKey',
  'status',
  'attempts',
  'maxAttempts',
  'error',
  'result',
  'retryAt',
  'createdAt',
  'updatedAt',
  'startedAt',
  'finishedAt'
]

function taskRecord(record) {
  const source = toRaw(record)
  const task = Object.fromEntries(
    TASK_FIELDS.filter(key => key in source).map(key => [key, toRaw(source[key])])
  )
  if (task.localSource) {
    const source = toRaw(task.localSource)
    const fields = ['collectorId', 'batchId', 'sourceItemId', 'sha256']
    if (fields.every(key => typeof source[key] === 'string' && source[key]))
      task.localSource = Object.fromEntries(fields.map(key => [key, source[key]]))
    else delete task.localSource
  }
  return task
}

export const useAiTasksStore = defineStore('ai-tasks', () => {
  const tasks = ref([])
  const concurrency = ref(5)
  const initialized = ref(false)
  const persistenceWarning = ref('')

  const queuedTasks = computed(() =>
    tasks.value.filter(task => task.status === AI_TASK_STATUS.QUEUED)
  )
  const activeTasks = computed(() =>
    tasks.value.filter(task =>
      [AI_TASK_STATUS.ANALYZING, AI_TASK_STATUS.RETRYING].includes(task.status)
    )
  )
  const completedTasks = computed(() =>
    tasks.value.filter(task => task.status === AI_TASK_STATUS.COMPLETED)
  )
  const failedTasks = computed(() =>
    tasks.value.filter(task => task.status === AI_TASK_STATUS.FAILED)
  )
  const pendingCount = computed(() => queuedTasks.value.length + activeTasks.value.length)

  const taskByFileId = computed(() => {
    const map = new Map()
    for (const task of tasks.value) {
      if (task.fileId && !map.has(task.fileId)) {
        map.set(task.fileId, task)
      }
    }
    return map
  })

  const sortedQueuedTasks = computed(() =>
    queuedTasks.value.slice().sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))
  )

  const queuedPositionByFileId = computed(() => {
    const map = new Map()
    sortedQueuedTasks.value.forEach((task, index) => {
      if (task.fileId) map.set(task.fileId, index + 1)
    })
    return map
  })

  const queuedPositionByTaskId = computed(() => {
    const map = new Map()
    sortedQueuedTasks.value.forEach((task, index) => {
      if (task.id) map.set(task.id, index + 1)
    })
    return map
  })

  function sortTasks() {
    tasks.value.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))
  }

  async function initialize() {
    if (initialized.value) return tasks.value

    try {
      const records = await listAiTaskRecords()
      const now = Date.now()
      tasks.value = records.map(record => {
        const next = taskRecord(record)
        const pending = [
          AI_TASK_STATUS.QUEUED,
          AI_TASK_STATUS.ANALYZING,
          AI_TASK_STATUS.RETRYING
        ].includes(record.status)
        if (pending) {
          next.status = AI_TASK_STATUS.QUEUED
          next.retryAt = null
          next.error = null
        }
        if (pending || Object.keys(next).length !== Object.keys(record).length) {
          next.updatedAt = now
        }
        return next
      })

      await Promise.all(
        tasks.value
          .filter(task => task.updatedAt === now)
          .map(task =>
            putAiTaskRecord(taskRecord(task)).catch(error => {
              persistenceWarning.value = formatTaskStorageError(error)
            })
          )
      )
      sortTasks()
    } catch (error) {
      persistenceWarning.value = formatTaskStorageError(error)
    } finally {
      initialized.value = true
    }

    return tasks.value
  }

  async function createTask({
    fileId,
    file,
    series,
    localSource,
    fileHash,
    originalSize,
    compressed
  }) {
    const now = Date.now()
    const task = taskRecord({
      id: generateTaskId(),
      fileId,
      fileName: file.name,
      fileType: file.type,
      fileLastModified: file.lastModified || now,
      blob: file,
      ...(localSource ? { localSource } : {}),
      ...(fileHash ? { fileHash } : {}),
      originalSize: originalSize ?? file.size,
      compressed: Boolean(compressed),
      series,
      provider: AI_PROVIDER,
      modelKey: '',
      status: AI_TASK_STATUS.QUEUED,
      attempts: 0,
      maxAttempts: 3,
      error: null,
      result: null,
      retryAt: null,
      createdAt: now,
      updatedAt: now,
      startedAt: null,
      finishedAt: null
    })

    tasks.value.push(task)
    sortTasks()

    try {
      await putAiTaskRecord(task)
    } catch (error) {
      persistenceWarning.value = formatTaskStorageError(error)
    }

    return task
  }

  async function updateTask(id, patch) {
    const index = tasks.value.findIndex(task => task.id === id)
    if (index < 0) return null

    const next = taskRecord({
      ...tasks.value[index],
      ...patch,
      id,
      updatedAt: Date.now()
    })
    tasks.value[index] = next

    try {
      await putAiTaskRecord(next)
    } catch (error) {
      persistenceWarning.value = formatTaskStorageError(error)
    }

    return next
  }

  async function retryTask(id) {
    const task = tasks.value.find(item => item.id === id)
    if (!task) return null

    return updateTask(id, {
      status: AI_TASK_STATUS.QUEUED,
      attempts: 0,
      error: null,
      retryAt: null,
      finishedAt: null
    })
  }

  async function removeTask(id) {
    tasks.value = tasks.value.filter(task => task.id !== id)
    try {
      await deleteAiTaskRecord(id)
    } catch (error) {
      persistenceWarning.value = formatTaskStorageError(error)
    }
  }

  async function removeTasksByFileIds(fileIds) {
    const ids = tasks.value.filter(task => fileIds.includes(task.fileId)).map(task => task.id)
    await Promise.all(ids.map(removeTask))
  }

  async function clearFinished() {
    const finishedIds = tasks.value
      .filter(task => [AI_TASK_STATUS.COMPLETED, AI_TASK_STATUS.FAILED].includes(task.status))
      .map(task => task.id)
    await Promise.all(finishedIds.map(removeTask))
  }

  async function clearAll() {
    tasks.value = []
    try {
      await clearAiTaskRecords()
    } catch (error) {
      persistenceWarning.value = formatTaskStorageError(error)
    }
  }

  function getTaskByFileId(fileId) {
    return taskByFileId.value.get(fileId) || null
  }

  return {
    tasks,
    concurrency,
    initialized,
    persistenceWarning,
    queuedTasks,
    activeTasks,
    completedTasks,
    failedTasks,
    pendingCount,
    taskByFileId,
    queuedPositionByFileId,
    queuedPositionByTaskId,
    initialize,
    createTask,
    updateTask,
    retryTask,
    removeTask,
    removeTasksByFileIds,
    clearFinished,
    clearAll,
    getTaskByFileId
  }
})
