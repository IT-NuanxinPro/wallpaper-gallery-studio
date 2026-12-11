<template>
  <button class="schedule-button" type="button" :disabled="disabled || busy" @click="openDialog">
    预约发布
  </button>
  <ScheduleDialog
    v-model="open"
    :files="frozenFiles"
    :busy="busy"
    :progress="progress"
    :error="error"
    @confirm="submit"
  />
</template>

<script setup>
import { ref, shallowRef } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import { useImageSchedule } from './use-image-schedule'
import { freezeImageManifest } from './domain'
import { useConfigStore } from '@/stores/config'
import ScheduleDialog from './ScheduleDialog.vue'

const props = defineProps({ files: { type: Array, required: true }, disabled: Boolean })
const emit = defineEmits(['frozen', 'busy'])
const router = useRouter()
const workspace = useImageSchedule()
const { busy, error, progress } = workspace
const config = useConfigStore()
const open = ref(false)
const frozenFiles = shallowRef([])
function openDialog() {
  try {
    workspace.api.assertReady()
    freezeImageManifest(props.files, config.config, true)
    frozenFiles.value = props.files.map(file => ({
      ...file,
      aiMetadata: JSON.parse(JSON.stringify(file.aiMetadata))
    }))
    error.value = ''
    open.value = true
  } catch (failure) {
    ElMessage.warning(failure.message)
  }
}
async function submit(options) {
  emit('busy', true)
  let frozen = false
  try {
    await workspace.submit(frozenFiles.value, {
      ...options,
      onFrozen: ids => {
        frozen = true
        emit('frozen', ids)
      }
    })
    open.value = false
    ElMessage.success('原图已暂存，等待云端校验与排期')
  } catch (failure) {
    if (frozen) {
      open.value = false
      ElMessage.warning(`批次已保留，可在排期页继续：${failure.message}`)
    }
  } finally {
    emit('busy', false)
  }
  if (frozen) await router.push('/image-schedule')
}
</script>
