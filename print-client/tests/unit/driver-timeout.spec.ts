import { EventEmitter } from 'node:events'
import { expect, it, vi } from 'vitest'
import { printHtml, closePrintWindow } from '../../src/main/print'

const mock = vi.hoisted(() => ({ created: 0 }))
vi.mock('electron', () => ({
  BrowserWindow: class extends EventEmitter {
    id = ++mock.created
    webContents = Object.assign(new EventEmitter(), {
      print: (_: unknown, cb: (ok: boolean) => void) => { if (this.id > 1) cb(true) },
    })
    async loadURL() { this.webContents.emit('did-finish-load') }
    isDestroyed() { return false }
    destroy() { this.emit('closed') }
  },
}))

it('驱动无回调时销毁超时窗口，下一次任务可继续', async () => {
  vi.useFakeTimers()
  try {
    const label = { html: '<p>test</p>', deviceName: 'demo', pageSize: { width: 40, height: 55 } }
    const blocked = printHtml(label)
    const queued = printHtml(label)
    await vi.advanceTimersByTimeAsync(31000)
    expect(await blocked).toMatchObject({ ok: false, uncertain: true })
    expect(await queued).toMatchObject({ ok: false })
    expect(await printHtml(label)).toEqual({ ok: true })
    expect(mock.created).toBe(2)
  } finally {
    closePrintWindow()
    vi.useRealTimers()
  }
})
