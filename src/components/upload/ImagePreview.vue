<template>
  <div class="image-preview" :class="{ 'image-preview--collapsed': collapsed }">
    <div class="image-preview__section">
      <div class="image-preview__header">
        <h3>
          <el-icon><Picture /></el-icon>预览
        </h3>
        <button
          v-if="collapsed"
          class="image-preview__toggle"
          :aria-label="collapsed ? '展开预览' : '收起预览'"
          @click="$emit('toggle')"
        >
          <el-icon class="image-preview__toggle-icon"
            ><ArrowDown v-if="collapsed" /><ArrowUp v-else
          /></el-icon>
        </button>
      </div>
      <div class="image-preview__body" :class="{ 'image-preview__body--hidden': collapsed }">
        <div class="image-preview__main">
          <Transition name="preview" mode="out-in">
            <div v-if="file" :key="file.id" class="image-preview__content">
              <div class="image-preview__img-wrapper">
                <img :src="activePreviewSrc" class="image-preview__img" decoding="async" alt="" />
              </div>
              <div class="image-preview__info">
                <p class="image-preview__name" :title="file.file?.name || file.name">
                  {{ file.file?.name || file.name }}
                </p>
                <div class="image-preview__meta">
                  <span>{{ formatSize(file.file?.size ?? file.size ?? 0) }}</span>
                  <span>{{ getFileType(file.file?.type || '') }}</span>
                </div>
                <div v-if="file.aiMetadata" class="image-preview__ai">
                  <div v-if="aiCategory" class="image-preview__ai-row">
                    <el-icon><FolderOpened /></el-icon>
                    <span>{{ aiCategory }}</span>
                  </div>
                  <p v-if="file.aiMetadata.description" class="image-preview__ai-desc">
                    {{ file.aiMetadata.description }}
                  </p>
                  <div v-if="aiKeywords.length > 0" class="image-preview__ai-tags">
                    <span
                      v-for="tag in aiKeywords.slice(0, 6)"
                      :key="tag"
                      class="image-preview__ai-tag"
                    >
                      {{ tag }}
                    </span>
                  </div>
                </div>
              </div>
            </div>
            <div v-else class="image-preview__empty">
              <el-icon class="image-preview__empty-icon"><Picture /></el-icon>
              <p>点击左侧图片预览</p>
            </div>
          </Transition>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { Picture, ArrowDown, ArrowUp, FolderOpened } from '@element-plus/icons-vue'
import { previewManager } from '@/utils/previewManager'

const props = defineProps({
  collapsed: { type: Boolean, default: false },
  file: { type: Object, default: null }
})

defineEmits(['toggle'])

const activePreviewSrc = ref('')
let currentFullKey = ''

function releaseFullPreview() {
  if (currentFullKey) {
    previewManager.revokePreview(currentFullKey)
    currentFullKey = ''
  }
}

watch(
  () => props.file,
  nextFile => {
    releaseFullPreview()
    if (!nextFile) {
      activePreviewSrc.value = ''
      return
    }
    if (nextFile.file instanceof Blob && typeof previewManager.createPreview === 'function') {
      currentFullKey = `full:${nextFile.id}`
      activePreviewSrc.value = previewManager.createPreview(currentFullKey, nextFile.file)
    } else {
      activePreviewSrc.value = nextFile.preview || nextFile.thumbnail || ''
    }
  },
  { immediate: true }
)

onBeforeUnmount(releaseFullPreview)

const aiCategory = computed(() => {
  const metadata = props.file?.aiMetadata
  if (!metadata) return ''
  return [
    metadata.series || metadata.primary,
    metadata.category || metadata.secondary,
    metadata.subcategory || metadata.third
  ]
    .filter(Boolean)
    .join(' / ')
})

const aiKeywords = computed(() => {
  const keywords = props.file?.aiMetadata?.keywords || props.file?.aiMetadata?.tags || []
  return Array.isArray(keywords) ? keywords : []
})

function formatSize(bytes) {
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB'
  return (bytes / (1024 * 1024)).toFixed(1) + ' MB'
}

function getFileType(type) {
  const map = { 'image/jpeg': 'JPG', 'image/png': 'PNG', 'image/webp': 'WebP' }
  return map[type] || type.split('/')[1]?.toUpperCase() || '未知'
}
</script>

<style scoped lang="scss">
@use '@/styles/variables' as *;

.image-preview {
  display: flex;
  flex-direction: column;
  height: 100%;
  overflow: hidden;

  &__section {
    flex: 1;
    display: flex;
    flex-direction: column;
    background: var(--studio-surface);
    border: 1px solid var(--studio-border);
    border-radius: 16px;
    padding: $spacing-4;
    min-height: 0;
    overflow: hidden;
  }

  &__header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: $spacing-3;
    flex-shrink: 0;
    margin-bottom: $spacing-3;

    h3 {
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: $font-size-sm;
      font-weight: 600;
      color: var(--studio-text);
      margin: 0;
    }
  }

  &__toggle {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 28px;
    padding: 0;
    background: rgba(255, 255, 255, 0.04);
    border: 1px solid var(--studio-border);
    border-radius: 999px;
    color: var(--studio-muted);
    font-size: $font-size-xs;
    cursor: pointer;
    transition:
      background-color 180ms var(--studio-ease-out),
      border-color 180ms var(--studio-ease-out),
      color 180ms var(--studio-ease-out);

    &:hover {
      background: rgba(255, 255, 255, 0.08);
      border-color: var(--studio-border-strong);
      color: var(--studio-text);
    }
  }

  &__toggle-icon {
    font-size: 11px;
    line-height: 1;
  }

  &__main {
    flex: 1;
    display: flex;
    flex-direction: column;
    min-height: 0;
    overflow: hidden;
  }

  &__body {
    display: flex;
    flex-direction: column;
    min-height: 0;
    flex: 1;
    overflow: hidden;
    transition: opacity 220ms var(--studio-ease-out);

    &--hidden {
      opacity: 0;
      pointer-events: none;
    }
  }

  &__content {
    display: flex;
    flex-direction: column;
    height: 100%;
  }

  &__img-wrapper {
    flex: 1;
    display: flex;
    align-items: center;
    justify-content: center;
    min-height: 0;
    background: rgba(0, 0, 0, 0.22);
    border-radius: 12px;
    overflow: hidden;
  }

  &__img {
    max-width: 100%;
    max-height: 100%;
    object-fit: contain;
    transition: opacity 180ms var(--studio-ease-out);
  }

  &__info {
    flex-shrink: 0;
    margin-top: $spacing-3;
    text-align: center;
  }

  &__name {
    font-size: $font-size-sm;
    color: var(--studio-text);
    margin: 0 0 $spacing-2;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  &__meta {
    display: flex;
    justify-content: center;
    gap: $spacing-2;
    span {
      font-size: $font-size-xs;
      color: var(--studio-muted);
      padding: $spacing-1 $spacing-2;
      background: rgba(255, 255, 255, 0.05);
      border-radius: $radius-sm;
    }
  }

  &__ai {
    margin-top: 10px;
    padding-top: 10px;
    border-top: 1px solid var(--studio-border);
    text-align: left;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  &__ai-row {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 11px;
    color: var(--studio-accent);
    font-weight: 500;
  }

  &__ai-desc {
    margin: 0;
    font-size: 11px;
    line-height: 1.45;
    color: var(--studio-muted);
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }

  &__ai-tags {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
  }

  &__ai-tag {
    padding: 2px 7px;
    border-radius: 999px;
    background: var(--studio-accent-soft);
    color: var(--studio-accent);
    font-size: 10px;
    line-height: 1.3;
  }

  &__empty {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    color: var(--studio-muted);
    &-icon {
      font-size: 30px;
      opacity: 1;
      margin-bottom: $spacing-3;
    }
    p {
      margin: 0;
      font-size: $font-size-sm;
    }
  }

  &--collapsed {
    .image-preview__section {
      padding: 12px $spacing-4;
    }

    .image-preview__header {
      margin-bottom: 0;
      min-height: 28px;
    }
  }
}

.preview-enter-active,
.preview-leave-active {
  transition:
    opacity 200ms var(--studio-ease-out),
    transform 200ms var(--studio-ease-out);
}
.preview-enter-from {
  opacity: 0;
  transform: scale(0.96);
}
.preview-leave-to {
  opacity: 0;
  transform: scale(1.01);
}
</style>
