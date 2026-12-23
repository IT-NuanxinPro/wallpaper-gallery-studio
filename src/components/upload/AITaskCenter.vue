<template>
  <section class="ai-task-center">
    <div class="ai-task-center__header">
      <div>
        <div class="ai-task-center__title-row">
          <strong>任务中心</strong>
          <span v-if="taskStore.pendingCount > 0" class="ai-task-center__badge">
            {{ taskStore.pendingCount }} 待处理
          </span>
          <label class="ai-task-center__concurrency">
            并发
            <select v-model="taskStore.concurrency" aria-label="AI 分析并发数">
              <option v-for="count in [3, 4, 5]" :key="count" :value="count">{{ count }}</option>
            </select>
          </label>
        </div>
      </div>

      <div class="ai-task-center__stats">
        <span>排队 {{ taskStore.queuedTasks.length }}</span>
        <span>处理中 {{ taskStore.activeTasks.length }}</span>
        <span>完成 {{ taskStore.completedTasks.length }}</span>
        <span v-if="taskStore.failedTasks.length > 0" class="ai-task-center__stat--error">
          失败 {{ taskStore.failedTasks.length }}
        </span>
      </div>
      <button
        class="ai-task-center__toggle"
        type="button"
        :aria-expanded="expanded"
        :aria-controls="detailsId"
        @click="expanded = !expanded"
      >
        {{ expanded ? '收起任务' : '展开任务' }}
        <el-icon :class="{ 'is-expanded': expanded }"><ArrowDown /></el-icon>
      </button>
    </div>

    <div v-if="taskStore.persistenceWarning" class="ai-task-center__warning">
      {{ taskStore.persistenceWarning }}
    </div>

    <el-collapse-transition>
      <div v-show="expanded" :id="detailsId">
        <div v-if="visibleTasks.length > 0" class="ai-task-center__list" data-scroll-region>
          <article
            v-for="(task, index) in visibleTasks"
            :key="task.id"
            class="ai-task-center__item"
          >
            <div class="ai-task-center__index">{{ index + 1 }}</div>
            <div class="ai-task-center__body">
              <div class="ai-task-center__name" :title="task.fileName">{{ task.fileName }}</div>
              <div class="ai-task-center__meta">
                <span>{{ task.modelKey || '未选择模型' }}</span>
                <span>{{ getStatusLabel(task.status) }}</span>
                <span v-if="task.attempts > 0">第 {{ task.attempts }} 次</span>
                <span v-if="task.status === 'queued' && queuePosition(task) > 0">
                  队列第 {{ queuePosition(task) }} 位
                </span>
              </div>
              <div v-if="task.error" class="ai-task-center__error" :title="task.error">
                {{ task.error }}
              </div>
            </div>

            <div class="ai-task-center__status" :class="`ai-task-center__status--${task.status}`">
              <span v-if="task.status === 'analyzing'" class="ai-task-center__spinner"></span>
              <el-icon v-else-if="task.status === 'retrying'"><Timer /></el-icon>
              <el-icon v-else-if="task.status === 'completed'"><Check /></el-icon>
              <el-icon v-else-if="task.status === 'failed'"><WarningFilled /></el-icon>
              <el-icon v-else><MoreFilled /></el-icon>
            </div>

            <button
              v-if="task.status === 'failed'"
              class="ai-task-center__retry"
              :disabled="retryingTaskIds.includes(task.id)"
              @click="handleRetry(task.id)"
            >
              重试
            </button>
          </article>
        </div>

        <div v-else class="ai-task-center__empty">暂无 AI 分析任务</div>
      </div>
    </el-collapse-transition>
  </section>
</template>

<script setup>
import { computed, onMounted, ref, useId } from 'vue'
import { ArrowDown, Check, MoreFilled, Timer, WarningFilled } from '@element-plus/icons-vue'
import { ElMessage } from 'element-plus'
import { useAiTasksStore } from '@/stores/ai-tasks'
import { useAiConfigurationGuard } from '@/composables/useAiConfigurationGuard'
import { resumeAiTaskQueue, retryAiTask } from '@/services/ai/task-runner'

const taskStore = useAiTasksStore()
const { requireAiConfiguration } = useAiConfigurationGuard()
const retryingTaskIds = ref([])
const expanded = ref(false)
const detailsId = useId()

const visibleTasks = computed(() =>
  [...taskStore.tasks]
    .sort((a, b) => {
      const rank = { analyzing: 0, retrying: 1, queued: 2, failed: 3, completed: 4 }
      const rankDiff = (rank[a.status] ?? 9) - (rank[b.status] ?? 9)
      if (rankDiff !== 0) return rankDiff
      return (a.createdAt || 0) - (b.createdAt || 0)
    })
    .slice(0, 12)
)

function getStatusLabel(status) {
  const labels = {
    queued: '排队中',
    analyzing: '分析中',
    retrying: '等待重试',
    completed: '已完成',
    failed: '失败'
  }
  return labels[status] || status
}

function queuePosition(task) {
  if (taskStore.queuedPositionByTaskId instanceof Map) {
    return taskStore.queuedPositionByTaskId.get(task.id) || 0
  }
  return taskStore.queuedTasks.findIndex(item => item.id === task.id) + 1
}

async function handleRetry(taskId) {
  if (retryingTaskIds.value.includes(taskId) || !requireAiConfiguration()) return
  retryingTaskIds.value.push(taskId)
  try {
    await retryAiTask(taskId)
  } catch (error) {
    ElMessage.error(error.message || '任务重试失败')
  } finally {
    retryingTaskIds.value = retryingTaskIds.value.filter(id => id !== taskId)
  }
}

onMounted(async () => {
  await taskStore.initialize()
  resumeAiTaskQueue().catch(error => {
    console.warn('[AiTaskCenter] 自动续跑失败:', error)
  })
})
</script>

<style scoped lang="scss">
@use '@/styles/variables' as *;

.ai-task-center {
  flex-shrink: 0;
  margin-top: $spacing-3;
  padding: $spacing-3;
  border: 1px solid var(--studio-border, #30343b);
  border-radius: 12px;
  background: var(--studio-raised, #22252a);

  &__header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: $spacing-3;
  }

  &__toggle {
    display: flex;
    align-items: center;
    gap: 6px;
    flex: none;
    border: 1px solid var(--studio-border, #30343b);
    border-radius: 8px;
    padding: 5px 8px;
    background: var(--studio-surface, #191b1e);
    color: var(--studio-text, #f3f4f6);
    font-size: 11px;
    cursor: pointer;
    .el-icon {
      transition: transform 180ms var(--studio-ease-out);
    }
    .is-expanded {
      transform: rotate(180deg);
    }
    &:focus-visible {
      outline: 2px solid var(--studio-accent, #a8c7fa);
      outline-offset: 2px;
    }
  }

  &__title-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: $spacing-2;
    color: var(--studio-text, #f3f4f6);
  }

  &__concurrency {
    display: flex;
    align-items: center;
    gap: 6px;
    color: var(--studio-muted, #a1a6b0);
    font-size: 11px;

    select {
      border: 1px solid var(--studio-border, #30343b);
      border-radius: 8px;
      padding: 4px 6px;
      background: var(--studio-surface, #191b1e);
      color: var(--studio-text, #f3f4f6);
      font: inherit;
      color-scheme: dark;
      cursor: pointer;

      &:focus-visible {
        outline: 2px solid var(--studio-accent, #a8c7fa);
        outline-offset: 2px;
      }
    }
  }

  &__badge {
    padding: 2px 7px;
    border-radius: $radius-full;
    background: rgba(168, 199, 250, 0.16);
    color: var(--studio-accent, #a8c7fa);
    font-size: 10px;
  }

  &__stats {
    margin-left: auto;
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: $spacing-2;
    color: var(--studio-muted, #a1a6b0);
    font-size: 11px;
    font-variant-numeric: tabular-nums;
  }

  &__stat--error {
    color: $danger;
  }

  &__warning {
    margin-top: $spacing-2;
    padding: $spacing-2;
    border-radius: $radius-md;
    background: rgba($warning, 0.12);
    color: $warning;
    font-size: 11px;
  }

  &__list {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(250px, 1fr));
    gap: $spacing-2;
    margin-top: 10px;
    max-height: min(154px, 20vh);
    overscroll-behavior: contain;
    scrollbar-width: thin;
    overflow-y: auto;
  }

  &__item {
    display: flex;
    align-items: center;
    gap: $spacing-2;
    min-width: 0;
    padding: $spacing-2;
    border-radius: $radius-md;
    background: var(--studio-surface, #191b1e);
    border: 1px solid var(--studio-border, #30343b);
  }

  &__index {
    width: 22px;
    height: 22px;
    display: grid;
    place-items: center;
    flex-shrink: 0;
    border-radius: 50%;
    background: var(--studio-raised, #22252a);
    color: var(--studio-muted, #a1a6b0);
    font-size: 10px;
  }

  &__body {
    flex: 1;
    min-width: 0;
  }

  &__name {
    overflow: hidden;
    color: var(--studio-text, #f3f4f6);
    font-size: 11px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  &__meta {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-top: 2px;
    color: var(--studio-muted, #a1a6b0);
    font-size: 9px;
  }

  &__error {
    margin-top: 2px;
    overflow: hidden;
    color: $danger;
    font-size: 9px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  &__status {
    width: 24px;
    height: 24px;
    display: grid;
    place-items: center;
    flex-shrink: 0;
    border-radius: 50%;
    background: var(--studio-raised, #22252a);
    color: var(--studio-muted, #a1a6b0);
    font-size: 12px;

    &--completed {
      background: rgba($success, 0.14);
      color: $success;
    }

    &--failed {
      background: rgba($danger, 0.14);
      color: $danger;
    }

    &--retrying {
      background: rgba($warning, 0.14);
      color: $warning;
    }

    &--analyzing {
      background: rgba(168, 199, 250, 0.16);
      color: var(--studio-accent, #a8c7fa);
    }
  }

  &__spinner {
    width: 10px;
    height: 10px;
    border: 2px solid currentColor;
    border-right-color: transparent;
    border-radius: 50%;
    animation: task-spin 0.8s linear infinite;
  }

  &__retry {
    padding: 4px 7px;
    border: 0;
    border-radius: $radius-md;
    background: rgba($danger, 0.14);
    color: $danger;
    font-size: 10px;
    cursor: pointer;
  }

  &__empty {
    padding: $spacing-2;
    color: $gray-500;
    font-size: 11px;
    text-align: center;
  }
}

@keyframes task-spin {
  to {
    transform: rotate(360deg);
  }
}
</style>

<style scoped>
@media (max-width: 520px) {
  .ai-task-center__header {
    flex-wrap: wrap;
    gap: 8px;
  }
  .ai-task-center__stats {
    order: 3;
    width: 100%;
    justify-content: flex-start;
  }
  .ai-task-center__toggle {
    margin-left: auto;
  }
}
@media (prefers-reduced-motion: reduce) {
  .ai-task-center__toggle .el-icon {
    transition: none;
  }
  .ai-task-center__spinner {
    animation: none;
  }
}
</style>
