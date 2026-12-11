import { ensure, HttpError, safeMessage } from '../video/domain.mjs'
import { githubRequest } from '../video/auth.mjs'
import { imageRepository, repositoryKey, presentBatch, scheduleTime, validateBatch, verifyPrepared } from './domain.mjs'
import { ImageStore } from './store.mjs'

export function dispatchImages(env, githubFetch = fetch) {
  return githubRequest(env, `/repos/${env.GITHUB_OWNER}/${env.WORKFLOW_REPO}/dispatches`, { method: 'POST', body: JSON.stringify({ event_type: 'process-image-batches', client_payload: {} }) }, undefined, githubFetch)
}
export async function imagePublicApi({ request, path, body, owner, env, storage, now, wake }) {
  const store = new ImageStore(env.DB, now); const repository = imageRepository(env); const method = request.method
  const query = new URL(request.url).searchParams
  if (['owner', 'repo', 'branch'].some(key => query.has(key))) ensure(['owner', 'repo', 'branch'].every(key => query.get(key) === repository[key]), '预约仓库与当前服务配置不符', 403, 'REPOSITORY_MISMATCH')
  if (path === '/image/batches' && method === 'GET') return { batches: (await store.list(repository)).map(presentBatch) }
  if (path === '/image/batches' && method === 'POST') {
    const source = validateBatch(body, env)
    const manifest = new TextEncoder().encode(JSON.stringify({ ...source, requestedTime: body.scheduledAt === undefined ? null : body.scheduledAt }))
    ensure(manifest.byteLength <= 1024 * 1024, '批次描述与审核信息总量超过1 MiB，请拆分批次', 413, 'MANIFEST_TOO_LARGE')
    const fingerprint = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', manifest)), byte => byte.toString(16).padStart(2, '0')).join('')
    const previous = await store.idempotent(repository, owner, body.idempotencyKey)
    if (previous) {
      ensure(previous._fingerprint === fingerprint, '上传标识已用于不同的冻结清单', 409, 'IDEMPOTENCY_CONFLICT')
      return presentBatch(previous)
    }
    const time = scheduleTime(body.scheduledAt, now())
    const id = crypto.randomUUID()
    const batch = { id, owner, repository, status: 'uploading', files: source.files.map(file => ({ ...file, sourceKey: `scheduled-images/${id}/${file.id}/source` })), _fingerprint: fingerprint }
    try { return { _httpStatus: 201, ...presentBatch(await store.insert(batch, body.idempotencyKey, time)) } }
    catch (error) {
      const winner = await store.idempotent(repository, owner, body.idempotencyKey)
      if (!winner) throw error
      ensure(winner._fingerprint === fingerprint, '上传标识已用于不同的冻结清单', 409, 'IDEMPOTENCY_CONFLICT')
      return presentBatch(winner)
    }
  }
  const match = path.match(/^\/image\/batches\/([a-zA-Z0-9-]+)(?:\/(upload|complete|schedule|cancel|retry|receipt))?$/)
  ensure(match, '图片接口不存在', 404, 'NOT_FOUND')
  const [, id, action] = match
  let batch = await store.get(id)
  ensure(batch && batch._repositoryKey === repositoryKey(repository), '预约批次不存在', 404, 'NOT_FOUND')
  if (!action && method === 'GET') return presentBatch(batch)
  if (action === 'receipt' && method === 'GET') {
    ensure(batch.verifiedAt && batch.result, '源图片尚未通过云端完整解码和哈希验证', 409, 'NOT_VERIFIED')
    ensure(!batch.materialsCleanedAt && batch.status !== 'cancelled', '私有暂存已清理或批次已取消', 409, 'MATERIALS_UNAVAILABLE')
    for (const file of batch.files) ensure((await storage.head(file.sourceKey))?.size === file.size, '已验证的源文件已不存在或大小不符', 409, 'MATERIALS_UNAVAILABLE')
    return { id: batch.id, repository: batch.repository, verifiedAt: batch.verifiedAt, files: batch.files.map(file => ({ id: file.id, name: file.name, size: file.size, sha256: file.sha256, sourceKey: file.sourceKey, ...(file.localSource ? { localSource: file.localSource } : {}) })) }
  }
  if (action === 'upload' && method === 'POST') {
    ensure(batch.status === 'uploading', '当前批次不能继续上传', 409)
    ensure(Array.isArray(body.fileIds) && body.fileIds.length > 0 && body.fileIds.length <= batch.files.length && new Set(body.fileIds).size === body.fileIds.length, '请选择当前批次图片')
    return { files: await Promise.all(body.fileIds.map(async id => {
      const file = batch.files.find(item => item.id === id)
      ensure(file, '图片不属于当前冻结清单')
      const uploaded = (await storage.head(file.sourceKey))?.size === file.size
      return { id, uploaded, url: uploaded ? null : await storage.sign(file.sourceKey, 'PUT') }
    })) }
  }
  if (action === 'complete' && method === 'POST') {
    if (batch.status !== 'uploading') return presentBatch(batch)
    for (const file of batch.files) ensure((await storage.head(file.sourceKey))?.size === file.size, '部分图片尚未上传完成，请重试未完成的图片', 409, 'UPLOAD_INCOMPLETE')
    batch.status = 'queued'; batch.stage = 'preparation'
    batch = await store.save(batch, batch.revision)
    wake(); return presentBatch(batch)
  }
  if (action === 'schedule' && method === 'PATCH') {
    ensure(body.revision === batch.revision, '排期已更新，请刷新后重试', 409, 'REVISION_CONFLICT')
    ensure(batch.phase !== 'publish' && !batch._leaseToken && !['cancelled', 'published'].includes(batch.status), '当前批次不能改期', 409)
    return presentBatch(await store.reschedule(batch, scheduleTime(body.scheduledAt, now())))
  }
  if (action === 'cancel' && method === 'POST') {
    ensure(body.revision === batch.revision, '批次已更新，请刷新后重试', 409, 'REVISION_CONFLICT')
    ensure(batch.phase !== 'publish' && !batch._leaseToken && !['cancelled', 'published'].includes(batch.status), '已进入正式发布或正在处理的批次不能取消', 409)
    batch.status = 'cancelled'; batch.cancelledAt = new Date(now()).toISOString()
    return presentBatch(await store.save(batch, batch.revision))
  }
  if (action === 'retry' && method === 'POST') {
    ensure(batch.status === 'failed' && !batch._leaseToken, '当前批次不能重试', 409)
    batch.status = batch.resumePhase === 'publish' ? 'scheduled' : 'queued'
    batch = await store.save(batch, batch.revision)
    wake(); return presentBatch(batch)
  }
  throw new HttpError(404, 'NOT_FOUND', '图片接口不存在')
}

export async function imageInternalApi({ request, path, body, env, storage, now }) {
  const store = new ImageStore(env.DB, now); const repository = imageRepository(env)
  ensure(request.method === 'POST', '请求方法无效', 405)
  if (path === '/internal/image/claim') {
    ensure(/^\d{1,30}$/.test(String(body.runId || '')), 'Actions运行标识无效')
    const claim = await store.claim(repository, String(body.runId))
    return claim ? { ...claim, task: presentBatch(claim.task) } : { task: null }
  }
  const match = path.match(/^\/internal\/image\/batches\/([a-zA-Z0-9-]+)\/(heartbeat|objects|prepared|progress|complete|fail|mirrors)$/)
  ensure(match, '内部图片接口不存在', 404, 'NOT_FOUND')
  const [, id, action] = match
  let batch = await store.get(id)
  ensure(batch && batch._repositoryKey === repositoryKey(repository), '预约批次不存在', 404)
  const token = body.leaseToken
  ensure(token && batch._leaseToken === token && batch._leaseUntil > now(), '任务租约失效', 409, 'LEASE_LOST')
  if (action === 'heartbeat') { await store.heartbeat(id, token); return { ok: true } }
  if (action === 'objects') {
    return { files: await Promise.all(batch.files.map(async file => {
      const prepared = batch.result?.files.find(item => item.id === file.id)
      const base = `scheduled-images/${batch.id}/${file.id}`
      return { ...file, sourceUrl: await storage.sign(file.sourceKey, 'GET'), ...(batch.phase === 'prepare' ? { thumbnailUploadUrl: await storage.sign(`${base}/thumbnail.webp`, 'PUT'), previewUploadUrl: await storage.sign(`${base}/preview.webp`, 'PUT') } : {}), ...(prepared ? { thumbnailUrl: await storage.sign(prepared.thumbnail.key, 'GET'), ...(prepared.preview ? { previewUrl: await storage.sign(prepared.preview.key, 'GET') } : {}) } : {}) }
    })) }
  }
  if (action === 'prepared') {
    ensure(batch.status === 'preparing' && batch.phase === 'prepare', '当前批次不在准备阶段', 409)
    batch.result = await verifyPrepared(body.result, batch, storage)
    batch.verifiedAt = new Date(now()).toISOString(); batch.status = 'scheduled'; batch.stage = 'scheduled'
    batch._leaseToken = null; batch._leaseUntil = null; delete batch.error
    return presentBatch(await store.save(batch, batch.revision, token))
  }
  if (action === 'fail') return presentBatch(await store.fail(batch, { stage: String(body.stage || batch.stage).slice(0, 60), message: safeMessage(body.message) }))
  ensure(batch.phase === 'publish' && ['publishing', 'deploying'].includes(batch.status), '批次尚未进入正式发布', 409)
  if (action === 'mirrors') {
    ensure(batch.metadataCommitSha, '先保存目录提交检查点，再上传公开镜像', 409)
    const allowed = new Set(batch.files.flatMap(file => [`data/${file.series}.json`, `data/${file.series}/index.json`, `data/${file.series}/latest.json`, `data/${file.series}/${file.category}.json`]))
    ensure(Array.isArray(body.objects) && body.objects.length > 0 && body.objects.length <= 110 && new Set(body.objects.map(item => item.key)).size === body.objects.length && body.objects.every(item => allowed.has(item.key) && item.contentType === 'application/json'), '镜像清单不属于当前批次分类')
    return { objects: await Promise.all(body.objects.map(item => storage.sign(item.key, 'PUT', true).then(url => ({ key: item.key, url })))) }
  }
  if (action === 'progress') {
    if (body.status !== undefined) { ensure(['publishing', 'deploying'].includes(body.status), '发布阶段无效'); batch.status = body.status }
    ensure((body.metadataCommitSha !== undefined) === (body.publishedAt !== undefined), '目录提交与首次发布时间必须一起提供')
    if (body.publishedAt !== undefined) {
      const time = Date.parse(body.publishedAt)
      ensure(typeof body.publishedAt === 'string' && Number.isFinite(time) && new Date(time).toISOString() === body.publishedAt, '首次发布时间必须为有效UTC ISO时间')
      ensure(!batch.publishedAt || batch.publishedAt === body.publishedAt, '首次发布时间已冻结，不能覆盖', 409)
      batch.publishedAt = body.publishedAt
    }
    for (const key of ['metadataCommitSha', 'dataSha']) if (body[key] !== undefined) {
      ensure(/^[a-f0-9]{40,64}$/.test(body[key]), '提交SHA无效')
      ensure(!batch[key] || batch[key] === body[key], '提交检查点已经冻结，不能覆盖', 409)
      batch[key] = body[key]
    }
    if (body.deploymentRunId !== undefined) { ensure(/^\d{1,30}$/.test(String(body.deploymentRunId)), '部署运行标识无效'); batch.deploymentRunId = String(body.deploymentRunId) }
    if (body.stage !== undefined) { ensure(['publication', 'metadata', 'release', 'mirror', 'mirrors', 'deployment'].includes(body.stage), '发布检查点无效'); batch.stage = body.stage }
    return presentBatch(await store.save(batch, batch.revision, token))
  }
  if (action === 'complete') {
    ensure(batch.verifiedAt && batch.publishedAt && batch.metadataCommitSha && batch.metadataCommitSha === body.metadataCommitSha && /^[a-f0-9]{40,64}$/.test(body.dataSha || '') && (!batch.dataSha || batch.dataSha === body.dataSha) && typeof body.deploymentId === 'string' && body.deploymentId.length > 0 && body.deploymentId.length <= 150, '缺少与检查点一致的实际部署结果', 409)
    Object.assign(batch, { status: 'published', stage: 'published', dataSha: body.dataSha, deploymentId: body.deploymentId, deployedAt: new Date(now()).toISOString(), _leaseToken: null, _leaseUntil: null })
    delete batch.error
    return presentBatch(await store.finish(batch, token))
  }
  throw new HttpError(404, 'NOT_FOUND', '内部图片接口不存在')
}
