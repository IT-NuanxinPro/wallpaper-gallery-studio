<template>
  <div
    class="upload-file-item"
    :class="[
      `upload-file-item--${file.status}`,
      { 'upload-file-item--selected': isSelected },
      { 'upload-file-item--checked': isChecked }
    ]"
    :title="cardTitle"
    @click="$emit('select', file)"
  >
    <el-checkbox
      v-if="showCheckbox"
      :model-value="isChecked"
      class="upload-file-item__checkbox"
      @click.stop
      @update:model-value="$emit('toggle-check', file.id)"
    />

    <img
      :src="file.thumbnail || file.preview"
      class="upload-file-item__img"
      draggable="false"
      decoding="async"
      loading="lazy"
    />

    <div
      v-if="aiTaskBadge"
      class="upload-file-item__ai-task"
      :class="`upload-file-item__ai-task--${aiTaskBadge.tone}`"
      :title="aiTaskBadge.title"
    >
      <span v-if="aiTaskBadge.loading" class="upload-file-item__ai-task-spinner"></span>
      <span>{{ aiTaskBadge.text }}</span>
    </div>

    <div v-if="file.status === 'uploading'" class="upload-file-item__overlay">
      <el-progress type="circle" :percentage="file.progress" :width="36" :stroke-width="3" />
    </div>

    <span
      v-else-if="file.status === 'success'"
      class="upload-file-item__badge upload-file-item__badge--success"
      aria-label="上传成功"
    >
      <el-icon><Check /></el-icon>
    </span>
    <span
      v-else-if="file.status === 'error'"
      class="upload-file-item__badge upload-file-item__badge--error"
      aria-label="上传失败"
    >
      <el-icon><WarningFilled /></el-icon>
    </span>

    <button
      v-if="file.status === 'pending' || file.status === 'error'"
      type="button"
      class="upload-file-item__remove"
      :title="file.localSource ? '删除此图片及本地源文件' : '移出上传列表'"
      :aria-label="file.localSource ? '删除此图片及本地源文件' : '移出上传列表'"
      @click.stop="$emit('remove', file.id)"
    >
      <el-icon><Close /></el-icon>
    </button>

    <button
      v-if="file.status === 'pending' && file.aiMetadata"
      type="button"
      class="upload-file-item__edit-ai"
      title="编辑 AI 分析结果"
      aria-label="编辑 AI 分析结果"
      @click.stop="$emit('edit-ai', file)"
    >
      <el-icon><EditPen /></el-icon>
    </button>

    <div
      v-if="file.status === 'pending' && file.targetPath"
      class="upload-file-item__path"
      :class="[
        `upload-file-item__path--${file.targetSeries}`,
        { 'upload-file-item__path--ai': file.aiMetadata }
      ]"
      :title="file.targetPath"
      @click.stop="$emit('change-target', file)"
    >
      <el-icon class="upload-file-item__path-icon"><component :is="seriesIcon" /></el-icon>
      <span class="upload-file-item__path-text">{{ shortPath }}</span>
      <el-icon v-if="file.aiMetadata" class="upload-file-item__path-ai"><Cpu /></el-icon>
    </div>

    <div
      v-else-if="file.status === 'pending' && !file.targetPath"
      class="upload-file-item__path upload-file-item__path--waiting"
      :title="file.aiMetadata ? 'AI 分析完成，点击确认分类' : '等待 AI 分析'"
      @click.stop="$emit('change-target', file)"
    >
      <el-icon v-if="file.aiMetadata" class="upload-file-item__path-icon"><Cpu /></el-icon>
      <el-icon v-else class="upload-file-item__path-icon upload-file-item__path-icon--loading">
        <Loading />
      </el-icon>
      <span class="upload-file-item__path-text">
        {{ file.aiMetadata ? '点击确认' : '分析中...' }}
      </span>
    </div>
  </div>
</template>

<script setup>
import { computed } from 'vue'
import {
  Check,
  Close,
  Cpu,
  EditPen,
  Folder,
  Iphone,
  Loading,
  Monitor,
  User,
  WarningFilled
} from '@element-plus/icons-vue'
import { AI_TASK_STATUS, useAiTasksStore } from '@/stores/ai-tasks'

const props = defineProps({
  file: { type: Object, required: true },
  isSelected: { type: Boolean, default: false },
  isChecked: { type: Boolean, default: false },
  uploading: { type: Boolean, default: false }
})

defineEmits(['select', 'remove', 'change-target', 'toggle-check', 'edit-ai'])

const aiTasksStore = useAiTasksStore()

const showCheckbox = computed(
  () => (props.file.status === 'pending' || props.file.status === 'error') && !props.uploading
)

const aiTask = computed(() => aiTasksStore.getTaskByFileId(props.file.id))

const queuePosition = computed(() => aiTasksStore.queuedPositionByFileId?.get(props.file.id) || 0)

const aiTaskBadge = computed(() => {
  const task = aiTask.value
  if (!task) return null

  if (task.status === AI_TASK_STATUS.QUEUED) {
    return {
      text: queuePosition.value > 0 ? `排队第 ${queuePosition.value} 位` : '排队中',
      title: '等待前面的 AI 分析任务完成',
      tone: 'queued',
      loading: false
    }
  }

  if (task.status === AI_TASK_STATUS.ANALYZING) {
    return {
      text: '分析中',
      title: 'AI 正在分析这张图片',
      tone: 'analyzing',
      loading: true
    }
  }

  if (task.status === AI_TASK_STATUS.RETRYING) {
    return {
      text: task.attempts > 0 ? `重试中 · ${task.attempts}` : '重试中',
      title: task.error || '请求受限或暂时失败，正在自动重试',
      tone: 'retrying',
      loading: true
    }
  }

  if (task.status === AI_TASK_STATUS.FAILED) {
    return {
      text: '分析失败',
      title: task.error || 'AI 分析失败，可在任务中心重试',
      tone: 'failed',
      loading: false
    }
  }

  return null
})

const SERIES_ICONS = {
  desktop: Monitor,
  mobile: Iphone,
  avatar: User
}

const seriesIcon = computed(() => SERIES_ICONS[props.file.targetSeries] || Folder)

const shortPath = computed(() => {
  if (!props.file.targetPath) return ''
  const parts = props.file.targetPath.split('/')
  return parts[parts.length - 1] || parts[parts.length - 2] || props.file.targetPath
})

const cardTitle = computed(() => {
  const metadata = props.file.aiMetadata
  if (!metadata) return props.file.name || ''
  const category = [
    metadata.series || metadata.primary,
    metadata.category || metadata.secondary,
    metadata.subcategory || metadata.third
  ]
    .filter(Boolean)
    .join('/')
  return category ? `${props.file.name} · ${category}` : props.file.name || ''
})
</script>

<style scoped lang="scss">
@use '@/styles/variables' as *;

.upload-file-item {
  position: relative;
  width: 100%;
  height: 100%;
  border-radius: 12px;
  overflow: hidden;
  cursor: pointer;
  background: var(--studio-raised, #22252a);
  border: 2px solid transparent;
  transition:
    border-color 180ms var(--studio-ease-out),
    transform 180ms var(--studio-ease-out),
    box-shadow 180ms var(--studio-ease-out);

  &:hover {
    border-color: rgba(255, 255, 255, 0.28);
    transform: translateY(-2px);
  }

  &--selected {
    border-color: var(--studio-accent, #a8c7fa);
    box-shadow: 0 0 0 2px rgba(168, 199, 250, 0.26);
  }

  &--checked {
    border-color: rgba(168, 199, 250, 0.55);

    .upload-file-item__checkbox {
      opacity: 1;
    }
  }

  &--success {
    border-color: $success;
  }

  &--error {
    border-color: $danger;
  }

  &__img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    pointer-events: none;
  }

  &__ai-task {
    position: absolute;
    top: 6px;
    left: 6px;
    z-index: 3;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    max-width: calc(100% - 64px);
    padding: 4px 8px;
    border: 1px solid rgba(255, 255, 255, 0.16);
    border-radius: $radius-full;
    color: var(--studio-text, #f3f4f6);
    font-size: 10px;
    font-weight: 600;
    line-height: 1;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    box-shadow: 0 2px 8px rgba(0, 0, 0, 0.28);
    pointer-events: none;

    &--queued {
      background: rgba(25, 27, 30, 0.9);
    }

    &--analyzing {
      background: rgba(53, 103, 168, 0.94);
    }

    &--retrying {
      background: rgba(180, 114, 18, 0.94);
    }

    &--failed {
      background: rgba(185, 56, 56, 0.94);
    }
  }

  &__ai-task-spinner {
    width: 8px;
    height: 8px;
    flex-shrink: 0;
    border: 1.5px solid rgba(255, 255, 255, 0.35);
    border-top-color: #ffffff;
    border-radius: 50%;
    animation: ai-task-spin 0.8s linear infinite;
  }

  &__checkbox {
    position: absolute;
    top: 4px;
    left: 4px;
    z-index: 4;
    opacity: 0;
    transition: opacity 160ms var(--studio-ease-out);

    .upload-file-item:hover & {
      opacity: 1;
    }

    :deep(.el-checkbox__inner) {
      background: rgba(17, 18, 20, 0.72);
      border-color: rgba(255, 255, 255, 0.45);
    }

    :deep(.el-checkbox__input.is-checked .el-checkbox__inner) {
      background: var(--studio-accent, #a8c7fa);
      border-color: var(--studio-accent, #a8c7fa);
    }
  }

  &__overlay {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    background: rgba(17, 18, 20, 0.72);
  }

  &__badge {
    position: absolute;
    top: 6px;
    right: 6px;
    width: 20px;
    height: 20px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border-radius: 50%;
    font-size: 11px;

    &--success {
      background: $success;
      color: #ffffff;
    }

    &--error {
      background: $danger;
      color: #ffffff;
    }
  }

  &__remove,
  &__edit-ai {
    position: absolute;
    top: 6px;
    width: 22px;
    height: 22px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: none;
    border-radius: 50%;
    color: var(--studio-text, #f3f4f6);
    font-size: 12px;
    cursor: pointer;
    opacity: 0;
    transition:
      opacity 160ms var(--studio-ease-out),
      background-color 160ms var(--studio-ease-out),
      transform 160ms var(--studio-ease-out);

    .upload-file-item:hover &,
    .upload-file-item--selected & {
      opacity: 1;
    }
  }

  &__remove {
    right: 6px;
    background: rgba(17, 18, 20, 0.78);

    &:hover {
      background: $danger;
    }
  }

  &__edit-ai {
    right: 32px;
    background: rgba(53, 103, 168, 0.9);

    &:hover {
      background: var(--studio-accent, #a8c7fa);
      color: #111214;
      transform: scale(1.06);
    }
  }

  &__path {
    position: absolute;
    bottom: 0;
    left: 0;
    right: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 4px;
    padding: 4px 6px;
    background: rgba(17, 18, 20, 0.84);
    color: var(--studio-text, #f3f4f6);
    font-size: 10px;
    text-align: center;
    cursor: pointer;
    transition:
      background-color 160ms var(--studio-ease-out),
      color 160ms var(--studio-ease-out);

    &:hover {
      background: rgba(53, 103, 168, 0.92);
      color: #ffffff;
    }

    &-icon,
    &-ai {
      font-size: 11px;
      flex-shrink: 0;
    }

    &-ai {
      color: var(--studio-accent, #a8c7fa);
    }

    &-text {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    &--desktop {
      border-top: 2px solid var(--studio-accent, #a8c7fa);
    }

    &--mobile {
      border-top: 2px solid $success;
    }

    &--avatar {
      border-top: 2px solid $warning;
    }

    &--ai,
    &--ai:hover {
      background: rgba(25, 27, 30, 0.94);
      color: var(--studio-text, #f3f4f6);
    }

    &--waiting {
      background: rgba(180, 114, 18, 0.86);
      color: #ffffff;
      border-top: 2px solid $warning;
    }

    &-icon--loading {
      animation: ai-task-spin 1.1s linear infinite;
    }
  }
}

@keyframes ai-task-spin {
  to {
    transform: rotate(360deg);
  }
}

@media (prefers-reduced-motion: reduce) {
  .upload-file-item,
  .upload-file-item__checkbox,
  .upload-file-item__remove,
  .upload-file-item__edit-ai,
  .upload-file-item__path {
    transition: none;
  }

  .upload-file-item__ai-task-spinner,
  .upload-file-item__path-icon--loading {
    animation: none;
  }
}
</style>
