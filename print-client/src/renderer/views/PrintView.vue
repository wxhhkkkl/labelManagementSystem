<template>
  <div class="print">
    <header class="head"><div><p class="eyebrow">PRINT WORKSPACE</p><h1>工位打印</h1><p class="page-description">选择产品、查看模板并按数量打印。</p></div><div class="print-status"><span class="status" :class="serviceOk ? 'ok' : 'bad'">{{ serviceOk ? '打印服务正常' : '打印服务未启动' }}</span><span v-if="boundName" class="bound">工位：{{ boundName }}</span></div></header>
    <el-alert v-if="error" :title="error" type="error" show-icon :closable="false" />
    <div class="print-layout">
      <section class="print-config station-panel">
        <h2>打印配置</h2>
        <div class="config-body">
          <label class="field-label">产品</label>
          <el-select v-model="productId" :disabled="busy || hasPending" placeholder="选择产品" aria-label="选择产品" @change="loadCodes"><el-option v-for="p in products" :key="p.id" :label="p.name" :value="p.id" /></el-select>
          <label class="field-label">当前打印机</label>
          <p class="default-printer">{{ printerName || '请到工位状态选择打印机' }}</p>
          <div class="available-codes"><span>当前可打印码</span><strong>{{ total }} <small>个</small></strong></div>
          <label class="field-label">打印数量</label>
          <el-input-number v-model="quantity" :disabled="busy || hasPending" :precision="0" :min="1" :max="Math.max(total, 1)" aria-label="打印数量" />
          <el-button class="start-print" type="primary" :loading="printing" :disabled="!canPrint" @click="doPrint">开始打印</el-button>
          <p v-if="progress" class="hint">已确认打印：{{ progress.done }} / {{ progress.total }}</p>
          <p class="hint">可打印码由本公司全部工位共享。打印失败后可标记并回退。</p>
        </div>
      </section>
      <section class="station-panel template-panel">
        <h2>当前模板</h2>
        <template v-if="preview">
          <p class="template-caption">{{ preview.name }} · V{{ preview.version_no }}<br>{{ preview.elements_json.paper_width_mm }} × {{ preview.elements_json.paper_height_mm }} mm</p>
          <TemplatePreview :doc="preview.elements_json" :data="preview.data" />
          <p class="preview-note">下一张待打印码的模板。日期、流水号空白处将在首次打印时生成。</p>
        </template>
        <el-empty v-else :image-size="64" description="暂无待打印模板" />
      </section>
      <div class="print-results">
        <section class="station-panel">
          <h2>本次任务</h2>
          <el-table v-if="task.length" :data="task" size="small" height="100%"><el-table-column prop="code_value" label="码值" min-width="200" /><el-table-column label="结果" width="140"><template #default="{ row }"><el-tag :type="tagType(row)" size="small">{{ tagLabel(row) }}</el-tag></template></el-table-column><el-table-column label="说明" min-width="160"><template #default="{ row }">{{ row.message ?? '—' }}</template></el-table-column></el-table>
          <el-empty v-else :image-size="40" description="尚未发起打印" />
          <div v-if="hasPending && !printing" class="failure-action">
            <template v-if="uncertain">
              <el-button :disabled="confirming" @click="retryConfirmation(true)">确认已出纸</el-button>
              <el-button type="warning" :disabled="confirming" @click="retryConfirmation(false)">未出纸并回退</el-button>
            </template>
            <el-button v-else :loading="confirming" @click="retryConfirmation()">重试提交打印结果</el-button>
          </div>
        </section>
        <TaskView v-if="workstationId" :workstation-id="workstationId" :printer-name="printerName" :service-ok="serviceOk" />
      </div>
    </div>
  </div>
</template>
<script setup lang="ts">
import { ElMessage, ElMessageBox } from 'element-plus'
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'

import { ApiError, getBoundWorkstationId, getBoundPrinter, setBoundPrinter, request } from '../api/client'
import { getMachineBinding, setWorkstationPrinter } from '../api/workstation'
import {
  listPrintableCodes,
  type TemplatePreview as TemplatePreviewData,
} from '../api/print'
import { isPrintServiceAlive, getDefaultPrinter, listPrinters } from '../api/print-service'
import { useHeartbeat } from '../composables/useHeartbeat'
import { usePrintJob, type TaskRow } from '../composables/usePrintJob'
import TaskView from './TaskView.vue'
import TemplatePreview from '../components/TemplatePreview.vue'
const preview = ref<TemplatePreviewData | null>(null)
const emit = defineEmits<{ 'template-change': [template: TemplatePreviewData | null] }>()
watch(preview, value => emit('template-change', value))

const workstationId = ref<number | null>(null)
const boundName = ref<string | null>(null)
const products = ref<{ id: number; name: string }[]>([])
const productId = ref<number | null>(null)
const printerName = ref<string>('')
const quantity = ref(1)
const total = ref(0)
const serviceOk = ref(false)
const error = ref<string | null>(null)
const { task, printing, confirming, progress, busy, hasPending, uncertain, start, retry, restore } = usePrintJob()
const canPrint = computed(
  () => !!workstationId.value && !!productId.value && !!printerName.value && serviceOk.value &&
    total.value > 0 && !busy.value && !hasPending.value && Number.isInteger(quantity.value) && quantity.value > 0,
)

function tagType(row: TaskRow): 'success' | 'danger' | 'warning' | 'info' {
  if (row.outcome === 'printed') return 'success'
  if (row.outcome === 'rejected') return 'danger'
  if (row.outcome === 'rolled_back') return 'warning'
  return 'info'
}

function tagLabel(row: TaskRow): string {
  return {
    accepted: '待确认',
    printed: '已打印',
    rejected: '被拒绝',
    rolled_back: '已回退',
  }[row.outcome]
}

function fail(e: unknown, fallback: string): void {
  error.value = e instanceof ApiError ? e.body.message : fallback
  ElMessage.error(error.value)
}

async function refreshServiceStatus(): Promise<void> {
  serviceOk.value = await isPrintServiceAlive()
  if (serviceOk.value) {
    try {
      const saved = getBoundPrinter()
      const selected = saved ?? await getDefaultPrinter() ?? ''
      printerName.value = (await listPrinters()).includes(selected) ? selected : ''
      if (!saved && printerName.value && workstationId.value) {
        await setWorkstationPrinter(workstationId.value, selected)
        setBoundPrinter(selected)
      }
    } catch {
      printerName.value = ''
    }
  }
}

let codeRequest = 0
async function loadCodes(): Promise<void> {
  const currentRequest = ++codeRequest
  preview.value = null
  total.value = 0
  if (!workstationId.value || !productId.value) return
  try {
    // 打印时由服务端按数量取码，这里只需要总数与模板预览
    const page = await listPrintableCodes(workstationId.value, productId.value, 1, 1)
    if (currentRequest !== codeRequest) return
    total.value = page.total
    quantity.value = Math.min(quantity.value, Math.max(page.total, 1))
    const nextPreview = await request<typeof preview.value>(`/api/v1/workstation/template?workstation_id=${workstationId.value}&product_id=${productId.value}`)
    if(currentRequest === codeRequest) preview.value = nextPreview
  } catch (e) {
    fail(e, '加载可打印码失败')
  }
}

async function doPrint(): Promise<void> {
  if (!canPrint.value || !workstationId.value || !productId.value) return
  error.value = null
  try {
    const warning = await start(workstationId.value, productId.value, quantity.value, async () => {
      await refreshServiceStatus()
      return serviceOk.value ? printerName.value : ''
    })
    if (warning) ElMessage.warning(warning)
  } catch (e) {
    fail(e, '打印中断，请核对出纸情况和本次任务')
  } finally {
    await loadCodes()
  }
}

async function retryConfirmation(printed?: boolean): Promise<void> {
  if (busy.value || !hasPending.value) return
  if (uncertain.value) {
    const action = printed ? '已出纸，将记录为打印成功' : '未出纸且不在打印队列中，将回退为可打印'
    try {
      await ElMessageBox.confirm('请核对码 ' + uncertain.value + ' ' + action + '。是否确认？', '核对打印结果')
    } catch { return }
  }
  error.value = null
  try {
    const warning = await retry(printed)
    if (warning) ElMessage.warning(warning)
    else ElMessage.success('服务器已确认打印结果')
  } catch (e) {
    fail(e, '提交失败，请重试')
  } finally {
    await loadCodes()
  }
}

let poll: ReturnType<typeof setInterval> | null = null

async function refresh(): Promise<void> {
  // 打印与结果确认期间保留正在处理的码，完成后原流程会刷新。
  if (printing.value || confirming.value) return
  await Promise.all([refreshServiceStatus(), loadCodes()])
}
defineExpose({ refresh, busy })

// 心跳必须持续上报：服务端靠它判断本工位是否在线，
// 停发超过 30 秒后对该工位的补打就会被拒绝（FR-056）
const heartbeat = useHeartbeat(
  () => workstationId.value,
  () => serviceOk.value,
)

onMounted(async () => {
  window.addEventListener('lms:printer-changed', refreshServiceStatus)
  workstationId.value = getBoundWorkstationId()
  try {
    const currentBinding = await getMachineBinding()
    boundName.value = currentBinding?.name ?? null
    if (workstationId.value) {
      try {
        const warning = await restore(workstationId.value)
        if (warning) ElMessage.warning(warning)
      } catch (e) {
        fail(e, '恢复上次打印任务失败，请核对待确认结果')
      }
    }
    const items = await request<{ id: number; name: string; status: string }[]>('/api/v1/products/options')
    products.value = items.filter(product => product.status === 'active')
    if (productId.value === null && products.value.length === 1) {
      productId.value = products.value[0].id
      await loadCodes()
    }
  } catch (e) {
    fail(e, '加载产品失败')
  }
  await refreshServiceStatus()
  if (workstationId.value) heartbeat.start()
  // 打印服务可能稍后才起来（或中途重启），定期探测而不是只测一次
  poll = setInterval(refreshServiceStatus, 5000)
})

onUnmounted(() => {
  if (poll !== null) clearInterval(poll)
  heartbeat.stop()
  window.removeEventListener('lms:printer-changed', refreshServiceStatus)
})
</script>
