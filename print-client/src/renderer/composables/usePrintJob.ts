import { computed, ref } from 'vue'
import { confirmPrint, dispatchPrint, startPrintByQuantity, type ConfirmItem } from '../api/print'
import { print } from '../api/print-service'

export interface TaskRow {
  code_value: string
  outcome: 'accepted' | 'rejected' | 'printed' | 'rolled_back'
  message?: string
}

const CHUNK_SIZE = 50
const MAX_TASK_ROWS = 200

export function usePrintJob() {
  const task = ref<TaskRow[]>([])
  const progress = ref<{ done: number; total: number } | null>(null)
  const printing = ref(false)
  const confirming = ref(false)
  const busy = computed(() => printing.value || confirming.value)
  const pending = ref<ConfirmItem[]>([])
  const uncertain = ref('')
  const hasPending = computed(() => pending.value.length > 0 || !!uncertain.value)
  let station = 0
  let printer = ''
  let jobId = ''
  const key = () => 'lms.print.pending.v2.' + station

  function save() {
    if (!hasPending.value) {
      localStorage.removeItem(key())
      return
    }
    localStorage.setItem(key(), JSON.stringify({
      jobId, printer, pending: pending.value, uncertain: uncertain.value,
    }))
  }

  async function restore(stationId: number) {
    station = stationId
    const raw = localStorage.getItem(key())
    if (!raw) return
    const saved = JSON.parse(raw)
    jobId = saved.jobId
    printer = saved.printer
    pending.value = saved.pending
    uncertain.value = saved.uncertain
    const values = pending.value.map(r => r.code_value)
    if (uncertain.value) values.push(uncertain.value)
    task.value = values.map(code_value => ({ code_value, outcome: 'accepted' }))
    progress.value = { done: 0, total: values.length }
    if (uncertain.value) return '上次打印中断，请核对码 ' + uncertain.value + ' 的出纸情况'
    return retry()
  }

  // 只重发尚未确认的结果，绝不再次向打印机发送标签。
  async function submit(): Promise<string | undefined> {
    const results = pending.value
    if (!results.length) return
    const response = await confirmPrint(station, results)
    const confirmed = new Set(response.confirmed)
    const rejected = new Map(response.rejected.map(r => [r.code_value, r.message]))
    const outcomes = new Map(results.map(r => [r.code_value, r.outcome]))
    for (const row of task.value) {
      const code = row.code_value
      if (row.outcome !== 'accepted' || !outcomes.has(code)) continue
      if (rejected.has(code)) {
        row.outcome = 'rejected'
        row.message = rejected.get(code)
      } else if (confirmed.has(code)) {
        row.outcome = outcomes.get(code) === 'succeeded' ? 'printed' : 'rolled_back'
        row.message = row.outcome === 'printed' ? undefined : '未打印，已回退'
        if (row.outcome === 'printed' && progress.value) progress.value.done++
      }
    }
    // 明确拒绝代表这次确认已终止，不能把旧结果套用在后续的新锁上。
    pending.value = results.filter(r => !confirmed.has(r.code_value) && !rejected.has(r.code_value))
    save()
    if (rejected.size) return '有 ' + rejected.size + ' 个码被服务器拒绝，请核对打印明细。' + response.rejected[0].message
    if (pending.value.length) return '部分结果未收到回执，请重试提交'
  }

  async function start(stationId: number, productId: number, quantity: number, getPrinter: () => Promise<string>) {
    if (busy.value || hasPending.value) return
    printing.value = true
    station = stationId
    try {
      printer = await getPrinter()
      if (!printer) return '请到工位状态选择可用打印机，并确认打印服务正常'
      task.value = []
      progress.value = { done: 0, total: quantity }
      let remaining = quantity
      while (remaining > 0) {
        const requested = Math.min(CHUNK_SIZE, remaining)
        const { accepted, rejected } = await startPrintByQuantity(station, productId, requested, printer)
        const rows: TaskRow[] = [
          ...accepted.map(a => ({ code_value: a.code_value, outcome: 'accepted' as const })),
          ...rejected.map(r => ({ code_value: r.code_value, outcome: 'rejected' as const, message: r.message })),
        ]
        task.value = [...task.value, ...rows].slice(-MAX_TASK_ROWS)
        if (!accepted.length) return rejected.length ? rejected[0].message : '没有更多可打印的码'
        remaining -= rows.length
        jobId = accepted[0].job_id
        if (!jobId || accepted.some(a => a.job_id !== jobId)) {
          return '服务端未返回有效任务编号，请升级后台后再打印'
        }
        // 写入先于派发。崩溃恢复时，尚未送出的标签只能回退，绝不自动重打。
        pending.value = accepted.map(a => ({
          job_id: jobId, code_value: a.code_value, outcome: 'failed', failure_reason: '未送至打印机',
        }))
        save()
        let stopped = false
        for (const item of accepted) {
          const code_value = item.code_value
          try {
            const auth = await dispatchPrint(station, jobId, code_value)
            if (!auth.authorized) throw new Error('未获得打印授权')
          } catch {
            stopped = true
            break
          }
          const index = pending.value.findIndex(r => r.code_value === code_value)
          pending.value.splice(index, 1)
          uncertain.value = code_value
          save()
          try {
            const result = await print({ doc: item.elements_json, data: item.data, deviceName: printer })
            pending.value.splice(index, 0, result.ok
              ? { job_id: jobId, code_value, outcome: 'succeeded', printer_name: printer }
              : { job_id: jobId, code_value, outcome: 'failed', failure_reason: (result.error || '打印失败').slice(0, 255) })
            uncertain.value = ''
          } catch {
            break
          }
          save()
        }
        const results = pending.value
        const warning = await submit()
        if (warning) return warning
        if (stopped) return '打印授权失效或网络中断，已停止送印，请核对本次任务'
        if (uncertain.value) return '打印中断，请核对码 ' + uncertain.value + ' 的出纸情况'
        if (results.some(r => r.outcome === 'failed') || rejected.length) {
          return '部分标签未打印，已暂停后续取码，请核对本次任务'
        }
        if (rows.length < requested) return '可打印码不足，已按实际数量打印'
      }
    } finally {
      printing.value = false
    }
  }

  async function retry(printed?: boolean) {
    if (busy.value || !hasPending.value) return
    confirming.value = true
    try {
      if (uncertain.value) {
        if (printed === undefined) return '请先核对出纸情况'
        pending.value.push(printed
          ? { job_id: jobId, code_value: uncertain.value, outcome: 'succeeded', printer_name: printer }
          : { job_id: jobId, code_value: uncertain.value, outcome: 'failed', failure_reason: '操作员确认未出纸' })
        uncertain.value = ''
      }
      save()
      return await submit()
    } finally {
      confirming.value = false
    }
  }

  return { task, printing, confirming, progress, busy, hasPending, uncertain, start, retry, restore }
}
