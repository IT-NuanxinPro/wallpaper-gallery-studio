import { githubRequest } from '../video/auth.mjs'
import { imageRepository } from './domain.mjs'
import { ImageStore } from './store.mjs'
import { dispatchImages } from './api.mjs'

export async function maintainImages(env, { storage, now = Date.now, githubFetch = fetch }) {
  const store = new ImageStore(env.DB, now)
  for (const batch of await store.stale()) {
    if (!/^\d+$/.test(batch.runId || '')) continue
    let run
    try { run = await githubRequest(env, `/repos/${env.GITHUB_OWNER}/${env.WORKFLOW_REPO}/actions/runs/${batch.runId}`, {}, undefined, githubFetch) }
    catch { continue }
    if (run.status !== 'completed') continue
    try { await store.fail(batch, { stage: batch.stage || batch.phase, message: '执行器已结束但未完成回报，将从保存的阶段重试' }, true) }
    catch (error) { if (error.status !== 409) throw error }
  }
  for (const batch of await store.cleanupCandidates()) {
    // 仅终态批次七天后清理图片私有目录；不应用视频素材期限，也不清理公开对象。
    await storage.removePrefix(`scheduled-images/${batch.id}/`)
    batch.materialsCleanedAt = new Date(now()).toISOString()
    await store.save(batch, batch.revision)
  }
  if (await store.ready(imageRepository(env))) {
    try { await dispatchImages(env, githubFetch) }
    catch { /* 持久排期仍在数据库，下轮补扫重试唤醒。 */ }
  }
}
