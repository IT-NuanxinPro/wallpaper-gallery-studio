<template>
  <el-dialog
    :model-value="modelValue"
    :title="reschedule ? '调整排期' : '预约图片发布'"
    width="min(560px, calc(100vw - 32px))"
    class="image-schedule-dialog"
    :close-on-click-modal="!busy"
    :close-on-press-escape="!busy"
    :show-close="!busy"
    @update:model-value="$emit('update:modelValue', $event)"
  >
    <div class="schedule-dialog">
      <p class="schedule-dialog__hint">每天一批，同日已有预约时顺延。时间为中国标准时间。</p>
      <div v-if="!reschedule" class="schedule-dialog__files" aria-label="本批图片">
        <div v-for="file in files" :key="file.id" class="schedule-dialog__file">
          <span :title="file.name">{{ file.name }}</span>
          <small
            >{{ file.targetL1 || '未分类' }}{{ file.targetL2 ? ` / ${file.targetL2}` : '' }}</small
          >
        </div>
      </div>
      <p v-if="!reschedule" class="schedule-dialog__hint">
        JPEG / PNG / WebP · 每批 1–100 张 · 每张不超过 25 MiB
      </p>
      <label class="schedule-dialog__field">
        <span>发布时间</span>
        <CustomSelect
          v-model="mode"
          :options="timeOptions"
          :filterable="false"
          placeholder="选择发布时间"
        />
      </label>
      <Transition name="studio-feedback">
        <label v-if="mode === '指定时间'" class="schedule-dialog__field">
          <span>日期与时间</span>
          <el-date-picker
            v-model="dateTime"
            type="datetime"
            value-format="YYYY-MM-DDTHH:mm"
            format="YYYY-MM-DD HH:mm"
            placeholder="中国标准时间"
            :clearable="false"
          />
        </label>
      </Transition>
      <label v-if="!reschedule" class="schedule-dialog__review">
        <input v-model="reviewed" type="checkbox" :disabled="busy" />
        <span>已审核本批 {{ files.length }} 张图片的 AI 结果和分类</span>
      </label>
      <Transition name="studio-feedback">
        <p v-if="error || localError" role="alert" class="schedule-dialog__error">
          {{ error || localError }}
        </p>
      </Transition>
      <p v-if="busy" role="status" class="schedule-dialog__hint">
        {{
          progress.total
            ? `已暂存 ${progress.completed} / ${progress.total} 张`
            : '正在固定批次与保存原图…'
        }}
      </p>
    </div>
    <template #footer>
      <button
        type="button"
        class="schedule-button"
        :disabled="busy"
        @click="$emit('update:modelValue', false)"
      >
        返回
      </button>
      <button
        type="button"
        class="schedule-button schedule-button--primary"
        :disabled="busy || (!reschedule && !reviewed)"
        @click="confirm"
      >
        {{ busy ? '提交中…' : reschedule ? '保存排期' : '确认并暂存' }}
      </button>
    </template>
  </el-dialog>
</template>

<script setup>
import { ref, watch, computed } from 'vue'
import { ElDialog, ElDatePicker } from 'element-plus'
import CustomSelect from '@/components/common/CustomSelect.vue'
import { chinaDateTimeToIso } from './domain'
import './schedule.scss'

const props = defineProps({
  modelValue: Boolean,
  reschedule: Boolean,
  busy: Boolean,
  files: { type: Array, default: () => [] },
  error: { type: String, default: '' },
  progress: { type: Object, default: () => ({ completed: 0, total: 0 }) }
})
const emit = defineEmits(['update:modelValue', 'confirm'])
const mode = ref('明天 09:00')
const dateTime = ref('')
const reviewed = ref(false)
const localError = ref('')
const timeOptions = computed(() => (props.reschedule ? ['指定时间'] : ['明天 09:00', '指定时间']))
watch(
  () => props.modelValue,
  open => {
    if (!open) return
    mode.value = props.reschedule ? '指定时间' : '明天 09:00'
    reviewed.value = false
    localError.value = ''
    dateTime.value = ''
  }
)
function confirm() {
  try {
    const scheduledAt = mode.value === '指定时间' ? chinaDateTimeToIso(dateTime.value) : undefined
    if (scheduledAt && new Date(scheduledAt).getTime() <= Date.now())
      throw new Error('请选择未来的预约时间')
    localError.value = ''
    emit('confirm', { reviewed: reviewed.value, scheduledAt })
  } catch (error) {
    localError.value = error.message
  }
}
</script>
