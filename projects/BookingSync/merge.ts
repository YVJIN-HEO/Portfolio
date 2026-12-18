// start, end, now는 같은 기준 시각부터 경과한 분 단위의 값이다.
type Booking = {
  id: string
  start: number
  end: number
  status: 'confirmed' | 'completed' | 'cancelled' | 'no_show'
  note: string
  equipment: string[]
}
type Field = Exclude<keyof Booking, 'id'>
type State = { current: Booking; snapshot: Partial<Booking>; overrides: Field[] }

const active = (row: Booking) => !['cancelled', 'no_show'].includes(row.status)
const normalize = (row: Booking) => ({ ...row, equipment: [...new Set(row.equipment)].sort() })
const changed = (a: Booking, b: Booking, field: Field) => field === 'equipment'
  ? a.equipment.length !== b.equipment.length || a.equipment.some((id, i) => id !== b.equipment[i])
  : a[field] !== b[field]

export function merge(previous: State | null, incoming: Booking, others: Booking[], now: number): State {
  const snapshot = normalize(incoming)
  const current = normalize(snapshot)
  const old = previous && normalize(previous.current)
  const overrides = new Set(previous?.overrides)
  if (previous && old) {
    if (old.id !== incoming.id) throw new Error('서로 다른 예약입니다.')
    const fields: Field[] = ['start', 'end', 'status', 'note', 'equipment']
    for (const field of fields) {
      // 최초 수집 시 변경 이력이 없는 값은 덮어쓰지 않는다.
      if (!(field in previous.snapshot) && changed(old, snapshot, field)) overrides.add(field)
      if (overrides.has(field)) Object.assign(current, { [field]: old[field] })
    }
    if (old.status === 'completed' && current.status === 'confirmed' && current.end < now) {
      current.status = 'completed'
    }
  }

  // 기존 중복은 메모만 고치는 작업을 막지 않는다.
  if (active(current) && (!old || !active(old) || old.start !== current.start
      || old.end !== current.end || changed(old, current, 'equipment'))) {
    if (!Number.isFinite(current.start) || !Number.isFinite(current.end) || current.end <= current.start) {
      throw new Error('예약 시작·종료 시간을 확인해주세요.')
    }
    if (others.some(row => row.id !== current.id && active(row)
        && row.start < current.end && row.end > current.start
        && row.equipment.some(id => current.equipment.includes(id)))) {
      throw new Error('해당 시간에 이미 예약된 장비가 있습니다.')
    }
  }
  return { current, snapshot, overrides: [...overrides] }
}
