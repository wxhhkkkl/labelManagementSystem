import { beforeEach, expect, it, vi } from 'vitest'
import { dispatchPrint, confirmPrint, startPrintByQuantity, type AcceptedPrint } from '../../src/renderer/api/print'
import { print } from '../../src/renderer/api/print-service'
import { usePrintJob } from '../../src/renderer/composables/usePrintJob'

vi.mock('../../src/renderer/api/print', () => ({ dispatchPrint: vi.fn(), confirmPrint: vi.fn(), startPrintByQuantity: vi.fn() }))
vi.mock('../../src/renderer/api/print-service', () => ({ print: vi.fn() }))
const printer = async () => 'Printer'
beforeEach(() => {
  vi.resetAllMocks()
  const storage = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    setItem: (k: string, v: string) => storage.set(k, v),
    getItem: (k: string) => storage.get(k),
    removeItem: (k: string) => storage.delete(k),
  })
  vi.mocked(dispatchPrint).mockResolvedValue({ authorized: true })
  let id = 0
  vi.mocked(startPrintByQuantity).mockImplementation(async (_, __, n) => ({
    accepted: Array.from({ length: n }, () => ({ job_id: 'a'.repeat(32), code_value: String(++id) } as AcceptedPrint)),
    rejected: [],
  }))
  vi.mocked(print).mockResolvedValue({ ok: true })
  vi.mocked(confirmPrint).mockImplementation(async (_, items) => ({
    confirmed: items.map(item => item.code_value).reverse(), rejected: [],
  }))
})

it('两批固定同一产品，等待回执期间不能重入、回退或提前计数', async () => {
  const job = usePrintJob()
  let product = 10
  vi.mocked(print).mockImplementationOnce(async () => {
    product = 20
    await job.start(1, product, 2, printer)
    await job.retry(false)
    expect(confirmPrint).not.toHaveBeenCalled()
    return { ok: true }
  })
  vi.mocked(confirmPrint).mockImplementationOnce(async (_, items) => {
    expect(job.progress.value?.done).toBe(0)
    return { confirmed: items.map(i => i.code_value), rejected: [] }
  })
  await job.start(1, product, 51, printer)
  expect(vi.mocked(startPrintByQuantity).mock.calls.map(c => c.slice(1, 3))).toEqual([[10, 50], [10, 1]])
  expect(job.progress.value?.done).toBe(51)
})

it('网络中断后仅重发确认，部分拒绝时不误报回退成功', async () => {
  const job = usePrintJob()
  vi.mocked(print).mockResolvedValueOnce({ ok: false })
  vi.mocked(confirmPrint).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({
    confirmed: ['2'], rejected: [{ code_value: '1', error_code: 'CODE_LOCKED', message: '锁已失效' }],
  })
  await expect(job.start(1, 10, 2, printer)).rejects.toThrow('offline')
  expect(job.hasPending.value).toBe(true)
  expect(await job.retry()).toContain('锁已失效')
  expect(job.task.value.map(r => r.outcome)).toEqual(['rejected', 'printed'])
  expect(job.progress.value?.done).toBe(1)
  expect(print).toHaveBeenCalledTimes(2)
  expect(vi.mocked(confirmPrint).mock.calls[1][1].map(r => r.outcome)).toEqual(['failed', 'succeeded'])
})

it.each([true, false])('本地连接中断后只人工核对出纸不明的那一张，已出纸 %s', async printed => {
  const job = usePrintJob()
  vi.mocked(print).mockResolvedValueOnce({ ok: true }).mockRejectedValueOnce(new Error('offline'))
  await job.start(1, 10, 3, printer)
  expect(job.uncertain.value).toBe('2')
  expect(job.task.value.map(r => r.outcome)).toEqual(['printed', 'accepted', 'rolled_back'])
  await job.retry(printed)
  expect(job.task.value[1].outcome).toBe(printed ? 'printed' : 'rolled_back')
  expect(print).toHaveBeenCalledTimes(2)
})

it('授权失效后停止送印，后续码不会发送至驱动', async () => {
  vi.mocked(dispatchPrint).mockResolvedValueOnce({ authorized: true }).mockRejectedValueOnce(new Error('expired'))
  const job = usePrintJob()
  expect(await job.start(1, 10, 3, printer)).toContain('停止送印')
  expect(print).toHaveBeenCalledTimes(1)
  expect(job.task.value.map(r => r.outcome)).toEqual(['printed', 'rolled_back', 'rolled_back'])
})

it('重启后按工位恢复，只提交原任务的回执，不重复送印', async () => {
  vi.mocked(confirmPrint).mockRejectedValueOnce(new Error('offline'))
  await expect(usePrintJob().start(1, 10, 2, printer)).rejects.toThrow('offline')
  await usePrintJob().restore(2)
  expect(confirmPrint).toHaveBeenCalledTimes(1)
  const job = usePrintJob()
  await job.restore(1)
  expect(vi.mocked(confirmPrint).mock.calls[1]).toEqual(vi.mocked(confirmPrint).mock.calls[0])
  expect(print).toHaveBeenCalledTimes(2)
  expect(job.hasPending.value).toBe(false)
  await usePrintJob().restore(1)
  expect(confirmPrint).toHaveBeenCalledTimes(2)
})

it('驱动超时重启后保留人工核对，禁止再次送印', async () => {
  vi.mocked(print).mockRejectedValueOnce(new Error('timeout'))
  await usePrintJob().start(1, 10, 1, printer)
  const job = usePrintJob()
  expect(await job.restore(1)).toContain('核对')
  await job.start(1, 10, 1, printer)
  expect(print).toHaveBeenCalledTimes(1)
  expect(confirmPrint).not.toHaveBeenCalled()
  await job.retry(true)
  expect(vi.mocked(confirmPrint).mock.calls[0][1][0].outcome).toBe('succeeded')
})

it('一次请求 3000 张跨过第 100 张，逐码授权、送印、确认且不重复', async () => {
  const job = usePrintJob()
  const sent: string[] = []
  const confirmed: string[] = []
  let authorized = ''
  vi.mocked(dispatchPrint).mockImplementation(async (_, __, code) => {
    authorized = code
    return { authorized: true }
  })
  vi.mocked(print).mockImplementation(async () => {
    sent.push(authorized)
    authorized = ''
    return { ok: true }
  })
  vi.mocked(confirmPrint).mockImplementation(async (_, items) => {
    const values = items.filter(r => r.outcome === 'succeeded').map(r => r.code_value)
    confirmed.push(...values)
    return { confirmed: values, rejected: [] }
  })
  expect(await job.start(1, 10, 3000, printer)).toBeUndefined()
  const expected = Array.from({ length: 3000 }, (_, i) => String(i + 1))
  expect(sent).toEqual(expected)
  expect(confirmed).toEqual(expected)
  expect(job.progress.value).toEqual({ done: 3000, total: 3000 })
  expect(job.hasPending.value).toBe(false)
}, 20000)
