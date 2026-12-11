import { HttpError } from '../video/domain.mjs'
import { DAY, dayOf, repositoryKey } from './domain.mjs'

const LEASE_MS = 180000
const active = "status NOT IN ('published','cancelled')"
function hydrate(row) {
  if (!row) return null
  return { ...JSON.parse(row.data_json), id: row.id, owner: row.owner, status: row.status, revision: row.revision, scheduledAt: new Date(row.scheduled_at).toISOString(), uploadedAt: new Date(row.created_at).toISOString(), updatedAt: new Date(row.updated_at).toISOString(), _repositoryKey: row.repository_key, _leaseToken: row.lease_token, _leaseUntil: row.lease_until }
}
function conflict() { throw new HttpError(409, 'REVISION_CONFLICT', '批次已更新或租约失效，请刷新后重试') }

export class ImageStore {
  constructor(db, now = Date.now) { this.db = db; this.now = now }
  async get(id) { return hydrate(await this.db.prepare('SELECT * FROM image_batches WHERE id=?').bind(id).first()) }
  async list(repository) {
    const { results } = await this.db.prepare('SELECT * FROM image_batches WHERE repository_key=? ORDER BY scheduled_at DESC LIMIT 500').bind(repositoryKey(repository)).all()
    return results.map(hydrate)
  }
  async idempotent(repository, owner, key) { return hydrate(await this.db.prepare('SELECT * FROM image_batches WHERE repository_key=? AND owner=? AND idempotency_key=?').bind(repositoryKey(repository), owner, key).first()) }
  async insert(record, key, scheduledAt) {
    const repo = repositoryKey(record.repository); const day = dayOf(scheduledAt); const now = this.now()
    await this.db.prepare(`WITH RECURSIVE days(day) AS (
      SELECT ? UNION ALL SELECT day+1 FROM days WHERE EXISTS(SELECT 1 FROM image_batches WHERE repository_key=? AND scheduled_day=days.day AND status!='cancelled') OR EXISTS(SELECT 1 FROM image_publication_days WHERE repository_key=? AND day=days.day)
    ) INSERT INTO image_batches(id,repository_key,owner,idempotency_key,status,scheduled_day,scheduled_at,created_at,updated_at,data_json)
    SELECT ?,?,?,?,'uploading',max(day),?+(max(day)-?)*?, ?,?,? FROM days`).bind(day, repo, repo, record.id, repo, record.owner, key, scheduledAt, day, DAY, now, now, JSON.stringify(record)).run()
    return this.get(record.id)
  }
  async save(record, revision, leaseToken) {
    const now = this.now()
    const args = [record.status, now, JSON.stringify(record), record._leaseToken || null, record._leaseToken || null, record._leaseUntil || null, record.id, revision]
    if (leaseToken) args.push(leaseToken, now)
    const saved = await this.db.prepare(`UPDATE image_batches SET status=?,revision=revision+1,updated_at=?,data_json=?,lease_token=?,lease_until=CASE WHEN ? IS NULL THEN NULL ELSE max(coalesce(lease_until,0),?) END WHERE id=? AND revision=?${leaseToken ? ' AND lease_token=? AND lease_until>?' : ' AND lease_token IS NULL'}`).bind(...args).run()
    if (saved.meta.changes !== 1) conflict()
    return this.get(record.id)
  }
  async reschedule(batch, time) {
    const day = dayOf(time); const repo = batch._repositoryKey
    const row = await this.db.prepare(`WITH RECURSIVE days(day) AS (
      SELECT ? UNION ALL SELECT day+1 FROM days WHERE EXISTS(SELECT 1 FROM image_batches WHERE repository_key=? AND scheduled_day=days.day AND id!=? AND status!='cancelled') OR EXISTS(SELECT 1 FROM image_publication_days WHERE repository_key=? AND day=days.day)
    ) UPDATE image_batches SET scheduled_day=(SELECT max(day) FROM days),scheduled_at=?+((SELECT max(day) FROM days)-?)*?,revision=revision+1,updated_at=? WHERE id=? AND revision=? AND lease_token IS NULL RETURNING *`).bind(day, repo, batch.id, repo, time, day, DAY, this.now(), batch.id, batch.revision).first()
    if (!row) conflict()
    return hydrate(row)
  }
  // D1 batch 是事务。先暂时移出唯一索引，再按原顺序分配，保留每批原本的钟点。
  reflowStatements(repo, baseDay, priorityId = '', guard = '1', guardArgs = []) {
    const now = this.now()
    return [
      this.db.prepare(`UPDATE image_batches SET scheduled_day=-scheduled_day WHERE repository_key=? AND ${active} AND lease_token IS NULL AND scheduled_day>=coalesce((SELECT scheduled_day FROM image_batches WHERE id=?),0) AND (${guard})`).bind(repo, priorityId, ...guardArgs),
      this.db.prepare(`WITH RECURSIVE ordered AS (
        SELECT id,-scheduled_day AS old_day,row_number() OVER(ORDER BY CASE WHEN id=? THEN 0 ELSE 1 END,-scheduled_day,created_at,id) AS position FROM image_batches WHERE repository_key=? AND scheduled_day<0
      ), plan(id,position,day) AS (
        SELECT id,position,max(old_day,?) FROM ordered WHERE position=1
        UNION ALL SELECT ordered.id,ordered.position,max(ordered.old_day,plan.day+1) FROM ordered JOIN plan ON ordered.position=plan.position+1
      ) UPDATE image_batches SET scheduled_at=scheduled_at+((SELECT day FROM plan WHERE plan.id=image_batches.id)+scheduled_day)*?,scheduled_day=(SELECT day FROM plan WHERE plan.id=image_batches.id),revision=revision+1,updated_at=? WHERE repository_key=? AND scheduled_day<0`).bind(priorityId, repo, baseDay, DAY, now, repo)
    ]
  }
  async claim(repository, runId) {
    const now = this.now(); const repo = repositoryKey(repository); const token = crypto.randomUUID(); const day = dayOf(now)
    const occupied = await this.db.prepare('SELECT day FROM image_publication_days WHERE repository_key=? AND day=?').bind(repo, day).first()
    const baseDay = day + (occupied ? 1 : 0)
    const guard = `NOT EXISTS(SELECT 1 FROM image_batches WHERE repository_key=? AND lease_token IS NOT NULL) AND EXISTS(SELECT 1 FROM image_batches WHERE repository_key=? AND ${active} AND scheduled_day>=0 AND scheduled_day<?) AND EXISTS(SELECT 1 FROM image_batches WHERE repository_key=? AND (status='scheduled' OR (status='failed' AND json_extract(data_json,'$.resumePhase')='publish')) AND scheduled_at<=?)`
    await this.db.batch(this.reflowStatements(repo, baseDay, '', guard, [repo, repo, baseDay, repo, now]))
    await this.db.batch([
      this.db.prepare(`INSERT OR IGNORE INTO image_publication_days(repository_key,day,batch_id,lease_token)
        SELECT ?,?,id,? FROM image_batches WHERE repository_key=? AND (status='scheduled' OR (status='failed' AND json_extract(data_json,'$.resumePhase')='publish')) AND scheduled_at<=? AND NOT EXISTS(SELECT 1 FROM image_batches WHERE repository_key=? AND lease_token IS NOT NULL) ORDER BY scheduled_at,created_at LIMIT 1`).bind(repo, day, token, repo, now, repo),
      this.db.prepare(`UPDATE image_batches SET status=CASE WHEN json_extract(data_json,'$.metadataCommitSha') IS NULL THEN 'publishing' ELSE 'deploying' END,lease_token=?,lease_until=?,revision=revision+1,updated_at=?,data_json=json_set(data_json,'$.runId',?,'$.phase','publish','$.stage',CASE WHEN json_extract(data_json,'$.metadataCommitSha') IS NULL THEN 'publication' ELSE 'deployment' END)
        WHERE id=(SELECT batch_id FROM image_publication_days WHERE repository_key=? AND day=? AND lease_token=?) AND lease_token IS NULL AND NOT EXISTS(SELECT 1 FROM image_batches WHERE repository_key=? AND lease_token IS NOT NULL)`).bind(token, now + LEASE_MS, now, runId, repo, day, token, repo)
    ])
    const task = hydrate(await this.db.prepare('SELECT * FROM image_batches WHERE lease_token=?').bind(token).first())
    if (task) return { task, leaseToken: token, phase: 'publish' }
    const preparing = await this.db.prepare(`UPDATE image_batches SET status='preparing',lease_token=?,lease_until=?,revision=revision+1,updated_at=?,data_json=json_set(data_json,'$.runId',?,'$.phase','prepare','$.stage','preparation')
      WHERE id=(SELECT id FROM image_batches WHERE repository_key=? AND (status='queued' OR (status='failed' AND json_extract(data_json,'$.resumePhase')='prepare' AND scheduled_at<=?)) ORDER BY scheduled_at,created_at LIMIT 1)
      AND NOT EXISTS(SELECT 1 FROM image_batches WHERE repository_key=? AND lease_token IS NOT NULL) RETURNING *`).bind(token, now + LEASE_MS, now, runId, repo, now, repo).first()
    return preparing ? { task: hydrate(preparing), leaseToken: token, phase: 'prepare' } : null
  }
  async heartbeat(id, token) {
    const now = this.now()
    const result = await this.db.prepare('UPDATE image_batches SET lease_until=? WHERE id=? AND lease_token=? AND lease_until>?').bind(now + LEASE_MS, id, token, now).run()
    if (result.meta.changes !== 1) throw new HttpError(409, 'LEASE_LOST', '任务租约失效')
  }
  async finish(batch, token) {
    const now = this.now(); const day = dayOf(now)
    // 跨午夜完成也消耗实际完成日，避免当天接着发布另一批。
    await this.db.batch([
      this.db.prepare(`INSERT OR IGNORE INTO image_publication_days(repository_key,day,batch_id,lease_token)
        SELECT repository_key,?,id,? FROM image_batches WHERE id=? AND revision=? AND lease_token=? AND lease_until>?`).bind(day, token, batch.id, batch.revision, token, now),
      this.db.prepare(`UPDATE image_batches SET status='published',revision=revision+1,updated_at=?,data_json=?,lease_token=NULL,lease_until=NULL WHERE id=? AND revision=? AND lease_token=? AND lease_until>? AND EXISTS(SELECT 1 FROM image_publication_days WHERE repository_key=? AND day=? AND batch_id=?)`).bind(now, JSON.stringify(batch), batch.id, batch.revision, token, now, batch._repositoryKey, day, batch.id)
    ])
    const result = await this.get(batch.id)
    if (result.status !== 'published' || result.revision !== batch.revision + 1) conflict()
    return result
  }
  async fail(batch, error, expired = false) {
    const now = this.now(); const token = batch._leaseToken
    const failed = { ...batch, status: 'failed', error: { ...error, at: new Date(now).toISOString() }, resumePhase: batch.phase, stage: error.stage, _leaseToken: null, _leaseUntil: null }
    const expected = batch.revision + 1
    const guard = "EXISTS(SELECT 1 FROM image_batches WHERE id=? AND revision=? AND status='failed' AND lease_token IS NULL)"
    await this.db.batch([
      this.db.prepare(`UPDATE image_batches SET status='failed',revision=revision+1,updated_at=?,data_json=?,lease_token=NULL,lease_until=NULL WHERE id=? AND revision=? AND lease_token=? AND lease_until${expired ? '<=' : '>'}?`).bind(now, JSON.stringify(failed), batch.id, batch.revision, token, now),
      // 提前准备失败保留原排期；到期失败只顺延该批及后续批次，保护更早的待发布批次。
      ...(batch.phase === 'publish' || Date.parse(batch.scheduledAt) <= now ? this.reflowStatements(batch._repositoryKey, Math.max(dayOf(now) + 1, dayOf(Date.parse(batch.scheduledAt))), batch.id, guard, [batch.id, expected]) : [])
    ])
    const result = await this.get(batch.id)
    if (result._leaseToken || result.status !== 'failed' || result.revision < expected) conflict()
    return result
  }
  async stale() {
    const { results } = await this.db.prepare('SELECT * FROM image_batches WHERE lease_token IS NOT NULL AND lease_until<=?').bind(this.now()).all()
    return results.map(hydrate)
  }
  async cleanupCandidates() {
    const { results } = await this.db.prepare("SELECT * FROM image_batches WHERE status IN ('published','cancelled') AND lease_token IS NULL AND updated_at<? AND json_extract(data_json,'$.materialsCleanedAt') IS NULL LIMIT 100").bind(this.now() - 7 * DAY).all()
    return results.map(hydrate)
  }
  async ready(repository) {
    return this.db.prepare(`SELECT id FROM image_batches WHERE repository_key=? AND (status='queued' OR (status IN ('scheduled','failed') AND scheduled_at<=?)) LIMIT 1`).bind(repositoryKey(repository), this.now()).first()
  }
}
