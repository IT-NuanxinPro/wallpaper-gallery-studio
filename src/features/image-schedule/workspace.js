import { ref, shallowRef, toRaw } from 'vue'
import { freezeImageManifest } from './domain'
import { sha256Hex } from '@/utils/file-hash'

export async function putImageSource(url, file) {
  const response = await fetch(url, {
    method: 'PUT',
    headers: { 'Content-Type': file.type },
    body: file
  })
  if (!response.ok) throw new Error(`原图上传失败（${response.status}），可继续原批次`)
}

export function createImageScheduleWorkspace({
  api,
  repository,
  cache,
  putFile = putImageSource,
  onVerified = async () => {},
  makeId = () => crypto.randomUUID()
}) {
  const batches = shallowRef([])
  const sessions = shallowRef([])
  const busy = ref(false)
  const loading = ref(false)
  const error = ref('')
  let refreshError = ''
  let sessionsLoaded = false
  const progress = ref({ completed: 0, total: 0 })
  const upsert = batch => {
    batches.value = [batch, ...batches.value.filter(item => item.id !== batch.id)]
  }
  async function save(session) {
    await cache.save(toRaw(session))
    sessions.value = [
      session,
      ...sessions.value.filter(item => item.idempotencyKey !== session.idempotencyKey)
    ]
  }
  async function refresh() {
    loading.value = true
    try {
      if (!sessionsLoaded) {
        const stored = await cache.list()
        sessions.value = [
          ...sessions.value,
          ...stored.filter(
            record =>
              !sessions.value.some(session => session.idempotencyKey === record.idempotencyKey)
          )
        ]
        sessionsLoaded = true
      }
      if (!api.configured) return
      const result = await api.listBatches()
      for (const session of sessions.value) {
        if (session.batchId && !result.batches.some(batch => batch.id === session.batchId)) {
          result.batches.push(await api.getBatch(session.batchId))
        }
      }
      batches.value = result.batches
      for (const batch of result.batches) {
        if (batch.verifiedAt || batch.status === 'cancelled') {
          for (const session of sessions.value.filter(item => item.batchId === batch.id)) {
            await cache.remove(session.idempotencyKey)
            sessions.value = sessions.value.filter(
              item => item.idempotencyKey !== session.idempotencyKey
            )
          }
        }
        if (batch.verifiedAt && batch.files.some(file => file.localSource)) await onVerified(batch)
      }
      if (error.value === refreshError) error.value = ''
      refreshError = ''
    } catch (failure) {
      refreshError = failure.message
      error.value = failure.message
      throw failure
    } finally {
      loading.value = false
    }
  }
  async function uploadSession(session) {
    let batch = session.batchId
      ? await api.getBatch(session.batchId)
      : await api.createBatch(session.manifest)
    session.batchId = batch.id
    await save(session)
    upsert(batch)
    if (batch.status !== 'uploading') return batch
    const signed = await api.getUpload(
      batch.id,
      session.manifest.files.map(file => file.id)
    )
    const missing = signed.files.filter(file => !file.uploaded)
    const sources = new Map(session.sources.map(source => [source.id, source.file]))
    progress.value = {
      completed: signed.files.length - missing.length,
      total: session.manifest.files.length
    }
    let cursor = 0
    let failure
    async function uploadNext() {
      while (cursor < missing.length && !failure) {
        const item = missing[cursor++]
        try {
          const file = sources.get(item.id)
          if (!file) throw new Error('本机缺少原图，请重新选择同一文件后续传')
          await putFile(item.url, file)
          progress.value = { ...progress.value, completed: progress.value.completed + 1 }
        } catch (error) {
          failure = error
        }
      }
    }
    await Promise.all([uploadNext(), uploadNext()])
    if (failure) throw failure
    batch = await api.complete(batch.id)
    upsert(batch)
    return batch
  }
  async function perform(action) {
    if (busy.value) throw new Error('当前批次正在提交，请稍候')
    busy.value = true
    error.value = ''
    progress.value = { completed: 0, total: 0 }
    try {
      return await action()
    } catch (failure) {
      error.value = failure.message
      throw failure
    } finally {
      busy.value = false
    }
  }
  function resume(session) {
    return perform(() => uploadSession(session))
  }
  async function attachSources(batch, files) {
    if (!files.length) return
    const existing = sessions.value.find(session => session.batchId === batch.id)
    const sources = new Map((existing?.sources || []).map(source => [source.id, source]))
    for (const file of files) {
      const hash = await sha256Hex(await file.arrayBuffer())
      const matching = batch.files.filter(item => item.sha256 === hash && item.size === file.size)
      if (!matching.length) throw new Error(`${file.name} 与原批次不匹配，请选择原图`)
      for (const item of matching) sources.set(item.id, { id: item.id, file })
    }
    const session = {
      ...existing,
      idempotencyKey: existing?.idempotencyKey || batch.idempotencyKey || batch.id,
      batchId: batch.id,
      manifest: { repository: batch.repository, files: batch.files },
      sources: [...sources.values()]
    }
    await save(session)
    return session
  }
  function submit(files, { reviewed, scheduledAt, onFrozen } = {}) {
    return perform(async () => {
      api.assertReady()
      const idempotencyKey = makeId()
      const manifest = freezeImageManifest(files, repository, reviewed, scheduledAt, idempotencyKey)
      const session = {
        idempotencyKey,
        manifest,
        createdAt: new Date().toISOString(),
        sources: files.map(file => ({ id: file.id, file: toRaw(file.file) }))
      }
      await save(session)
      onFrozen?.(manifest.files.map(file => file.id))
      return uploadSession(session)
    })
  }
  function updateBatch(action, batch, scheduledAt) {
    return perform(async () => {
      const updated =
        action === 'reschedule'
          ? await api.reschedule(batch.id, batch.revision, scheduledAt)
          : await api[action](batch.id, batch.revision)
      upsert(updated)
      return updated
    })
  }
  return {
    api,
    batches,
    sessions,
    busy,
    loading,
    error,
    progress,
    refresh,
    submit,
    resume,
    attachSources,
    updateBatch
  }
}
