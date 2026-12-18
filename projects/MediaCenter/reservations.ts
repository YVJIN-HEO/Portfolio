export type Booking = {
  id: string
  studio_id: number
  rental_date: string
  time_slots: number[]
  status: string
}

// 수정 중인 예약은 비교 대상에서 제외한다.
export function checkBookingConflict(
  bookings: Booking[],
  candidate: Booking,
  excludeBookingId?: string,
): boolean {
  const data = bookings.filter(row =>
    row.studio_id === candidate.studio_id &&
    row.rental_date === candidate.rental_date &&
    row.status !== 'CANCELLED' &&
    row.id !== excludeBookingId
  )
  const timeSlots = candidate.time_slots
  return data.some(booking => {
    const existingSlots = booking.time_slots || []
    return timeSlots.some(slot => existingSlots.includes(slot))
  })
}

// 같은 파일에서 앞서 반영한 행과도 충돌을 검사한다.
export function importBookings(current: Booking[], incoming: Booking[]) {
  const bookings = [...current]
  const skipped: string[] = []
  for (const booking of incoming) {
    if (checkBookingConflict(bookings, booking)) skipped.push(booking.id)
    else bookings.push(booking)
  }
  return { bookings, skipped }
}
