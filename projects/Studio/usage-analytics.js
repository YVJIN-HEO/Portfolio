function isActiveReservationStatus(status) {
  return status !== "cancelled";
}
function getUserGroupKey(reservation) {
  return reservation.applicantMemberNumber || reservation.applicantPhone || `${reservation.applicantName}:${reservation.organization ?? ""}`;
}
function getUserLabelReservation(rows) {
  return [...rows].sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))[0] ?? rows[0];
}
export function getReservationDurationHours(reservation) {
  return Math.max(0, reservation.endHour - reservation.startHour);
}
export function getUserAnalyticsRows(reservations, facilities) {
  const grouped = /* @__PURE__ */ new Map();
  reservations.forEach((reservation) => {
    const key = getUserGroupKey(reservation);
    const current = grouped.get(key) ?? [];
    current.push(reservation);
    grouped.set(key, current);
  });
  return [...grouped.entries()].map(([key, rows]) => {
    const latest = getUserLabelReservation(rows);
    const activeRows = rows.filter((reservation) => isActiveReservationStatus(reservation.status));
    const cancelledCount = rows.length - activeRows.length;
    const favoriteFacility = facilities.map((facility) => ({
      facility,
      count: activeRows.filter((reservation) => reservation.facilityId === facility.id).length
    })).sort((left, right) => right.count - left.count)[0];
    return {
      key,
      applicantMemberNumber: latest.applicantMemberNumber,
      applicantName: latest.applicantName,
      applicantPhone: latest.applicantPhone,
      organization: latest.organization,
      reservationCount: activeRows.length,
      cancelledCount,
      reservedHours: activeRows.reduce(
        (total, reservation) => total + getReservationDurationHours(reservation),
        0
      ),
      favoriteFacilityId: favoriteFacility?.count ? favoriteFacility.facility.id : null,
      favoriteFacilityName: favoriteFacility?.count ? favoriteFacility.facility.name : null,
      lastReservationDate: [...rows].sort((left, right) => right.reservationDate.localeCompare(left.reservationDate))[0]?.reservationDate ?? latest.reservationDate
    };
  }).sort((left, right) => {
    if (left.reservationCount !== right.reservationCount) {
      return right.reservationCount - left.reservationCount;
    }
    if (left.reservedHours !== right.reservedHours) {
      return right.reservedHours - left.reservedHours;
    }
    return left.applicantName.localeCompare(right.applicantName, "ko");
  });
}
export function getOrganizationAnalyticsRows(reservations, facilities) {
  const grouped = /* @__PURE__ */ new Map();
  reservations.filter((reservation) => Boolean(reservation.organization?.trim())).forEach((reservation) => {
    const key = reservation.organization?.trim() ?? "미기재";
    const current = grouped.get(key) ?? [];
    current.push(reservation);
    grouped.set(key, current);
  });
  return [...grouped.entries()].map(([name, rows]) => {
    const activeRows = rows.filter((reservation) => isActiveReservationStatus(reservation.status));
    const uniqueUsers = new Set(activeRows.map((reservation) => getUserGroupKey(reservation))).size;
    const favoriteFacility = facilities.map((facility) => ({
      facility,
      count: activeRows.filter((reservation) => reservation.facilityId === facility.id).length
    })).sort((left, right) => right.count - left.count)[0];
    return {
      name,
      reservationCount: activeRows.length,
      reservedHours: activeRows.reduce(
        (total, reservation) => total + getReservationDurationHours(reservation),
        0
      ),
      uniqueUsers,
      favoriteFacilityId: favoriteFacility?.count ? favoriteFacility.facility.id : null,
      favoriteFacilityName: favoriteFacility?.count ? favoriteFacility.facility.name : null
    };
  }).sort((left, right) => {
    if (left.reservationCount !== right.reservationCount) {
      return right.reservationCount - left.reservationCount;
    }
    return right.reservedHours - left.reservedHours;
  });
}
export function getUserAnalyticsSnapshot(reservations, facilities) {
  const userRows = getUserAnalyticsRows(reservations, facilities);
  const activeReservations = reservations.filter(
    (reservation) => isActiveReservationStatus(reservation.status)
  );
  const totalReservedHours = activeReservations.reduce(
    (total, reservation) => total + getReservationDurationHours(reservation),
    0
  );
  return {
    uniqueUsers: userRows.filter((row) => row.reservationCount > 0).length,
    repeatUsers: userRows.filter((row) => row.reservationCount >= 2).length,
    topUser: userRows[0] ?? null,
    averageReservationHours: activeReservations.length > 0 ? totalReservedHours / activeReservations.length : 0
  };
}
