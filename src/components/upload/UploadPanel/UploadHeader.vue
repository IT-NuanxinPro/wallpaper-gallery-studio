<template>
  <div class="upload-header">
    <div class="upload-header__model">
      <span
        class="upload-header__status-dot"
        :class="{ 'upload-header__status-dot--ready': credentialsStore.hasModelReady }"
        aria-hidden="true"
      ></span>
      <span
        class="upload-header__ai-btn-text"
        :title="credentialsStore.selectedModel || '未选择模型'"
      >
        {{ credentialsStore.selectedModel || '未选择模型' }}
      </span>
      <span v-if="!credentialsStore.hasModelReady" class="upload-header__ai-btn-provider">
        {{ credentialsStore.hasCredentials ? '未选择模型' : '未配置 API Key' }}
      </span>
      <span v-if="aiAnalyzing" class="upload-header__ai-btn-badge">
        AI 分析中 · {{ aiAnalyzingCount }}
      </span>
      <router-link to="/settings#ai-config" class="upload-header__ai-settings">
        {{ credentialsStore.hasModelReady ? 'AI 配置' : '去设置' }}
      </router-link>
    </div>

    <div class="upload-header__actions">
      <slot name="schedule" />
      <Transition name="studio-feedback">
        <div v-if="filesCount > 0" class="upload-header__stats">
          <span class="upload-header__count">
            <el-icon><Picture /></el-icon>{{ filesCount }}
          </span>
          <button
            v-if="errorCount > 0"
            type="button"
            class="upload-header__error"
            :disabled="uploading"
            @click="requestAction('retry')"
          >
            {{ errorCount }} 失败
          </button>
          <button
            v-if="!uploading"
            type="button"
            class="upload-header__btn-clear"
            aria-label="清空上传列表"
            title="清空上传列表"
            @click="$emit('clear')"
          >
            <el-icon><Delete /></el-icon>
          </button>
        </div>
      </Transition>
      <button
        v-if="metadataStatus === 'error'"
        type="button"
        class="upload-header__btn-metadata"
        :disabled="uploading"
        @click="requestAction('retry-metadata')"
      >
        重试元数据
      </button>
      <button
        v-if="canUpload"
        type="button"
        class="upload-header__btn-upload"
        :disabled="uploading"
        @click="requestAction('upload')"
      >
        <el-icon v-if="uploading" class="is-loading"><Loading /></el-icon>
        <el-icon v-else><Upload /></el-icon>
        <span>{{ uploading ? `${progress}%` : '上传' }}</span>
      </button>
    </div>
  </div>
</template>

<script setup>
import { Picture, Delete, Upload, Loading } from '@element-plus/icons-vue'
import { useCredentialsStore } from '@/stores/credentials'
import { useAiConfigurationGuard } from '@/composables/useAiConfigurationGuard'

const credentialsStore = useCredentialsStore()
const { requireAiConfiguration } = useAiConfigurationGuard()
const props = defineProps({
  currentSeries: { type: String, default: 'desktop' },
  aiAnalyzing: { type: Boolean, default: false },
  aiAnalyzingCount: { type: Number, default: 0 },
  filesCount: { type: Number, default: 0 },
  errorCount: { type: Number, default: 0 },
  uploading: { type: Boolean, default: false },
  progress: { type: Number, default: 0 },
  canUpload: { type: Boolean, default: true },
  metadataStatus: { type: String, default: 'idle' }
})
const emit = defineEmits(['series-change', 'retry-metadata', 'retry', 'clear', 'upload'])

function requestAction(action) {
  if (props.uploading || !props.canUpload || !requireAiConfiguration()) return
  emit(action)
}
</script>

<style scoped lang="scss">
.upload-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  padding-bottom: 12px;
  margin-bottom: 12px;
  border-bottom: 1px solid var(--studio-border, #30343b);
  flex-shrink: 0;
  min-height: 0;
}

.upload-header__model {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  min-width: 0;
  padding: 5px 12px;
  border: 1px solid var(--studio-border, #30343b);
  border-radius: 999px;
  background: var(--studio-surface, #191b1e);
}

.upload-header__status-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex-shrink: 0;
  background: var(--el-color-warning, #e6a23c);

  &--ready {
    background: var(--el-color-success, #67c23a);
  }
}

.upload-header__ai-btn-text {
  max-width: 220px;
  overflow: hidden;
  text-overflow: ellipsis;
  color: var(--studio-text, #f3f4f6);
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
}

.upload-header__ai-btn-provider {
  color: var(--studio-muted, #a1a6b0);
  font-size: 11px;
}

.upload-header__ai-btn-badge {
  padding: 2px 7px;
  border-radius: 999px;
  color: var(--el-color-warning, #e6a23c);
  background: var(--studio-raised, #22252a);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

.upload-header__ai-settings {
  flex-shrink: 0;
  color: var(--studio-accent, #a8c7fa);
  font-size: 12px;
  text-decoration: none;

  &:hover {
    text-decoration: underline;
  }
}

.upload-header__actions,
.upload-header__stats {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.upload-header__count {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 0 6px;
  font-size: 12px;
  color: var(--studio-muted, #a1a6b0);
  font-variant-numeric: tabular-nums;
}

.upload-header__btn-clear,
.upload-header__btn-metadata,
.upload-header__error {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 32px;
  padding: 0 10px;
  border: 1px solid var(--studio-border, #30343b);
  border-radius: 999px;
  background: transparent;
  color: var(--studio-muted, #a1a6b0);
  cursor: pointer;
  font-size: 12px;
  transition:
    color 160ms var(--studio-ease-out),
    border-color 160ms var(--studio-ease-out),
    background-color 160ms var(--studio-ease-out);
}

.upload-header__btn-clear:hover {
  color: var(--el-color-danger, #f56c6c);
  border-color: rgba(245, 108, 108, 0.35);
}

.upload-header__error {
  color: var(--el-color-danger, #f56c6c);
}

.upload-header__btn-metadata {
  color: var(--el-color-warning, #e6a23c);
}

.upload-header__btn-upload {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  min-height: 34px;
  padding: 0 16px;
  border: 1px solid transparent;
  border-radius: 999px;
  background: var(--studio-accent, #a8c7fa);
  color: #111214;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  transition: filter 160ms var(--studio-ease-out);

  &:hover:not(:disabled) {
    filter: brightness(1.06);
  }

  &:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }
}

.upload-header button:focus-visible,
.upload-header a:focus-visible {
  outline: 2px solid var(--studio-accent, #a8c7fa);
  outline-offset: 3px;
}

.is-loading {
  animation: spin 1s linear infinite;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

@media (max-width: 640px) {
  .upload-header__actions {
    width: 100%;
    justify-content: flex-end;
  }
}

@media (prefers-reduced-motion: reduce) {
  .upload-header * {
    transition: none;
  }
  .is-loading {
    animation-duration: 2s;
  }
}
</style>
