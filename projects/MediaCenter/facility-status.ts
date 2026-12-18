const DAY_MS = 86_400_000
const KST_OFFSET = 9 * 60 * 60 * 1000
export type FacilityQuery = { view: 'summary' | 'day'; startDate: string; endDate: string }
type Status = 'pending' | 'confirmed' | 'in_use' | 'completed'
type Resource = { id: string; name: string; shortName: string }
type Event = { id: string; resourceIds: string[]; startAt: string; endAt: string; status: Status }
type Interval = { bookingId: string; event: Event; start: number; end: number }

const invalid = () => new RangeError('날짜를 확인하세요.')
const unavailable = () => new Error('예약 데이터가 올바르지 않습니다.')

export function dateEpoch(value: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value < '0001-01-01') throw invalid()
  const parsed = Date.parse(`${value}T00:00:00.000Z`)
  if (!Number.isFinite(parsed) || new Date(parsed).toISOString().slice(0, 10) !== value) throw invalid()
  return parsed
}
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw unavailable()
  return value as Record<string, unknown>
}
function text(value: unknown, maximum: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > maximum) throw unavailable()
  return value
}
function numericId(value: unknown): string {
  if (!Number.isSafeInteger(value) || (value as number) < 1) throw unavailable()
  return String(value)
}
function resourcesFrom(rows: unknown[]): Resource[] {
  const seen = new Set<string>()
  return rows.flatMap(value => {
    const row = record(value)
    const id = numericId(row.id)
    if (seen.has(id) || typeof row.is_category !== 'boolean') throw unavailable()
    seen.add(id)
    if (row.is_category) return []
    const name = text(row.name, 200)
    return [{ id, name, shortName: row.alias === null ? name : text(row.alias, 200) }]
  })
}
function intervalsFrom(rows: unknown[], resources: Resource[], query: FacilityQuery, now: number): Interval[] {
  const resourceIds = new Set(resources.map(resource => resource.id))
  const seen = new Set<string>()
  const intervals: Interval[] = []
  for (const value of rows) {
    const row = record(value)
    const bookingId = text(row.id, 200)
    if (seen.has(bookingId)) throw unavailable()
    seen.add(bookingId)
    if (row.status === 'CANCELLED' || row.status === 'NO_SHOW' || row.has_no_show === true) continue
    if (row.has_no_show !== null && typeof row.has_no_show !== 'boolean') throw unavailable()
    const statusMap: Record<string, Status> = { APPLIED: 'pending', PENDING: 'pending', CONFIRMED: 'confirmed', IN_USE: 'in_use', DONE: 'completed' }
    const status = typeof row.status === 'string' && Object.prototype.hasOwnProperty.call(statusMap, row.status) ? statusMap[row.status] : undefined
    if (!status) throw unavailable()
    const resourceId = numericId(row.studio_id)
    if (!resourceIds.has(resourceId)) throw unavailable()
    if (typeof row.rental_date !== 'string') throw unavailable()
    let day: number
    try { day = dateEpoch(row.rental_date) - KST_OFFSET } catch { throw unavailable() }
    if (row.rental_date < query.startDate || row.rental_date > query.endDate) throw unavailable()
    if (!Array.isArray(row.time_slots) || row.time_slots.length < 1 || row.time_slots.length > 9 || row.time_slots.some(slot => !Number.isInteger(slot) || slot < 9 || slot > 17)) throw unavailable()
    const slots = [...new Set(row.time_slots as number[])].sort((a, b) => a - b)
    // 한 예약에서 떨어진 시간대는 별개로 표시하되 일별 건수는 한 번만 센다.
    let first = slots[0]
    for (let index = 1; index <= slots.length; index++) {
      if (index < slots.length && slots[index] === slots[index - 1] + 1) continue
      const start = day + first * 3_600_000
      const end = day + (slots[index - 1] + 1) * 3_600_000
      const computed = status === 'confirmed' ? (now >= end ? 'completed' : now >= start ? 'in_use' : 'confirmed') : status
      intervals.push({ bookingId, start, end, event: {
        id: `${bookingId}:${first}`, resourceIds: [resourceId],
        startAt: new Date(start).toISOString(), endAt: new Date(end).toISOString(), status: computed,
      } })
      first = slots[index]
    }
  }
  return intervals.sort((a, b) => a.start - b.start || a.event.id.localeCompare(b.event.id))
}

export function facilityStatus(studioRows: unknown[], bookingRows: unknown[], query: FacilityQuery, now: Date) {
  const count = (dateEpoch(query.endDate) - dateEpoch(query.startDate)) / DAY_MS + 1
  if (!Number.isFinite(now.getTime()) || count < 1 || count > 31 || (query.view === 'day' && count !== 1)) throw invalid()
  const resources = resourcesFrom(studioRows)
  const intervals = intervalsFrom(bookingRows, resources, query, now.getTime())
  const days = []
  for (let epoch = dateEpoch(query.startDate); epoch <= dateEpoch(query.endDate); epoch += DAY_MS) {
    const start = epoch - KST_OFFSET
    const end = start + DAY_MS
    const onDay = intervals.filter(item => item.start < end && item.end > start)
    const accepted = onDay.filter(item => item.event.status === 'confirmed' || item.event.status === 'in_use')
    const current = accepted.filter(item => item.start <= now.getTime() && now.getTime() < item.end)
    const next = accepted.find(item => item.start > now.getTime())
    const weekday = new Date(epoch).getUTCDay()
    const closed = weekday === 0 || weekday === 6
    days.push({
      date: new Date(epoch).toISOString().slice(0, 10), closed, closureReason: closed ? '정기 휴무' : null,
      bookingCount: new Set(onDay.map(item => item.bookingId)).size,
      currentCount: new Set(current.flatMap(item => item.event.resourceIds)).size,
      nextStartAt: next ? next.event.startAt : null,
      resourceCounts: resources.map(resource => ({ resourceId: resource.id, count: new Set(onDay.filter(item => item.event.resourceIds.includes(resource.id)).map(item => item.bookingId)).size })),
    })
  }
  return {
    timezone: 'UTC+09:00' as const, generatedAt: now.toISOString(),
    range: { startDate: query.startDate, endDate: query.endDate }, resources, days,
    ...(query.view === 'day' ? { events: intervals.map(item => item.event) } : {}),
  }
}
