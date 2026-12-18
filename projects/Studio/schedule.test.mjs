import assert from "node:assert/strict";
import test from "node:test";
import bookings from "./reservations.json" with { type: "json" };
import { groupContiguousReservations } from "./reservation-groups.js";
import { FACILITIES, getReservationSegmentsForDate } from "./schedule.js";
import { getUserAnalyticsRows } from "./usage-analytics.js";

function timeline(rows) {
  return getReservationSegmentsForDate(rows, "2026-12-18")
    .find(row => row.facility.id === "facility-b").items;
}

test("같은 이용자의 연속 예약은 시간표에서 한 칸으로 이어진다", () => {
  const slots = timeline(bookings.toReversed());
  assert.equal(slots.length, 1);
  assert.equal(slots[0].startSlotIndex, 0);
  assert.equal(slots[0].spanSlots, 2);
  assert.equal(groupContiguousReservations(bookings).length, 4);
});

test("두 번째 예약을 취소하면 첫 시간만 남고 통계에도 한 시간만 반영된다", () => {
  const rows = bookings.map(row => row.id === "rsv-001b"
    ? { ...row, status: "cancelled" }
    : row);
  const group = groupContiguousReservations(rows).find(g => g.isPartiallyCancelled);
  assert.equal(group.cancelledCount, 1);
  assert.equal(timeline(rows)[0].spanSlots, 1);

  const user = getUserAnalyticsRows(rows, FACILITIES).find(row => row.key === "member-1");
  assert.equal(user.reservationCount, 1);
  assert.equal(user.cancelledCount, 1);
  assert.equal(user.reservedHours, 1);
});

test("같은 시설이라도 예약 사이에 공백이 생기면 각각 표시한다", () => {
  const [first, second] = bookings;
  const later = { ...second, startHour: 12, endHour: 13 };
  assert.deepEqual(timeline([later, first]).map(slot => slot.startSlotIndex), [0, 2]);
});
