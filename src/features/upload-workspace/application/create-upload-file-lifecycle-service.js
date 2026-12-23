import { useAiTasksStore } from '@/stores/ai-tasks'

function buildTargetPath(series, l1, l2 = '') {
  const parts = ['wallpaper', series, l1]
  if (l2) {
    parts.push(l2)
  }
  return parts.join('/')
}

export function createUploadFileLifecycleService({
  sessionCache,
  imageCompressor,
  previewManager,
  hashComputer
}) {
  return {
    async prepareFiles(
      newFiles,
      {
        target,
        validateFile,
        generateId,
        compressionThreshold = 20 * 1024 * 1024,
        assertCurrent = () => {}
      }
    ) {
      const validFiles = []

      for (const file of newFiles) {
        assertCurrent()
        const validation = validateFile(file)
        if (!validation.valid) {
          continue
        }

        const id = generateId()
        let processedFile = file
        let compressed = false
        const originalSize = file.size

        if (file.size > compressionThreshold) {
          const result = await imageCompressor.compress(file, {
            maxWidth: 7680,
            maxHeight: 4320,
            maxPixels: 33177600,
            quality: 0.95,
            maxSizeMB: 20
          })

          if (result.compressed) {
            processedFile = result.file
            compressed = true
          }
        }

        const [fileHash, thumbnail] = await Promise.all([
          hashComputer(processedFile),
          typeof previewManager.createThumbnail === 'function'
            ? previewManager.createThumbnail(id, processedFile)
            : Promise.resolve(previewManager.createPreview(id, processedFile))
        ])
        assertCurrent()
        let cachedAiMetadata = sessionCache.getCachedAiMetadata(fileHash) || null
        if (cachedAiMetadata?.error) {
          cachedAiMetadata = null
        }

        validFiles.push({
          id,
          file: processedFile,
          fileHash,
          ...(file.localSource ? { localSource: { ...file.localSource } } : {}),
          name: file.name,
          size: processedFile.size,
          originalSize,
          compressed,
          thumbnail,
          preview: thumbnail,
          status: 'pending',
          progress: 0,
          error: null,
          targetPath: '',
          targetSeries: target.series,
          targetL1: '',
          targetL2: '',
          aiMetadata: cachedAiMetadata,
          aiTaskId: null,
          aiTaskStatus: cachedAiMetadata ? 'completed' : null,
          aiTaskAttempts: 0
        })
      }

      return validFiles
    },

    applyAiMetadata(uploadFile, aiMetadata, autoApply = true) {
      uploadFile.aiMetadata = aiMetadata

      if (uploadFile.fileHash && aiMetadata && !aiMetadata.error) {
        sessionCache.setCachedAiMetadata(uploadFile.fileHash, aiMetadata)
      }

      if (!autoApply || !aiMetadata || uploadFile.status !== 'pending') {
        return uploadFile
      }

      const aiSeries = aiMetadata.series || aiMetadata.primary
      const category = aiMetadata.category || aiMetadata.secondary
      const subcategory = aiMetadata.subcategory || aiMetadata.third || ''

      if (aiSeries && category && !aiMetadata.error) {
        uploadFile.targetSeries = aiSeries
        uploadFile.targetL1 = category
        uploadFile.targetL2 = subcategory
        uploadFile.targetPath = buildTargetPath(aiSeries, category, subcategory)

        if (!aiMetadata.series) aiMetadata.series = aiSeries
        if (!aiMetadata.category) aiMetadata.category = category
        if (!aiMetadata.subcategory) aiMetadata.subcategory = subcategory
      }

      return uploadFile
    },

    updateFileTarget(uploadFiles, fileId, newSeries, l1, l2 = '') {
      const file = uploadFiles.find(item => item.id === fileId)
      if (!file || file.status !== 'pending') {
        return null
      }

      file.targetSeries = newSeries
      file.targetL1 = l1
      file.targetL2 = l2
      file.targetPath = buildTargetPath(newSeries, l1, l2)
      return file
    },

    updateFilesTarget(uploadFiles, fileIds, newSeries, l1, l2 = '') {
      fileIds.forEach(fileId => {
        this.updateFileTarget(uploadFiles, fileId, newSeries, l1, l2)
      })
    },

    applyAiRecommendation(uploadFiles, fileId) {
      const file = uploadFiles.find(item => item.id === fileId)
      if (!file || !file.aiMetadata || file.status !== 'pending') {
        return null
      }

      return this.applyAiMetadata(file, file.aiMetadata, true)
    },

    applyAllAiRecommendations(uploadFiles) {
      const pendingFiles = uploadFiles.filter(file => file.status === 'pending' && file.aiMetadata)
      pendingFiles.forEach(file => {
        this.applyAiMetadata(file, file.aiMetadata, true)
      })
      return pendingFiles.length
    },

    async analyzeFiles(uploadFiles, { series }) {
      const taskStore = useAiTasksStore()
      await taskStore.initialize()

      const queue = uploadFiles.filter(file => !file.aiMetadata || file.aiMetadata.error)
      for (const uploadFile of queue) {
        let task = taskStore.getTaskByFileId(uploadFile.id)
        if (!task) {
          task = await taskStore.createTask({
            fileId: uploadFile.id,
            file: uploadFile.file,
            series,
            localSource: uploadFile.localSource,
            fileHash: uploadFile.fileHash,
            originalSize: uploadFile.originalSize,
            compressed: uploadFile.compressed
          })
        }

        uploadFile.aiTaskId = task.id
        uploadFile.aiTaskStatus = task.status
        uploadFile.aiTaskAttempts = task.attempts || 0
      }

      const { resumeAiTaskQueue } = await import('@/services/ai/task-runner')
      await resumeAiTaskQueue()
      return { analyzedCount: queue.length }
    }
  }
}
