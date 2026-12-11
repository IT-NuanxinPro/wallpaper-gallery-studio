import { ensure, segment } from '../video/domain.mjs'

export const DAY = 86400000
const OFFSET = 8 * 3600000
export const dayOf = time => Math.floor((time + OFFSET) / DAY)
export const repositoryKey = repository => `${repository.owner}/${repository.repo}`.toLowerCase()
export const imageEnabled = env => String(env.IMAGE_SCHEDULE_ENABLED) === 'true'
export const imageRepository = env => ({ owner: env.GITHUB_OWNER, repo: env.IMAGE_REPO, branch: env.IMAGE_BRANCH || 'main' })

export function scheduleTime(value, now) {
  if (value === undefined) return (dayOf(now) + 1) * DAY - OFFSET + 9 * 3600000
  ensure(typeof value === 'string' && /(?:Z|[+-]\d{2}:\d{2})$/.test(value), '预约时间必须包含时区')
  const time = Date.parse(value)
  ensure(Number.isFinite(time) && time > now, '预约时间必须晚于当前时间')
  return time
}

export function validateBatch(body, env) {
  const repository = imageRepository(env)
  ensure(body.repository && repositoryKey(body.repository) === repositoryKey(repository) && body.repository.branch === repository.branch, '预约仓库与当前服务配置不符', 403, 'REPOSITORY_MISMATCH')
  ensure(typeof body.idempotencyKey === 'string' && body.idempotencyKey.length > 0 && body.idempotencyKey.length <= 200, '上传请求标识无效')
  ensure(Array.isArray(body.files) && body.files.length >= 1 && body.files.length <= 100, '每批请选择1至100张图片')
  const ids = new Set()
  const files = body.files.map(input => {
    ensure(input && typeof input.id === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(input.id) && !ids.has(input.id), '图片标识无效或重复')
    ids.add(input.id)
    const name = segment(input.name, '文件名')
    ensure(/\.(jpe?g|png|webp)$/i.test(name), '预约图片仅支持 JPEG、PNG 和 WebP')
    ensure(Number.isSafeInteger(input.size) && input.size > 0 && input.size <= 25 * 1024 * 1024, '每张图片必须大于0且不超过25 MiB')
    ensure(/^[a-f0-9]{64}$/i.test(input.sha256 || ''), '图片SHA-256无效')
    ensure(['desktop', 'mobile', 'avatar'].includes(input.series), '图片系列无效')
    ensure(input.ai && typeof input.ai === 'object' && !Array.isArray(input.ai), '缺少已审核的图片信息')
    const ai = {}
    for (const key of ['title', 'displayTitle', 'description', 'model', 'analyzedAt']) if (typeof input.ai[key] === 'string') ai[key] = input.ai[key].slice(0, key === 'description' ? 5000 : 300)
    if (Array.isArray(input.ai.keywords)) ai.keywords = input.ai.keywords.filter(value => typeof value === 'string').slice(0, 50).map(value => value.slice(0, 100))
    if (typeof input.ai.confidence === 'number' && Number.isFinite(input.ai.confidence)) ai.confidence = input.ai.confidence
    const file = { id: input.id, name, size: input.size, sha256: input.sha256.toLowerCase(), contentType: /^image\/[a-z0-9.+-]+$/i.test(input.contentType || '') ? input.contentType : 'application/octet-stream', series: input.series, category: segment(input.category, '分类'), subcategory: input.subcategory ? segment(input.subcategory, '子分类') : '', ai }
    if (input.localSource) {
      ensure(typeof input.localSource === 'object' && !Array.isArray(input.localSource), '本地素材标识无效')
      file.localSource = {}
      for (const key of ['collectorId', 'batchId', 'sourceItemId']) {
        ensure(typeof input.localSource[key] === 'string' && input.localSource[key].length > 0 && input.localSource[key].length <= 200, '本地素材关联标识无效')
        file.localSource[key] = input.localSource[key]
      }
      ensure(/^[a-f0-9]{64}$/i.test(input.localSource.sha256 || ''), '本地素材哈希无效')
      file.localSource.sha256 = input.localSource.sha256.toLowerCase()
    }
    return file
  })
  return { repository, files }
}

export function presentBatch(record) {
  const clean = structuredClone(record)
  for (const key of Object.keys(clean)) if (key.startsWith('_')) delete clean[key]
  return clean
}

export async function verifyPrepared(result, batch, storage) {
  ensure(Array.isArray(result?.files) && result.files.length === batch.files.length && new Set(result.files.map(file => file.id)).size === batch.files.length, '处理结果必须包含完整且唯一的冻结图片清单')
  const files = []
  for (const source of batch.files) {
    const file = result.files.find(value => value.id === source.id)
    ensure(file && file.sha256 === source.sha256 && file.size === source.size, '实际源文件哈希或大小与冻结清单不符', 409, 'SOURCE_VERIFICATION')
    ensure(/^(jpeg|jpg|png|webp)$/i.test(file.format || ''), '解码后的图片格式无效')
    ensure(file.resolution && ['width', 'height'].every(key => Number.isInteger(file.resolution[key]) && file.resolution[key] > 0), '图片分辨率无效')
    ensure((await storage.head(source.sourceKey))?.size === source.size, '源文件尚未完整上传', 409, 'OBJECT_VERIFICATION')
    const prepared = { id: source.id, sha256: source.sha256, size: source.size, format: file.format.toLowerCase(), resolution: { width: file.resolution.width, height: file.resolution.height } }
    for (const key of ['label', 'type']) if (typeof file.resolution[key] === 'string') prepared.resolution[key] = file.resolution[key].slice(0, 100)
    for (const name of ['thumbnail', 'preview']) {
      const asset = file[name]
      if (name === 'preview' && !asset) continue
      ensure(asset && asset.key === `scheduled-images/${batch.id}/${source.id}/${name}.webp` && Number.isSafeInteger(asset.size) && asset.size > 0 && /^[a-f0-9]{64}$/.test(asset.sha256 || ''), '处理产物路径或指纹无效')
      ensure((await storage.head(asset.key))?.size === asset.size, '处理产物不存在或大小不符', 409, 'OBJECT_VERIFICATION')
      prepared[name] = { key: asset.key, size: asset.size, sha256: asset.sha256 }
    }
    files.push(prepared)
  }
  return { files }
}
