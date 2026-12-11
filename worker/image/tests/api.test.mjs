import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createVideoWorker } from '../../video/index.mjs'
import { memoryD1, fakeStorage } from '../../video/tests/helpers.mjs'
import { ImageStore } from '../store.mjs'

const repository = { owner: 'owner', repo: 'images', branch: 'main' }
const file = { id: 'file-1', name: '山景.png', size: 42, sha256: 'a'.repeat(64), contentType: 'image/png', series: 'desktop', category: '风景', subcategory: '山川', ai: { description: '雪山', keywords: ['山'] } }
async function fixture() {
  let time = Date.parse('2026-12-11T06:00:00Z'); let runStatus = 'in_progress'
  const db = memoryD1(); const migration = new URL('../../video/migrations/0002_scheduled_image_batches.sql', import.meta.url)
  for (const sql of readFileSync(migration, 'utf8').split(';').map(s => s.trim()).filter(Boolean)) await db.prepare(sql).run()
  const transaction = db.batch.bind(db); let pending = Promise.resolve()
  db.batch = statements => { const next = pending.then(() => transaction(statements)); pending = next.catch(() => {}); return next }
  const storage = fakeStorage()
  const env = { DB: db, IMAGE_SCHEDULE_ENABLED: 'true', GITHUB_OWNER: 'owner', IMAGE_REPO: 'images', IMAGE_BRANCH: 'main', WORKFLOW_REPO: 'workflow', GITHUB_DISPATCH_TOKEN: 'server', VIDEO_SERVICE_TOKEN: 'secret' }
  const worker = createVideoWorker({ now: () => time, storageFactory: () => storage, githubFetch: async url => url.endsWith('/dispatches') ? new Response(null, { status: 204 }) : Response.json(url.includes('/actions/runs/') ? { status: runStatus } : url.endsWith('/user') ? { login: 'alice' } : { permissions: { push: true } }) })
  const call = async (path, body, method = body === undefined ? 'GET' : 'POST') => {
    const response = await worker.fetch(new Request('https://api.example' + path, { method, headers: { ...(path.startsWith('/internal/') ? { 'X-Video-Service-Token': 'secret' } : { Authorization: 'Bearer user' }), 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), env, { waitUntil() {} })
    return { status: response.status, body: await response.json() }
  }
  const create = async (key, extra = {}) => call('/image/batches', { idempotencyKey: key, repository, files: [file], ...extra })
  const claim = async () => { const result = await call('/internal/image/claim', { runId: '100' }); assert.equal(result.status, 200, JSON.stringify(result.body)); return result.body }
  const prepare = async batch => {
    for (const source of batch.files) storage.objects.set(source.sourceKey, { size: source.size })
    assert.equal((await call(`/image/batches/${batch.id}/complete`, {})).body.status, 'queued')
    const lease = await claim(); assert.equal(lease.task.id, batch.id); assert.equal(lease.phase, 'prepare')
    const files = batch.files.map(source => ({ id: source.id, sha256: source.sha256, size: source.size, format: 'png', resolution: { width: 1920, height: 1080 }, thumbnail: { key: `scheduled-images/${batch.id}/${source.id}/thumbnail.webp`, size: 12, sha256: 'b'.repeat(64) } }))
    for (const result of files) storage.objects.set(result.thumbnail.key, { size: 12 })
    const completed = await call(`/internal/image/batches/${batch.id}/prepared`, { leaseToken: lease.leaseToken, result: { files } })
    assert.equal(completed.status, 200, JSON.stringify(completed.body))
    return completed.body
  }
  return { env, db, storage, worker, call, create, claim, prepare, setTime: value => { time = Date.parse(value) }, setRun: value => { runStatus = value }, sweep: () => worker.scheduled({}, env) }
}

test('creation freezes the file list, defaults to tomorrow Shanghai 09:00, and allocates concurrent days', async () => {
  const f = await fixture()
  const results = await Promise.all(Array.from({ length: 10 }, (_, n) => f.create('batch-' + n)))
  assert.ok(results.every(result => result.status === 201), JSON.stringify(results[0]))
  assert.equal(new Set(results.map(result => result.body.scheduledAt)).size, 10)
  assert.equal(results[0].body.scheduledAt, '2026-12-12T01:00:00.000Z')
  assert.equal((await f.create('batch-0')).body.id, results[0].body.id)
  assert.equal((await f.create('batch-0', { files: [{ ...file, sha256: 'c'.repeat(64) }] })).status, 409)
  assert.equal((await f.create('wrong-repo', { repository: { ...repository, branch: 'elsewhere' } })).status, 403)
  assert.equal((await f.call('/image/batches')).body.batches.length, 10)
})

test('partial uploads stay resumable and only actual verified preparation produces a receipt', async () => {
  const f = await fixture(); const { body: batch } = await f.create('partial', { files: [file, { ...file, id: 'file-2' }] })
  assert.equal((await f.call(`/image/batches/${batch.id}/complete`, {})).status, 409)
  f.storage.objects.set(batch.files[0].sourceKey, { size: 42 })
  const upload = await f.call(`/image/batches/${batch.id}/upload`, { fileIds: ['file-1', 'file-2'] })
  assert.deepEqual(upload.body.files.map(item => item.uploaded), [true, false])
  assert.equal((await f.call(`/image/batches/${batch.id}/receipt`)).status, 409)
  assert.equal((await f.claim()).task, null)
  const ready = await f.prepare(batch)
  assert.equal(ready.status, 'scheduled')
  const receipt = (await f.call(`/image/batches/${batch.id}/receipt`)).body
  assert.ok(receipt.verifiedAt); assert.equal(receipt.files.length, 2); assert.equal(receipt.files[0].sha256, file.sha256)
  assert.equal((await f.claim()).task, null, 'future batches cannot publish')
})

test('prepared rejects a source hash mismatch and arbitrary output prefixes', async () => {
  const f = await fixture(); const { body: batch } = await f.create('bad-prepared')
  f.storage.objects.set(batch.files[0].sourceKey, { size: 42 }); await f.call(`/image/batches/${batch.id}/complete`, {})
  const lease = await f.claim()
  const item = { id: file.id, size: 42, sha256: 'c'.repeat(64), format: 'png', resolution: { width: 2, height: 2 }, thumbnail: { key: `scheduled-images/${batch.id}/${file.id}/thumbnail.webp`, size: 12, sha256: 'b'.repeat(64) } }
  f.storage.objects.set(item.thumbnail.key, { size: 12 })
  assert.equal((await f.call(`/internal/image/batches/${batch.id}/prepared`, { leaseToken: lease.leaseToken, result: { files: [item] } })).status, 409)
  item.sha256 = file.sha256; item.thumbnail.key = 'jobs/video/thumbnail.webp'
  assert.equal((await f.call(`/internal/image/batches/${batch.id}/prepared`, { leaseToken: lease.leaseToken, result: { files: [item] } })).status, 400)
  assert.equal((await f.call(`/image/batches/${batch.id}/receipt`)).status, 409)
})

test('one publish per repository per day survives concurrent claims and failure retries preserve checkpoints', async () => {
  const f = await fixture(); const a = await f.prepare((await f.create('a')).body); const b = await f.prepare((await f.create('b')).body)
  f.setTime('2026-12-12T01:00:00Z')
  const claims = await Promise.all([f.claim(), f.claim()]); const active = claims.find(item => item.task)
  assert.equal(claims.filter(item => item.task).length, 1); assert.equal(active.task.id, a.id); assert.equal(active.phase, 'publish')
  const publishedAt = '2026-12-12T01:00:00.000Z'
  await f.call(`/internal/image/batches/${a.id}/progress`, { leaseToken: active.leaseToken, status: 'deploying', metadataCommitSha: 'a'.repeat(40), publishedAt, dataSha: 'b'.repeat(40), deploymentRunId: '900' })
  await f.call(`/internal/image/batches/${a.id}/fail`, { leaseToken: active.leaseToken, stage: 'deployment', message: 'timeout' })
  assert.equal((await f.call(`/image/batches/${a.id}/retry`, {})).body.scheduledAt, '2026-12-13T01:00:00.000Z')
  assert.equal((await f.call(`/image/batches/${b.id}`)).body.scheduledAt, '2026-12-14T01:00:00.000Z')
  assert.equal((await f.claim()).task, null)
  f.setTime('2026-12-13T01:00:00Z'); const resumed = await f.claim()
  assert.equal(resumed.task.id, a.id); assert.equal(resumed.task.metadataCommitSha, 'a'.repeat(40)); assert.equal(resumed.task.publishedAt, publishedAt)
  assert.equal((await f.call(`/image/batches/${a.id}/cancel`, { revision: resumed.task.revision })).status, 409)
  const done = await f.call(`/internal/image/batches/${a.id}/complete`, { leaseToken: resumed.leaseToken, metadataCommitSha: 'a'.repeat(40), dataSha: 'b'.repeat(40), deploymentId: 'pages-1' })
  assert.equal(done.body.status, 'published'); assert.ok(done.body.deployedAt); assert.equal((await f.claim()).task, null)
})

test('expired leases cannot be stolen until Actions ends and old callbacks lose ownership', async () => {
  const f = await fixture(); const batch = (await f.create('stale')).body
  f.storage.objects.set(batch.files[0].sourceKey, { size: 42 }); await f.call(`/image/batches/${batch.id}/complete`, {})
  const old = await f.claim(); f.setTime('2026-12-11T06:10:00Z')
  await f.sweep(); assert.equal((await f.claim()).task, null)
  f.setRun('completed'); await f.sweep()
  await f.call(`/image/batches/${batch.id}/retry`, {})
  const next = await f.claim(); assert.equal(next.task.id, batch.id); assert.notEqual(next.leaseToken, old.leaseToken)
  assert.equal((await f.call(`/internal/image/batches/${batch.id}/heartbeat`, { leaseToken: old.leaseToken })).status, 409)
})

test('reschedule checks revisions, retains chosen time on conflicts, and cancellation frees its day', async () => {
  const f = await fixture(); const a = (await f.create('a', { scheduledAt: '2026-12-14T15:30:00+08:00' })).body
  const b = (await f.create('b', { scheduledAt: '2026-12-14T15:30:00+08:00' })).body
  assert.equal(b.scheduledAt, '2026-12-15T07:30:00.000Z')
  assert.equal((await f.call(`/image/batches/${a.id}/schedule`, { revision: 0, scheduledAt: '2026-12-20T01:00:00Z' }, 'PATCH')).status, 409)
  assert.equal((await f.call(`/image/batches/${a.id}/cancel`, { revision: a.revision })).body.status, 'cancelled')
  assert.equal((await f.create('c', { scheduledAt: '2026-12-14T15:30:00+08:00' })).body.scheduledAt, a.scheduledAt)
})

test('disabled image feature leaves legacy video creation working', async () => {
  const f = await fixture(); f.env.IMAGE_SCHEDULE_ENABLED = 'false'
  assert.equal((await f.create('disabled')).status, 404)
  assert.equal((await f.call('/video/jobs', { filename: 'movie.mp4', size: 42, sha256: file.sha256, idempotencyKey: 'video' })).status, 201)
})

test('scheduled images reject formats not supported by the existing static pipeline', async () => {
  const f = await fixture()
  for (const ext of ['gif', 'bmp', 'avif', 'tiff']) {
    assert.equal((await f.create('unsupported-' + ext, { files: [{ ...file, name: 'image.' + ext }] })).status, 400)
  }
})

test('local collection keeps the original hash separate from a compressed uploaded image', async () => {
  const f = await fixture()
  const localSource = { collectorId: 'collector', batchId: 'local-batch', sourceItemId: 'source', sha256: 'b'.repeat(64) }
  const result = await f.create('compressed', { files: [{ ...file, localSource }] })
  assert.equal(result.status, 201)
  assert.equal(result.body.files[0].localSource.sha256, localSource.sha256)
  assert.equal(result.body.files[0].sha256, file.sha256)
})

test('public repository queries cannot operate on another repository or omit part of the identity', async () => {
  const f = await fixture(); const a = (await f.create('a')).body
  assert.equal((await f.call('/image/batches?owner=owner&repo=wrong&branch=main')).status, 403)
  assert.equal((await f.call('/image/batches?owner=owner')).status, 403)
  assert.equal((await f.call(`/image/batches/${a.id}?owner=owner&repo=images&branch=other`)).status, 403)
  assert.equal((await f.call(`/image/batches/${a.id}?owner=owner&repo=images&branch=main`)).status, 200)
})

test('a multi-day outage publishes only the oldest batch and reflows the rest to future days', async () => {
  const f = await fixture(); const batches = []
  for (let n = 0; n < 4; n++) batches.push(await f.prepare((await f.create('backlog-' + n)).body))
  f.setTime('2026-12-20T02:00:00Z')
  const lease = await f.claim(); assert.equal(lease.task.id, batches[0].id)
  await f.call(`/internal/image/batches/${lease.task.id}/progress`, { leaseToken: lease.leaseToken, metadataCommitSha: 'a'.repeat(40), publishedAt: '2026-12-20T02:00:00.000Z' })
  await f.call(`/internal/image/batches/${lease.task.id}/complete`, { leaseToken: lease.leaseToken, metadataCommitSha: 'a'.repeat(40), dataSha: 'b'.repeat(40), deploymentId: 'done' })
  assert.equal((await f.claim()).task, null)
  const times = await Promise.all(batches.slice(1).map(async batch => (await f.call(`/image/batches/${batch.id}`)).body.scheduledAt))
  assert.deepEqual(times, ['2026-12-21T01:00:00.000Z', '2026-12-22T01:00:00.000Z', '2026-12-23T01:00:00.000Z'])
})

test('a failed cross-midnight publication retries next day before every deferred batch', async () => {
  const f = await fixture(); const a = await f.prepare((await f.create('a')).body); const b = await f.prepare((await f.create('b')).body)
  f.setTime('2026-12-12T15:59:00Z'); const lease = await f.claim()
  f.setTime('2026-12-12T16:01:00Z')
  assert.equal((await f.call(`/internal/image/batches/${a.id}/heartbeat`, { leaseToken: lease.leaseToken })).status, 200)
  await f.call(`/internal/image/batches/${a.id}/fail`, { leaseToken: lease.leaseToken, stage: 'deployment', message: 'failed after midnight' })
  assert.equal((await f.call(`/image/batches/${a.id}`)).body.scheduledAt, '2026-12-14T01:00:00.000Z')
  assert.equal((await f.call(`/image/batches/${b.id}`)).body.scheduledAt, '2026-12-15T01:00:00.000Z')
  f.setTime('2026-12-14T01:00:00Z')
  assert.equal((await f.claim()).task.id, a.id, 'publish failures retry automatically in the existing batch')
})

test('lost deployment callbacks preserve the original stamp and deployment run on automatic retry', async () => {
  const f = await fixture(); const a = await f.prepare((await f.create('a')).body)
  f.setTime('2026-12-12T01:00:00Z'); const lease = await f.claim()
  const progress = await f.call(`/internal/image/batches/${a.id}/progress`, { leaseToken: lease.leaseToken, metadataCommitSha: 'a'.repeat(40), publishedAt: '2026-12-12T01:00:00.000Z', deploymentRunId: '901', status: 'deploying' })
  assert.equal(progress.status, 200)
  f.setTime('2026-12-12T01:10:00Z'); f.setRun('completed'); await f.sweep()
  f.setTime('2026-12-13T01:00:00Z'); const resumed = await f.claim()
  assert.equal(resumed.task.id, a.id); assert.equal(resumed.task.publishedAt, '2026-12-12T01:00:00.000Z')
  assert.equal(resumed.task.deploymentRunId, '901'); assert.equal(resumed.task.metadataCommitSha, 'a'.repeat(40))
  assert.equal(resumed.task.status, 'deploying')
  assert.equal((await f.call(`/internal/image/batches/${a.id}/complete`, { leaseToken: lease.leaseToken, metadataCommitSha: 'a'.repeat(40), dataSha: 'b'.repeat(40), deploymentId: 'done' })).status, 409)
})

test('cleanup retains scheduled and failed images indefinitely and only deletes completed image prefixes', async () => {
  const f = await fixture(); const keep = await f.prepare((await f.create('keep', { scheduledAt: '2027-03-01T09:00:00+08:00' })).body)
  const failed = (await f.create('failed')).body
  f.storage.objects.set(failed.files[0].sourceKey, { size: 42 }); await f.call(`/image/batches/${failed.id}/complete`, {})
  const lease = await f.claim(); await f.call(`/internal/image/batches/${failed.id}/fail`, { leaseToken: lease.leaseToken, stage: 'preparation', message: 'decoder failed' })
  const cancelled = (await f.create('cancel')).body
  f.storage.objects.set(cancelled.files[0].sourceKey, { size: 42 }); f.storage.objects.set('jobs/video/source', { size: 3 })
  await f.call(`/image/batches/${cancelled.id}/cancel`, { revision: cancelled.revision })
  f.setTime('2027-02-01T01:00:00Z'); await f.sweep()
  assert.equal(await f.storage.head(cancelled.files[0].sourceKey), null)
  assert.equal((await f.storage.head(keep.files[0].sourceKey)).size, 42)
  assert.equal((await f.storage.head(failed.files[0].sourceKey)).size, 42)
  assert.equal((await f.storage.head('jobs/video/source')).size, 3)
  assert.ok((await f.call(`/image/batches/${cancelled.id}`)).body.materialsCleanedAt)
})

test('public uploads enforce batch count and byte limits while mirrored keys stay scoped', async () => {
  const f = await fixture()
  assert.equal((await f.create('empty', { files: [] })).status, 400)
  assert.equal((await f.create('too-many', { files: Array.from({ length: 101 }, (_, n) => ({ ...file, id: 'f' + n })) })).status, 400)
  assert.equal((await f.create('huge', { files: [{ ...file, size: 25 * 1024 * 1024 + 1 }] })).status, 400)
  const a = await f.prepare((await f.create('allowed')).body)
  f.setTime('2026-12-12T01:00:00Z'); const lease = await f.claim()
  const mirrors = objects => f.call(`/internal/image/batches/${a.id}/mirrors`, { leaseToken: lease.leaseToken, objects })
  assert.equal((await mirrors([{ key: 'data/desktop.json', contentType: 'application/json' }])).status, 409)
  await f.call(`/internal/image/batches/${a.id}/progress`, { leaseToken: lease.leaseToken, metadataCommitSha: 'a'.repeat(40), publishedAt: '2026-12-12T01:00:00.000Z' })
  assert.equal((await mirrors([{ key: 'data/video.json', contentType: 'application/json' }])).status, 400)
  assert.equal((await mirrors([{ key: 'data/desktop/动物.json', contentType: 'application/json' }])).status, 400)
  assert.match((await mirrors([{ key: 'data/desktop/风景.json', contentType: 'application/json' }])).body.objects[0].url, /\/public\/data\/desktop/)
})

test('collector receipt preserves source identities and checks that verified source objects still exist', async () => {
  const f = await fixture()
  const localSource = { collectorId: 'collector-1', batchId: 'local-batch', sourceItemId: 'source-1', sha256: file.sha256 }
  const a = await f.prepare((await f.create('collector', { files: [{ ...file, localSource }] })).body)
  const receipt = (await f.call(`/image/batches/${a.id}/receipt`)).body
  assert.deepEqual(receipt.files[0].localSource, localSource)
  f.storage.objects.delete(a.files[0].sourceKey)
  assert.equal((await f.call(`/image/batches/${a.id}/receipt`)).status, 409)
})

test('a publication completing after midnight consumes the completion day before another batch can start', async () => {
  const f = await fixture(); const a = await f.prepare((await f.create('a')).body); const b = await f.prepare((await f.create('b')).body)
  f.setTime('2026-12-12T15:59:00Z'); const lease = await f.claim()
  await f.call(`/internal/image/batches/${a.id}/progress`, { leaseToken: lease.leaseToken, metadataCommitSha: 'a'.repeat(40), publishedAt: '2026-12-12T15:59:00.000Z', status: 'deploying' })
  f.setTime('2026-12-12T16:01:00Z')
  const done = await f.call(`/internal/image/batches/${a.id}/complete`, { leaseToken: lease.leaseToken, metadataCommitSha: 'a'.repeat(40), dataSha: 'b'.repeat(40), deploymentId: 'done' })
  assert.equal(done.status, 200)
  f.setTime('2026-12-13T01:00:00Z')
  assert.equal((await f.claim()).task, null)
  assert.equal((await f.call(`/image/batches/${b.id}`)).body.scheduledAt, '2026-12-14T01:00:00.000Z')
})

test('a release checkpoint can be saved before deployment without changing the frozen commit', async () => {
  const f = await fixture(); const a = await f.prepare((await f.create('a')).body)
  f.setTime('2026-12-12T01:00:00Z'); const lease = await f.claim()
  const progress = await f.call(`/internal/image/batches/${a.id}/progress`, { leaseToken: lease.leaseToken, metadataCommitSha: 'a'.repeat(40), publishedAt: '2026-12-12T01:00:00.000Z', status: 'publishing', stage: 'release' })
  assert.equal(progress.status, 200)
  assert.equal((await f.call(`/internal/image/batches/${a.id}/progress`, { leaseToken: lease.leaseToken, metadataCommitSha: 'c'.repeat(40), publishedAt: '2026-12-12T01:00:00.000Z' })).status, 409)
})

test('heartbeats preserve the revision and a callback cannot shorten a concurrently renewed lease', async () => {
  const f = await fixture(); const a = await f.prepare((await f.create('a')).body)
  f.setTime('2026-12-12T01:00:00Z'); const lease = await f.claim()
  const store = new ImageStore(f.db, () => Date.parse('2026-12-12T01:02:00Z'))
  const snapshot = await store.get(a.id)
  f.setTime('2026-12-12T01:02:00Z')
  assert.equal((await f.call(`/internal/image/batches/${a.id}/heartbeat`, { leaseToken: lease.leaseToken })).status, 200)
  assert.equal((await store.get(a.id)).revision, snapshot.revision)
  await store.save({ ...snapshot, metadataCommitSha: 'a'.repeat(40) }, snapshot.revision, lease.leaseToken)
  assert.equal((await store.get(a.id))._leaseUntil, Date.parse('2026-12-12T01:05:00Z'))
})

test('simultaneous identical create requests recover the same frozen batch without another day reservation', async () => {
  const f = await fixture()
  const results = await Promise.all([f.create('duplicate'), f.create('duplicate')])
  assert.ok(results.every(result => [200, 201].includes(result.status)))
  assert.equal(results[0].body.id, results[1].body.id)
  assert.equal((await f.call('/image/batches')).body.batches.length, 1)
  assert.equal((await f.create('next')).body.scheduledAt, '2026-12-13T01:00:00.000Z')
})

test('source and derivative signatures stay private and publication cannot overwrite preparation outputs', async () => {
  const f = await fixture(); const a = await f.prepare((await f.create('a')).body)
  f.setTime('2026-12-12T01:00:00Z'); const lease = await f.claim()
  const objects = (await f.call(`/internal/image/batches/${a.id}/objects`, { leaseToken: lease.leaseToken })).body.files
  assert.match(objects[0].sourceUrl, /\/private\/scheduled-images\//)
  assert.match(objects[0].thumbnailUrl, /\/private\/scheduled-images\//)
  assert.equal(objects[0].thumbnailUploadUrl, undefined)
  assert.ok(!Object.keys(lease.task).some(key => key.startsWith('_')))
})

test('preparing a distant batch early cannot postpone an earlier scheduled publication', async () => {
  const f = await fixture()
  const early = await f.prepare((await f.create('early')).body)
  const future = (await f.create('future', { scheduledAt: '2027-03-01T09:00:00+08:00' })).body
  f.storage.objects.set(future.files[0].sourceKey, { size: 42 })
  await f.call(`/image/batches/${future.id}/complete`, {})
  const lease = await f.claim(); assert.equal(lease.task.id, future.id)
  const failed = await f.call(`/internal/image/batches/${future.id}/fail`, { leaseToken: lease.leaseToken, stage: 'prepare', message: 'invalid image' })
  assert.equal(failed.status, 200)
  assert.equal(failed.body.scheduledAt, '2027-03-01T01:00:00.000Z')
  assert.equal((await f.call(`/image/batches/${early.id}`)).body.scheduledAt, '2026-12-12T01:00:00.000Z')
  f.setTime('2026-12-12T01:00:00Z')
  const publish = await f.claim(); assert.equal(publish.phase, 'publish'); assert.equal(publish.task.id, early.id)
})

test('due preparation failure postpones itself and later batches while preserving an earlier missed batch', async () => {
  const f = await fixture()
  const early = (await f.create('early')).body
  const failed = (await f.create('invalid')).body
  const later = await f.prepare((await f.create('later')).body)
  f.storage.objects.set(failed.files[0].sourceKey, { size: 42 })
  await f.call(`/image/batches/${failed.id}/complete`, {})
  const first = await f.claim()
  await f.call(`/internal/image/batches/${failed.id}/fail`, { leaseToken: first.leaseToken, stage: 'prepare', message: 'invalid image' })
  assert.equal((await f.claim()).task, null)
  f.setTime('2026-12-13T01:00:00Z')
  const retry = await f.claim(); assert.equal(retry.phase, 'prepare'); assert.equal(retry.task.id, failed.id)
  await f.call(`/internal/image/batches/${failed.id}/fail`, { leaseToken: retry.leaseToken, stage: 'prepare', message: 'still invalid' })
  assert.equal((await f.call(`/image/batches/${failed.id}`)).body.scheduledAt, '2026-12-14T01:00:00.000Z')
  assert.equal((await f.call(`/image/batches/${later.id}`)).body.scheduledAt, '2026-12-15T01:00:00.000Z')
  assert.equal((await f.call(`/image/batches/${early.id}`)).body.scheduledAt, '2026-12-12T01:00:00.000Z')
  assert.equal((await f.claim()).task, null, 'failed preparation cannot immediately consume the next run')
})

test('a due scheduled batch publishes before queued preparation for a distant batch', async () => {
  const f = await fixture()
  const due = await f.prepare((await f.create('due')).body)
  const future = (await f.create('future', { scheduledAt: '2027-03-01T09:00:00+08:00' })).body
  f.storage.objects.set(future.files[0].sourceKey, { size: 42 })
  await f.call(`/image/batches/${future.id}/complete`, {})
  f.setTime('2026-12-12T01:00:00Z')
  const claimed = await f.claim()
  assert.equal(claimed.phase, 'publish')
  assert.equal(claimed.task.id, due.id)
  assert.equal((await f.call(`/image/batches/${future.id}`)).body.status, 'queued')
})

test('failed object upload does not freeze publication time before the next day first metadata commit', async () => {
  const f = await fixture(); const batch = await f.prepare((await f.create('stamp')).body)
  f.setTime('2026-12-12T01:00:00Z'); const first = await f.claim()
  assert.equal(first.task.publishedAt, undefined, 'claiming a batch is not a successful metadata publication')
  const failed = await f.call(`/internal/image/batches/${batch.id}/fail`, { leaseToken: first.leaseToken, stage: 'objects', message: 'upload interrupted before commit' })
  assert.equal((await f.call(`/image/batches/${batch.id}/cancel`, { revision: failed.body.revision })).status, 409)
  assert.equal((await f.call(`/image/batches/${batch.id}/schedule`, { revision: failed.body.revision, scheduledAt: '2026-12-20T01:00:00Z' }, 'PATCH')).status, 409)
  f.setTime('2026-12-13T01:00:00Z'); const retry = await f.claim()
  assert.equal(retry.task.publishedAt, undefined)
  const committedAt = '2026-12-13T01:00:00.000Z'
  const committed = await f.call(`/internal/image/batches/${batch.id}/progress`, { leaseToken: retry.leaseToken, metadataCommitSha: 'a'.repeat(40), publishedAt: committedAt })
  assert.equal(committed.status, 200); assert.equal(committed.body.publishedAt, committedAt)
  assert.equal((await f.call(`/internal/image/batches/${batch.id}/progress`, { leaseToken: retry.leaseToken, metadataCommitSha: 'a'.repeat(40), publishedAt: '2026-12-12T01:00:00.000Z' })).status, 409)
})

test('a recovered committed stamp is accepted only together with the original metadata commit', async () => {
  const f = await fixture(); const batch = await f.prepare((await f.create('recover-stamp')).body)
  f.setTime('2026-12-12T01:00:00Z'); const first = await f.claim()
  await f.call(`/internal/image/batches/${batch.id}/fail`, { leaseToken: first.leaseToken, stage: 'metadata', message: 'commit succeeded but checkpoint response was lost' })
  f.setTime('2026-12-13T01:00:00Z'); const retry = await f.claim()
  assert.equal((await f.call(`/internal/image/batches/${batch.id}/progress`, { leaseToken: retry.leaseToken, metadataCommitSha: 'a'.repeat(40) })).status, 400)
  assert.equal((await f.call(`/internal/image/batches/${batch.id}/progress`, { leaseToken: retry.leaseToken, publishedAt: '2026-12-12T01:00:00.000Z' })).status, 400)
  assert.equal((await f.call(`/internal/image/batches/${batch.id}/progress`, { leaseToken: retry.leaseToken, metadataCommitSha: 'a'.repeat(40), publishedAt: 'not-a-date' })).status, 400)
  const recovered = await f.call(`/internal/image/batches/${batch.id}/progress`, { leaseToken: retry.leaseToken, metadataCommitSha: 'a'.repeat(40), publishedAt: '2026-12-12T01:00:00.000Z' })
  assert.equal(recovered.status, 200); assert.equal(recovered.body.publishedAt, '2026-12-12T01:00:00.000Z')
})

test('normalized metadata fits D1 rows without storing a duplicate manifest as the idempotency fingerprint', async () => {
  const f = await fixture()
  const files = Array.from({ length: 100 }, (_, n) => ({ ...file, id: `long-${n}`, ai: { description: '山'.repeat(1000), keywords: ['山'] } }))
  const created = await f.create('long-manifest', { files })
  assert.equal(created.status, 201)
  const row = await f.db.prepare('SELECT data_json FROM image_batches WHERE id=?').bind(created.body.id).first()
  const stored = JSON.parse(row.data_json)
  assert.match(stored._fingerprint, /^[a-f0-9]{64}$/)
  assert.ok(Buffer.byteLength(row.data_json) < 2_000_000)
  assert.equal((await f.create('long-manifest', { files })).body.id, created.body.id)
  const excessive = files.map(item => ({ ...item, ai: { description: '山'.repeat(5000) } }))
  const rejected = await f.create('oversized-manifest', { files: excessive })
  assert.equal(rejected.status, 413); assert.equal(rejected.body.error.code, 'MANIFEST_TOO_LARGE')
  assert.equal((await f.call('/image/batches')).body.batches.length, 1)
})
