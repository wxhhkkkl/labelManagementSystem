/**
 * 时间显示与筛选参数口径。
 *
 * 后端按契约返回 UTC（带 Z）；数据库里是 naive UTC，历史上有些接口没有带 Z。
 * 两种情况都必须按 UTC 解析，再统一按北京时间展示——否则 UTC 05:16 会被当成
 * 本地 05:16 显示，比真实时间（13:16）慢 8 小时。
 */

const BEIJING = 'Asia/Shanghai'
const HAS_ZONE = /([zZ]|[+-]\d{2}:?\d{2})$/

/** 后端 UTC 时间 -> 北京时间字符串。 */
export function formatBeijingTime(value: string): string {
  if (!value) return value
  const date = new Date(HAS_ZONE.test(value) ? value : `${value}Z`)
  if (Number.isNaN(date.getTime())) return value
  return date.toLocaleString('zh-CN', { timeZone: BEIJING, hour12: false })
}

/** 日期选择器给的是北京时间墙上时间，接口参数按 UTC 发送。 */
export function beijingWallTimeToUtc(value: string): string {
  return new Date(HAS_ZONE.test(value) ? value : `${value}+08:00`).toISOString()
}

/** 看板后端用 <= 比较截止时间，保留数据库的微秒精度。 */
export function beijingDateRange(range: [string, string] | null) {
  if (!range) return {}
  return {
    created_from: beijingWallTimeToUtc(range[0] + 'T00:00:00'),
    created_to: beijingWallTimeToUtc(range[1] + 'T23:59:59').replace('.000Z', '.999999Z'),
  }
}
