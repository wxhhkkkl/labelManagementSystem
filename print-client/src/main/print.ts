/**
 * T095：静默打印通道。
 *
 * 走 Windows 打印驱动路径（research.md R5）：把已渲染的 HTML 交给一个隐藏窗口，
 * 用 `webContents.print({ silent: true, deviceName, pageSize })` 出纸。
 *
 * 为什么不生成 ZPL/EPL 原生指令：FR-073 要求"新型号接入以安装驱动为基础，
 * 原则上无需修改系统代码"。原生指令与具体型号强绑定，每接一个型号都要改代码；
 * 驱动路径则只要装了驱动就能用，甲方尚未提供型号清单（OI-01）时也能先推进。
 */

import { BrowserWindow } from 'electron'

export interface PageSizeMm {
  width: number
  height: number
}

export interface ElectronPrintJob {
  html: string
  deviceName: string
  pageSize: PageSizeMm
}

export async function listSystemPrinters(): Promise<string[]> {
  // 需要一个窗口实例才能查询系统打印机列表
  const probe = new BrowserWindow({ show: false, webPreferences: { sandbox: true } })
  try {
    const printers = await probe.webContents.getPrintersAsync()
    return printers.map((p) => p.name)
  } finally {
    probe.destroy()
  }
}

export async function getDefaultSystemPrinter(): Promise<string | null> {
  const probe = new BrowserWindow({ show: false, webPreferences: { sandbox: true } })
  try {
    const printers = await probe.webContents.getPrintersAsync()
    return printers.find(printer => printer.isDefault)?.name ?? null
  } finally { probe.destroy() }
}

/** 复用同一个隐藏窗口：每张标签新建/销毁 BrowserWindow 会反复创建渲染进程，大批量打印时资源会堆积。 */
let printWindow: BrowserWindow | null = null
let printQueue: Promise<unknown> = Promise.resolve()

export function closePrintWindow(): void {
  if (printWindow && !printWindow.isDestroyed()) printWindow.destroy()
}

function sharedPrintWindow(): BrowserWindow {
  if (printWindow && !printWindow.isDestroyed()) return printWindow
  printWindow = new BrowserWindow({
    show: false,
    webPreferences: { sandbox: true, offscreen: true },
  })
  printWindow.on('closed', () => {
    printWindow = null
  })
  return printWindow
}

function runPrintJob(
  job: ElectronPrintJob,
  win: BrowserWindow,
): Promise<{ ok: boolean; error?: string; uncertain?: boolean }> {
  return new Promise((resolve) => {
    const contents = win.webContents
    let settled = false
    const onClosed = () => finish({ ok: false, uncertain: true, error: '打印窗口已关闭' })
    const onCrash = () => {
      onClosed()
      if (!win.isDestroyed()) win.destroy()
    }
    const timer = setTimeout(() => {
      finish({ ok: false, uncertain: true, error: '打印驱动超时，请核对出纸情况' })
      if (!win.isDestroyed()) win.destroy()
    }, 30000)
    const cleanup = () => {
      clearTimeout(timer)
      contents.removeListener('render-process-gone', onCrash)
      win.removeListener('closed', onClosed)
      contents.removeListener('did-finish-load', onLoaded)
      contents.removeListener('did-fail-load', onFailed)
    }
    const finish = (result: { ok: boolean; error?: string; uncertain?: boolean }) => {
      if (settled) return
      settled = true
      cleanup()
      resolve(result)
    }

    const onLoaded = () => {
      try {
        sendToDriver()
      } catch {
        onClosed()
      }
    }
    const sendToDriver = () => {
      win.webContents.print(
        {
          silent: true,
          deviceName: job.deviceName,
          // 契约要求打印侧缩放恒为 100%，不跟随系统 DPI
          scaleFactor: 100,
          // 纸张按模板定义的毫米尺寸，微米为单位
          pageSize: {
            width: Math.round(job.pageSize.width * 1000),
            height: Math.round(job.pageSize.height * 1000),
          },
          margins: { marginType: 'none' },
        },
        (success, failureReason) => {
          finish(success ? { ok: true } : { ok: false, error: failureReason })
        },
      )
    }

    const onFailed = (_e: unknown, code: number, description: string) => {
      finish({ ok: false, error: `页面加载失败（${code}）：${description}` })
    }

    win.once('closed', onClosed)
    contents.once('render-process-gone', onCrash)
    win.webContents.once('did-finish-load', onLoaded)
    win.webContents.on('did-fail-load', onFailed)

    void win
      .loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(job.html)}`)
      .catch((error: unknown) => {
        finish({ ok: false, error: error instanceof Error ? error.message : String(error) })
      })
  })
}

export function printHtml(job: ElectronPrintJob): Promise<{ ok: boolean; error?: string }> {
  // 串行化：共用一个窗口，上一张出纸完成后再加载下一张
  const deadline = Date.now() + 10000
  const run = async () => {
    if (Date.now() > deadline) return { ok: false, error: '打印排队超时，未发送至打印机' }
    return runPrintJob(job, sharedPrintWindow())
  }
  const next = printQueue.then(run, run)
  printQueue = next.then(
    () => undefined,
    () => undefined,
  )
  return next
}
