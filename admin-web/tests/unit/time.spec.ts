import { describe, expect, it } from 'vitest'

import { beijingDateRange, beijingWallTimeToUtc, formatBeijingTime } from '../../src/utils/time'

describe('时间显示与筛选参数', () => {
  it('看板同日筛选包含北京时间全天，清空后不限制日期', () => {
    expect(beijingDateRange(['2026-01-01', '2026-01-01'])).toEqual({
      created_from: '2025-12-31T16:00:00.000Z',
      created_to: '2026-01-01T15:59:59.999999Z',
    })
    expect(beijingDateRange(null)).toEqual({})
  })
  it('后端 UTC 时间显示为北京时间', () => {
    // 接口带 Z 时直接按 UTC 解析
    expect(formatBeijingTime('2026-10-26T05:16:09Z')).toContain('13:16:09')
    // 老接口没带时区标记时也按 UTC 解析，不能当成本地时间
    expect(formatBeijingTime('2026-10-26T05:16:09')).toContain('13:16:09')
    // 带偏移量的时间按偏移量换算
    expect(formatBeijingTime('2026-10-26T13:16:09+08:00')).toContain('13:16:09')
  })

  it('无法解析时原样返回', () => {
    expect(formatBeijingTime('not-a-time')).toBe('not-a-time')
  })

  it('筛选条件按北京时间输入、UTC 发出', () => {
    expect(beijingWallTimeToUtc('2026-10-26T00:00:00')).toBe('2026-10-25T16:00:00.000Z')
    expect(beijingWallTimeToUtc('2026-10-26T23:59:59')).toBe('2026-10-26T15:59:59.000Z')
  })
})
