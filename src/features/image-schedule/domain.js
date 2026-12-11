export const isImageScheduleEnabled = (value = import.meta.env.VITE_IMAGE_SCHEDULE_ENABLED) =>
  value === 'true'

export const IMAGE_BATCH_STATUS = {
  uploading: '待续传',
  queued: '等待准备',
  preparing: '准备中',
  scheduled: '已预约',
  publishing: '发布中',
  deploying: '部署中',
  published: '已上线',
  failed: '失败',
  cancelled: '已取消'
}

export function chinaDateTimeToIso(value) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) throw new Error('请选择预约日期和时间')
  const date = new Date(`${value}:00+08:00`)
  if (Number.isNaN(date.getTime())) throw new Error('预约时间无效')
  return date.toISOString()
}

export function formatScheduleTime(value) {
  return value
    ? new Intl.DateTimeFormat('zh-CN', {
        timeZone: 'Asia/Shanghai',
        month: '2-digit',
        day: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23'
      }).format(new Date(value))
    : '等待分配排期'
}

export function freezeImageManifest(files, repository, reviewed, scheduledAt, idempotencyKey) {
  if (!reviewed) throw new Error('请确认已审核全部图片及分类')
  if (!files.length || files.length > 100) throw new Error('每批请选择 1–100 张图片')
  if (!repository.owner || !repository.repo || !repository.branch)
    throw new Error('请先配置目标仓库')
  const manifest = {
    ...(idempotencyKey ? { idempotencyKey } : {}),
    repository: { owner: repository.owner, repo: repository.repo, branch: repository.branch },
    ...(scheduledAt ? { scheduledAt } : {}),
    files: files.map(item => {
      if (!item.file || item.file.size > 25 * 1024 ** 2)
        throw new Error(`${item.name} 超过 25 MiB 或缺少原文件`)
      if (!item.file.size) throw new Error(`${item.name} 是空文件`)
      if (
        !/\.(jpe?g|png|webp)$/i.test(item.name) ||
        !['image/jpeg', 'image/png', 'image/webp'].includes(item.file.type)
      )
        throw new Error('预约仅支持 JPEG、PNG 和 WebP 图片')
      if (
        !item.aiMetadata ||
        item.aiMetadata.error ||
        ['running', 'queued'].includes(item.aiTaskStatus)
      )
        throw new Error(`${item.name} 尚未完成 AI 分析`)
      if (!item.targetSeries || !item.targetL1) throw new Error(`${item.name} 尚未确认分类`)
      if (!/^[a-f0-9]{64}$/.test(item.fileHash || ''))
        throw new Error(`${item.name} 尚未完成文件校验`)
      // 只发送图片分析字段，配置、API Key 与请求上下文不进入批次。
      const ai = {}
      for (const key of ['title', 'displayTitle', 'description', 'model', 'analyzedAt']) {
        const value = item.aiMetadata[key]
        if (typeof value !== 'string') continue
        const limit = key === 'description' ? 5000 : 300
        if (value.length > limit)
          throw new Error(`${item.name} 的 ${key} 超过 ${limit} 字，请缩短后重试`)
        ai[key] = value
      }
      const keywords = item.aiMetadata.keywords
      if (Array.isArray(keywords)) {
        if (
          keywords.length > 50 ||
          keywords.some(word => typeof word !== 'string' || word.length > 100)
        )
          throw new Error(`${item.name} 最多保留 50 个关键词，每个不超过 100 字`)
        ai.keywords = keywords
      }
      if (
        typeof item.aiMetadata.confidence === 'number' &&
        Number.isFinite(item.aiMetadata.confidence)
      )
        ai.confidence = item.aiMetadata.confidence
      return {
        id: item.id,
        name: item.name,
        size: item.file.size,
        sha256: item.fileHash,
        contentType: item.file.type,
        series: item.targetSeries,
        category: item.targetL1,
        subcategory: item.targetL2 || '',
        ai,
        ...(item.localSource ? { localSource: item.localSource } : {})
      }
    })
  }
  const serialized = JSON.stringify(manifest)
  if (new globalThis.TextEncoder().encode(serialized).byteLength > 1024 * 1024)
    throw new Error('预约清单超过 1 MiB，请缩减单批图片数量或审核内容')
  return JSON.parse(serialized)
}
