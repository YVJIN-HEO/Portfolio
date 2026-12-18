function normalizePhoneNumber(value) {
  return value.replace(/\D/g, "").slice(0, 11);
}
export function getReservationIdentityKey(reservation) {
  const phone = normalizePhoneNumber(reservation.applicantPhone);
  return [
    reservation.facilityId,
    reservation.reservationDate,
    phone || reservation.applicantMemberNumber || reservation.applicantName
  ].join(":");
}
export function getReservationGroupStatus(reservations) {
  if (reservations.every((reservation) => reservation.status === "cancelled")) {
    return "cancelled";
  }
  if (reservations.some((reservation) => reservation.status === "in_use")) {
    return "in_use";
  }
  if (reservations.some((reservation) => reservation.status === "confirmed")) {
    return "confirmed";
  }
  if (reservations.some((reservation) => reservation.status === "pending")) {
    return "pending";
  }
  if (reservations.some((reservation) => reservation.status === "completed")) {
    return "completed";
  }
  return reservations[0]?.status ?? "confirmed";
}
export function groupContiguousReservations(reservations) {
  const rowsByIdentity = /* @__PURE__ */ new Map();
  for (const reservation of reservations) {
    const key = getReservationIdentityKey(reservation);
    const rows = rowsByIdentity.get(key) ?? [];
    rows.push(reservation);
    rowsByIdentity.set(key, rows);
  }
  return [...rowsByIdentity.values()].flatMap((rows) => {
    const sortedRows = [...rows].sort((left, right) => {
      if (left.startHour !== right.startHour) {
        return left.startHour - right.startHour;
      }
      return left.id.localeCompare(right.id);
    });
    const groups = [];
    for (const row of sortedRows) {
      const lastGroup = groups.at(-1);
      const lastRow = lastGroup?.at(-1);
      if (lastGroup && lastRow && row.startHour <= lastRow.endHour) {
        lastGroup.push(row);
        continue;
      }
      groups.push([row]);
    }
    return groups.map((group) => {
      const representative = group.find((reservation) => reservation.status !== "cancelled") ?? group[0];
      const startHour = Math.min(
        ...group.map((reservation) => reservation.startHour)
      );
      const endHour = Math.max(
        ...group.map((reservation) => reservation.endHour)
      );
      const cancelledCount = group.filter(
        (reservation) => reservation.status === "cancelled"
      ).length;
      return {
        id: group.map((reservation) => reservation.id).join("__"),
        reservations: group,
        representative,
        startHour,
        endHour,
        status: getReservationGroupStatus(group),
        isPartiallyCancelled: cancelledCount > 0 && cancelledCount < group.length,
        cancelledCount
      };
    });
  });
}
export function toGroupedReservation(group) {
  return {
    ...group.representative,
    startHour: group.startHour,
    endHour: group.endHour,
    status: group.status
  };
}
export function getGroupForReservation(reservations, reservation) {
  return groupContiguousReservations(
    reservations.filter(
      (item) => getReservationIdentityKey(item) === getReservationIdentityKey(reservation)
    )
  ).find(
    (group) => group.reservations.some((item) => item.id === reservation.id)
  );
}
