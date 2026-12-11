import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createVideoWorker } from '../../video/index.mjs'
import { memoryD1, fakeStorage } from '../../video/tests/helpers.mjs'

async function fixture() {
  const db = memoryD1()
  for (const sql of readFileSync(new URL('../../video/migrations/0002_scheduled_image_batches.sql', import.meta.url), 'utf8').split(';').map(sql => sql.trim()).filter(Boolean)) await db.prepare(sql).run()
  const repository = { owner: 'example', repo: 'pictures', branch: 'main' }
  const env = { DB: db, IMAGE_SCHEDULE_ENABLED: 'true', GITHUB_OWNER: repository.owner, IMAGE_REPO: repository.repo, IMAGE_BRANCH: repository.branch }
  const worker = createVideoWorker({ storageFactory: fakeStorage, githubFetch: async () => Response.json({ login: 'reviewer', permissions: { push: true } }) })
  return { repository, async post(path, body) {
    return worker.fetch(new Request(`https://example.test${path}`, { method: 'POST', headers: { Authorization: 'Bearer mock' }, body: JSON.stringify(body) }), env)
  } }
}

test('100 images with 1000 Chinese characters each fit the dedicated image manifest limit', async () => {
  const { repository, post } = await fixture()
  const files = Array.from({ length: 100 }, (_, index) => ({ id: `file-${index}`, name: 'photo.jpg', size: 42, sha256: 'a'.repeat(64), contentType: 'image/jpeg', series: 'desktop', category: '风景', ai: { description: '雪'.repeat(1000) } }))
  const response = await post('/image/batches', { idempotencyKey: 'large-batch', repository, files })
  assert.equal(response.status, 201, JSON.stringify(await response.json()))
})

test('image manifests above 4 MiB and video controls above 256 KiB are still rejected', async () => {
  const { post } = await fixture()
  assert.equal((await post('/image/batches', { text: 'x'.repeat(4 * 1024 * 1024) })).status, 413)
  assert.equal((await post('/video/jobs', { text: 'x'.repeat(256 * 1024) })).status, 413)
})
