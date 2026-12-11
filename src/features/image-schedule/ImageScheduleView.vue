<template>
  <MainLayout>
    <section class="image-schedule">
      <header class="image-schedule__header">
        <div>
          <h1>图片排期</h1>
          <p>{{ repositoryLabel }} · 中国标准时间</p>
        </div>
        <div class="image-schedule__actions">
          <router-link class="schedule-button" to="/upload">添加图片</router-link>
          <button class="schedule-button" :disabled="loading || busy" @click="refresh">
            {{ loading ? '刷新中…' : '刷新' }}
          </button>
        </div>
      </header>
      <Transition name="studio-feedback">
        <p v-if="error" role="alert" class="schedule-dialog__error">{{ error }}</p>
      </Transition>
      <Transition name="studio-feedback">
        <p v-if="busy" role="status" class="image-schedule__progress">
          {{
            progress.total
              ? `正在暂存 ${progress.completed} / ${progress.total} 张`
              : '正在更新批次…'
          }}
        </p>
      </Transition>
      <div class="image-schedule__list" data-scroll-region :aria-busy="loading">
        <div v-if="!api.configured" class="image-schedule__empty">
          尚未配置图片预约服务，请在工作台配置服务地址。
        </div>
        <div v-else-if="!rows.length && !loading" class="image-schedule__empty">
          <h2>暂无预约批次</h2>
          <p>在图片上传页完成 AI 和分类审核后，选择预约发布。</p>
        </div>
        <article v-for="row in rows" :key="row.id" class="image-schedule__row">
          <div class="image-schedule__row-head">
            <div>
              <h2>
                {{ row.files.length }} 张图片 <small>{{ row.files[0]?.name }}</small>
              </h2>
              <p>{{ formatScheduleTime(row.scheduledAt) }}</p>
            </div>
            <span class="image-schedule__status" :data-status="row.status">{{
              IMAGE_BATCH_STATUS[row.status] || row.status
            }}</span>
          </div>
          <p
            v-if="row.status === 'queued' || row.status === 'preparing'"
            class="image-schedule__hint"
          >
            云端校验原图后进入预约，当前尚未上线。
          </p>
          <p v-if="row.status === 'published'" class="image-schedule__hint">
            上线时间 {{ formatScheduleTime(row.deployedAt || row.publishedAt) }}
          </p>
          <p v-if="row.error" class="schedule-dialog__error">
            {{ typeof row.error === 'string' ? row.error : row.error.message }}
          </p>
          <div class="image-schedule__actions">
            <button
              v-if="row.status === 'uploading'"
              class="schedule-button schedule-button--primary"
              :disabled="busy"
              @click="resume(row)"
            >
              {{ row.session ? '继续暂存' : '选择原图续传' }}
            </button>
            <button
              v-if="row.status === 'uploading' && row.session && !row.localOnly"
              class="schedule-button"
              :disabled="busy"
              @click="chooseSources(row)"
            >
              补选原图
            </button>
            <button
              v-if="row.status === 'failed'"
              class="schedule-button"
              :disabled="busy"
              @click="runAction('retry', row)"
            >
              重试此批
            </button>
            <button
              v-if="
                ['queued', 'scheduled', 'failed'].includes(row.status) &&
                !row.localOnly &&
                row.phase !== 'publish'
              "
              class="schedule-button"
              :disabled="busy"
              @click="editSchedule(row)"
            >
              改期
            </button>
            <button
              v-if="
                ['uploading', 'queued', 'scheduled', 'failed'].includes(row.status) &&
                !row.localOnly &&
                row.phase !== 'publish'
              "
              class="schedule-button"
              :disabled="busy"
              @click="cancel(row)"
            >
              取消预约
            </button>
          </div>
        </article>
      </div>
      <input
        ref="sourcePicker"
        type="file"
        accept="image/jpeg,image/png,image/webp"
        multiple
        hidden
        @change="attachSources"
      />
      <ScheduleDialog
        v-model="scheduleOpen"
        reschedule
        :busy="busy"
        :error="error"
        @confirm="reschedule"
      />
    </section>
  </MainLayout>
</template>

<script setup>
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import MainLayout from '@/components/MainLayout.vue'
import { useConfigStore } from '@/stores/config'
import { useImageSchedule } from './use-image-schedule'
import { IMAGE_BATCH_STATUS, formatScheduleTime } from './domain'
import ScheduleDialog from './ScheduleDialog.vue'
import './schedule.scss'

const workspace = useImageSchedule()
const { api, batches, sessions, busy, loading, error, progress } = workspace
const config = useConfigStore()
const repositoryLabel = `${config.config.owner}/${config.config.repo} · ${config.config.branch}`
const rows = computed(() => {
  const cloud = batches.value.map(batch => ({
    ...batch,
    session: sessions.value.find(session => session.batchId === batch.id)
  }))
  const local = sessions.value
    .filter(
      session => !session.batchId || !batches.value.some(batch => batch.id === session.batchId)
    )
    .map(session => ({
      ...session.manifest,
      id: session.idempotencyKey,
      status: 'uploading',
      session,
      localOnly: true
    }))
  return [...local, ...cloud].sort((a, b) =>
    (a.scheduledAt || '').localeCompare(b.scheduledAt || '')
  )
})
const scheduleOpen = ref(false)
const editing = ref(null)
const sourcePicker = ref(null)
let sourceBatch
let timer
let disposed = false
async function refresh() {
  if (busy.value) return
  await workspace.refresh().catch(() => {})
}
async function poll() {
  if (disposed) return
  if (!document.hidden) await refresh()
  if (!disposed) timer = setTimeout(poll, 5000)
}
async function resume(row) {
  if (!row.session) {
    chooseSources(row)
    return
  }
  try {
    await workspace.resume(row.session)
    ElMessage.success('原图已暂存，等待云端校验')
  } catch {
    /* 错误胶囊由工作区统一显示。 */
  }
}
function chooseSources(row) {
  sourceBatch = row
  sourcePicker.value.click()
}
async function attachSources(event) {
  if (!event.target.files?.length) return
  try {
    const session = await workspace.attachSources(sourceBatch, [...event.target.files])
    await resume({ session })
  } catch (failure) {
    error.value = failure.message
  }
  event.target.value = ''
}
async function runAction(action, row, scheduledAt) {
  try {
    await workspace.updateBatch(action, row, scheduledAt)
    ElMessage.success(
      action === 'cancel'
        ? '预约已取消'
        : action === 'retry'
          ? '原批次已加入重试队列'
          : '排期已更新'
    )
    return true
  } catch (failure) {
    await refresh()
    error.value = failure.message
    return false
  }
}
function editSchedule(row) {
  editing.value = row
  error.value = ''
  scheduleOpen.value = true
}
async function reschedule({ scheduledAt }) {
  if (await runAction('reschedule', editing.value, scheduledAt)) scheduleOpen.value = false
}
async function cancel(row) {
  try {
    await ElMessageBox.confirm(`取消这批 ${row.files.length} 张图片的预约？`, '取消预约', {
      confirmButtonText: '取消预约',
      cancelButtonText: '保留预约',
      type: 'warning'
    })
  } catch {
    return
  }
  await runAction('cancel', row)
}
onMounted(poll)
onUnmounted(() => {
  disposed = true
  clearTimeout(timer)
})
</script>
