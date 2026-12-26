<template>
  <div class="print">
    <header class="head"><div><p class="eyebrow">PRINT WORKSPACE</p><h1>工位打印</h1><p class="page-description">选择产品、查看模板并按数量打印。</p></div><div class="print-status"><span class="status" :class="serviceOk ? 'ok' : 'bad'">{{ serviceOk ? '打印服务正常' : '打印服务未启动' }}</span><span v-if="boundName" class="bound">工位：{{ boundName }}</span></div></header>
    <el-alert v-if="error" :title="error" type="error" show-icon :closable="false" />
    <div class="print-layout">
      <section class="print-config station-panel">
        <h2>打印配置</h2>
        <div class="config-body">
          <label class="field-label">产品</label>
          <el-select v-model="productId" placeholder="选择产品" aria-label="选择产品" @change="loadCodes"><el-option v-for="p in products" :key="p.id" :label="p.name" :value="p.id" /></el-select>
          <label class="field-label">当前打印机</label>
          <p class="default-printer">{{ printerName || '请到工位状态选择打印机' }}</p>
          <div class="available-codes"><span>当前可打印码</span><strong>{{ total }} <small>个</small></strong></div>
          <label class="field-label">打印数量</label>
          <el-input-number v-model="quantity" :min="1" :max="Math.max(total, 1)" aria-label="打印数量" />
          <el-button class="start-print" type="primary" :loading="printing" :disabled="!canPrint" @click="doPrint">开始打印</el-button>
          <p v-if="printing && progress" class="hint">打印进度：{{ progress.done }} / {{ progress.total }}</p>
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
          <div v-if="hasLocked" class="failure-action"><el-button type="warning" :loading="confirming" @click="doConfirmFailed">标记失败并回退</el-button></div>
        </section>
        <TaskView v-if="workstationId" :workstation-id="workstationId" :printer-name="printerName" :service-ok="serviceOk" />
      </div>
    </div>
  </div>
</template>
<script setup lang="ts">
import { ElMessage } from 'element-plus'
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'

import { ApiError, getBoundWorkstationId, getBoundPrinter, setBoundPrinter, request } from '../api/client'
import { getMachineBinding, setWorkstationPrinter } from '../api/workstation'
import {
  confirmPrint,
  listPrintableCodes,
  startPrintByQuantity,
  type ConfirmItem,
  type TemplatePreview as TemplatePreviewData,
} from '../api/print'
import { isPrintServiceAlive, getDefaultPrinter, listPrinters, print } from '../api/print-service'
import { useHeartbeat } from '../composables/useHeartbeat'
import TaskView from './TaskView.vue'
import TemplatePreview from '../components/TemplatePreview.vue'
const preview = ref<TemplatePreviewData | null>(null)
const emit = defineEmits<{ 'template-change': [template: TemplatePreviewData | null] }>()
watch(preview, value => emit('template-change', value))

interface TaskRow {
  code_value: string
  outcome: 'accepted' | 'rejected' | 'printed' | 'rolled_back'
  message?: string
}

const workstationId = ref<number | null>(null)
const boundName = ref<string | null>(null)
const products = ref<{ id: number; name: string }[]>([])
const productId = ref<number | null>(null)
const printerName = ref<string>('')
const quantity = ref(1)
const total = ref(0)
const task = ref<TaskRow[]>([])
/** 已预占但尚未确认的码 —— 这些才是"打印中"，可以标记失败回退 */
const locked = ref<string[]>([])
/** 每批向服务端取的码数：分批预占/出纸/确认，锁只占用一批的时间，内存也只随一批增长 */
const CHUNK_SIZE = 50
/** 结果表只保留最近这些行，避免大批量打印时 DOM 无限增长 */
const MAX_TASK_ROWS = 200
const progress = ref<{ done: number; total: number } | null>(null)

const printing = ref(false)
const confirming = ref(false)
const serviceOk = ref(false)
const error = ref<string | null>(null)

const canPrint = computed(
  () => !!workstationId.value && !!productId.value && !!printerName.value && serviceOk.value && total.value > 0 && !printing.value,
)
const hasLocked = computed(() => locked.value.length > 0)

function tagType(row: TaskRow): 'success' | 'danger' | 'warning' | 'info' {
  if (row.outcome === 'printed') return 'success'
  if (row.outcome === 'rejected') return 'danger'
  if (row.outcome === 'rolled_back') return 'warning'
  return 'info'
}

function tagLabel(row: TaskRow): string {
  return {
    accepted: '已出纸',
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

function appendTask(rows: TaskRow[]): void {
  task.value = [...task.value, ...rows].slice(-MAX_TASK_ROWS)
}

async function doPrint(): Promise<void> {
  if (!workstationId.value || !productId.value) return
  error.value = null
  await refreshServiceStatus()
  if (!serviceOk.value || !printerName.value) {
    ElMessage.warning('请到工位状态选择可用打印机，并确认打印服务正常')
    return
  }
  printing.value = true
  const activePrinter = printerName.value
  const target = quantity.value
  let remaining = target
  progress.value = { done: 0, total: target }

  try {
    while (remaining > 0) {
      const requested = Math.min(CHUNK_SIZE, remaining)
      // 1) 预占：服务端从码池取码、置为"打印中"并返回模板
      const response = await startPrintByQuantity(
        workstationId.value,
        productId.value,
        requested,
        activePrinter,
      )

      appendTask([
        ...response.accepted.map(
          (a): TaskRow => ({ code_value: a.code_value, outcome: 'accepted' }),
        ),
        ...response.rejected.map(
          (r): TaskRow => ({ code_value: r.code_value, outcome: 'rejected', message: r.message }),
        ),
      ])
      const batchCodes = response.accepted.map((a) => a.code_value)
      locked.value = [...new Set([...locked.value, ...batchCodes])]

      const received = response.accepted.length + response.rejected.length
      remaining -= received
      progress.value = { done: target - Math.max(remaining, 0), total: target }

      if (!response.accepted.length) {
        if (received === 0) ElMessage.warning('没有可打印的码')
        break
      }

      // 2) 出纸：经本地打印服务逐张静默打印
      const results: ConfirmItem[] = []
      let succeeded = 0
      for (const item of response.accepted) {
        const outcome = await print({
          doc: item.elements_json,
          data: item.data,
          deviceName: activePrinter,
        })
        if (outcome.ok) succeeded += 1
        results.push(
          outcome.ok
            ? { code_value: item.code_value, outcome: 'succeeded', printer_name: activePrinter }
            : {
                code_value: item.code_value,
                outcome: 'failed',
                failure_reason: outcome.error ?? '打印服务报错',
              },
        )
      }

      // 3) 确认本批：成功置"已打印"，失败回退（不计补打）
      const confirmed = await confirmPrint(workstationId.value, results)
      // 按码值查表，不能按下标对齐——服务端的 confirmed 顺序与 results 不保证一致
      const outcomeByCode = new Map(results.map((r) => [r.code_value, r.outcome]))
      const okSet = new Set(
        confirmed.confirmed.filter((value) => outcomeByCode.get(value) === 'succeeded'),
      )
      const failedSet = new Set(
        confirmed.confirmed.filter((value) => outcomeByCode.get(value) === 'failed'),
      )

      task.value = task.value.map((row) => {
        if (okSet.has(row.code_value)) return { ...row, outcome: 'printed' as const }
        if (failedSet.has(row.code_value)) {
          return { ...row, outcome: 'rolled_back' as const, message: '打印失败，已回退' }
        }
        return row
      })
      const confirmedSet = new Set(confirmed.confirmed)
      locked.value = locked.value.filter((code) => !confirmedSet.has(code))

      // 确认被拒（例如码已被超时回退）说明这批锁已失效，继续取码只会产生更多无法确认的码
      if (confirmed.rejected.length) break
      // 整批都出纸失败通常是打印机异常，继续取码只会把剩余码也打失败
      if (succeeded === 0) break
      // 服务端可打印码不足，已全部取出
      if (received < requested) break
    }

    await loadCodes()
  } catch (e) {
    fail(e, '打印失败')
  } finally {
    progress.value = null
    printing.value = false
  }
}

async function doConfirmFailed(): Promise<void> {
  if (!workstationId.value || !locked.value.length) return
  confirming.value = true
  const lockedCodes = locked.value
  try {
    const results: ConfirmItem[] = lockedCodes.map((code) => ({
      code_value: code,
      outcome: 'failed',
      failure_reason: '操作员标记打印失败',
    }))
    await confirmPrint(workstationId.value, results)
    const lockedSet = new Set(lockedCodes)
    task.value = task.value.map((row) =>
      lockedSet.has(row.code_value)
        ? { ...row, outcome: 'rolled_back' as const, message: '已标记失败，码已回退' }
        : row,
    )
    locked.value = []
    await loadCodes()
    ElMessage.success('已回退，可重新打印')
  } catch (e) {
    fail(e, '标记失败失败')
  } finally {
    confirming.value = false
  }
}

let poll: ReturnType<typeof setInterval> | null = null

async function refresh(): Promise<void> {
  // 打印与结果确认期间保留正在处理的码，完成后原流程会刷新。
  if (printing.value || confirming.value) return
  await Promise.all([refreshServiceStatus(), loadCodes()])
}
defineExpose({ refresh })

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
