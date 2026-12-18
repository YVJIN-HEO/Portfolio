import test from 'node:test'
import assert from 'node:assert/strict'
import data from './bookings.json' with { type: 'json' }
import { checkBookingConflict, importBookings } from './reservations.ts'
import { facilityStatus } from './facility-status.ts'

const { rooms, bookings } = data
const [first] = bookings
const query = { view: 'day', startDate: first.rental_date, endDate: first.rental_date }
const now = time => new Date(first.rental_date + 'T' + time + ':00+09:00')

test('수정 중인 예약, 취소된 예약, 다른 날짜는 충돌에서 제외한다', () => {
  assert.equal(checkBookingConflict(bookings, first), true)
  assert.equal(checkBookingConflict(bookings, first, first.id), false)
  assert.equal(checkBookingConflict(bookings, { ...first, studio_id: 2 }), false)
  assert.equal(checkBookingConflict(bookings, { ...first, rental_date: '2030-04-02' }), false)
})

test('일괄 등록에서 기존 예약과 일괄 입력 내 중복을 모두 거른다', () => {
  const batch = [[10, 11], [11], [11, 12], [12]].map((time_slots, n) => ({ ...first, time_slots, id: 'new-' + n }))
  const result = importBookings(bookings, batch)
  assert.deepEqual(result.skipped, ['new-0', 'new-2'])
  assert.equal(result.bookings.length, bookings.length + 2)
})

test('한 예약의 오전·오후 구간 사이에는 이용 중으로 표시하지 않는다', () => {
  const { days: [day], events } = facilityStatus(rooms, bookings, query, now('11:00'))
  assert.equal(day.bookingCount, 2)
  assert.equal(day.currentCount, 0)
  assert.equal(day.nextStartAt, now('14:00').toISOString())
  assert.deepEqual(events.map(event => event.status), ['completed', 'pending', 'confirmed'])
  assert.equal(facilityStatus(rooms, bookings, query, now('14:00')).days[0].currentCount, 1)
})

test('누락된 공간과 유효하지 않은 날짜, 중복된 예약 번호를 거부한다', () => {
  assert.throws(() => facilityStatus([], bookings, query, now('10:00')))
  assert.throws(() => facilityStatus(rooms, bookings, { ...query, startDate: '2030-02-30' }, now('10:00')))
  assert.throws(() => facilityStatus(rooms, [...bookings, first], query, now('10:00')))
})
