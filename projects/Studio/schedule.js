import {
  groupContiguousReservations,
  toGroupedReservation
} from "./reservation-groups.js";

export const OPERATION_HOURS = {
  start: 10,
  end: 18
};
export const TOTAL_OPERATION_HOURS = OPERATION_HOURS.end - OPERATION_HOURS.start;
const rooms = [
  ["A", "text-primary", "videocam"],
  ["B", "text-sky-300", "mic"],
  ["C", "text-cyan-300", "movie"],
  ["D", "text-fuchsia-300", "person"],
  ["E", "text-rose-300", "person_play"]
];
export const FACILITIES = rooms.map(([code, colorClass, icon]) => {
  const name = `시설 ${code}`;
  return {
    id: `facility-${code.toLowerCase()}`,
    category: "시설",
    name,
    shortName: name,
    subtitle: "",
    documentLabel: name,
    unitHours: 1,
    totalHours: 8,
    totalSlots: TOTAL_OPERATION_HOURS,
    colorClass,
    icon
  };
});


export function getFacilityById(facilityId) {
  return FACILITIES.find((facility) => facility.id === facilityId);
}

export function getFacilityBlocks(facility) {
  return Array.from({ length: facility.totalSlots }, (_, index) => {
    const startHour = OPERATION_HOURS.start + index * facility.unitHours;
    const endHour = startHour + facility.unitHours;
    return {
      index,
      startHour,
      endHour,
      label: `${String(startHour).padStart(2, "0")}:00`,
      spanHours: facility.unitHours,
      flex: facility.unitHours / TOTAL_OPERATION_HOURS
    };
  });
}

export function getGridColumns(facility) {
  return `repeat(${facility.totalSlots}, minmax(0, 1fr))`;
}

export function getReservationSpanForFacility(facility, reservation) {
  const startSlotIndex = Math.max(
    0,
    Math.floor((reservation.startHour - OPERATION_HOURS.start) / facility.unitHours)
  );
  const durationHours = reservation.endHour - reservation.startHour;
  const spanSlots = Math.max(1, Math.ceil(durationHours / facility.unitHours));
  return {
    reservation,
    startSlotIndex,
    spanSlots
  };
}

export function getReservationSegmentsForDate(reservations, reservationDate) {
  return FACILITIES.map((facility) => {
    const items = mergeConsecutiveReservations(
      reservations.filter(
        (reservation) => reservation.facilityId === facility.id && reservation.reservationDate === reservationDate && reservation.status !== "cancelled"
      )
    ).map((reservation) => getReservationSpanForFacility(facility, reservation));
    return {
      facility,
      items
    };
  });
}

export function mergeConsecutiveReservations(reservations) {
  return groupContiguousReservations(reservations).map(toGroupedReservation).sort((left, right) => left.startHour - right.startHour);
}

export function getActiveReservation(reservations, facilityId, currentHour, date) {
  return reservations.find(
    (reservation) => reservation.facilityId === facilityId && reservation.reservationDate === date && reservation.status !== "cancelled" && reservation.startHour <= currentHour && reservation.endHour > currentHour
  );
}

export function getNextReservation(reservations, facilityId, currentHour, date) {
  return reservations.filter(
    (reservation) => reservation.facilityId === facilityId && reservation.reservationDate === date && reservation.status !== "cancelled" && reservation.startHour > currentHour
  ).sort((left, right) => left.startHour - right.startHour)[0];
}

export function formatReportDate(date) {
  return date.replaceAll("-", ".");
}
