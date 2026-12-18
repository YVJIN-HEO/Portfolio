export type ScheduleSegment = "full" | "am" | "pm"
export type EditableScheduleSegment = Exclude<ScheduleSegment, "full">
export type ScheduleAssignmentType = "regular" | "dispatch" | "substitute" | "event" | "business_trip" | "holiday_work" | "leave" | "off"

export type ScheduleEmployee = {
  employeeId: string
  id: string
  name: string
  title: string
  position: string
  primaryLocationId: string | null
}

export type SchedulePrimaryLocationPeriod = {
  archivedAt?: string | null
  effectiveTo?: string | null
  id: string
  employeeId: string
  locationId: string
  effectiveFrom: string
  revision: number
}

export type ScheduleAssignment = {
  id: string
  employeeId: string
  locationId: string
  date: string
  segment: ScheduleSegment
  type: ScheduleAssignmentType
  note: string
  updatedAt: string
  specialScheduleId?: string | null
  status?: string
}

export type ScheduleChange = {
  specialScheduleId?: string | null
  key: string
  operation: "upsert" | "reset"
  employeeId: string
  date: string
  segment: EditableScheduleSegment
  locationId: string
  type: ScheduleAssignmentType
  note: string
}

export type ScheduleSaveInput = {
  expectedRevision: number
  force: boolean
  reason: string
  changes: ScheduleChange[]
}

const datePattern = /^\d{4}-\d{2}-\d{2}$/

export function isDateKey(value: string) {
  if (!datePattern.test(value)) return false
  const [year, month, day] = value.split("-").map(Number)
  const date = new Date(Date.UTC(year!, month! - 1, day))
  return date.getUTCFullYear() === year && date.getUTCMonth() === month! - 1 && date.getUTCDate() === day
}

export function explicitAssignment(assignments: readonly ScheduleAssignment[], employeeId: string, date: string, segment: EditableScheduleSegment) {
  return assignments.find((item) => item.employeeId === employeeId && item.date === date && item.segment === segment)
    ?? assignments.find((item) => item.employeeId === employeeId && item.date === date && item.segment === "full")
    ?? null
}

export type EffectiveScheduleAssignment = ScheduleAssignment & { automatic: boolean }

export function effectiveAssignment(
  assignments: readonly ScheduleAssignment[],
  employee: ScheduleEmployee,
  date: string,
  segment: EditableScheduleSegment,
  primaryLocationPeriods: readonly SchedulePrimaryLocationPeriod[] = [],
): EffectiveScheduleAssignment | null {
  const explicit = explicitAssignment(assignments, employee.employeeId, date, segment)
  if (explicit) return { ...explicit, segment, automatic: false }
  const primaryLocationId = effectivePrimaryLocationId(employee, date, primaryLocationPeriods)
  if (!primaryLocationId) return null
  return {
    id: `automatic:${employee.employeeId}:${date}:${segment}`,
    employeeId: employee.employeeId,
    locationId: primaryLocationId,
    date,
    segment,
    type: "regular",
    note: "",
    updatedAt: "",
    automatic: true,
  }
}

export function effectivePrimaryLocationId(
  employee: ScheduleEmployee,
  date: string,
  periods: readonly SchedulePrimaryLocationPeriod[],
) {
  const effective = periods
    .filter((item) => item.employeeId === employee.employeeId && !item.archivedAt && item.effectiveFrom <= date && (!item.effectiveTo || item.effectiveTo >= date))
    .sort((left, right) => right.effectiveFrom.localeCompare(left.effectiveFrom) || right.id.localeCompare(left.id))[0]
  return effective?.locationId ?? employee.primaryLocationId
}

export function isUnavailableAssignment(type: ScheduleAssignmentType) {
  return type === "leave" || type === "off"
}

export function scheduleChangeKey(employeeId: string, date: string, segment: EditableScheduleSegment) {
  return `${employeeId}:${date}:${segment}`
}

const locationIndependentAssignmentTypes = new Set<ScheduleAssignmentType>([
  "substitute",
  "event",
  "business_trip",
  "holiday_work",
  "leave",
  "off",
])

export function normalizeScheduleMoveType(
  primaryLocationId: string | null,
  destinationLocationId: string,
  recordedType: ScheduleAssignmentType,
): ScheduleAssignmentType {
  if (locationIndependentAssignmentTypes.has(recordedType)) return recordedType
  if (!primaryLocationId) return recordedType
  return primaryLocationId === destinationLocationId ? "regular" : "dispatch"
}

export function buildScheduleMoveChanges({
  assignment,
  date,
  destinationLocationId,
  employee,
  primaryLocationPeriods,
  segment,
}: {
  assignment: Pick<EffectiveScheduleAssignment, "locationId" | "note" | "type">
  date: string
  destinationLocationId: string
  employee: ScheduleEmployee
  primaryLocationPeriods: readonly SchedulePrimaryLocationPeriod[]
  segment: ScheduleSegment
}): ScheduleChange[] {
  if (assignment.locationId === destinationLocationId || isUnavailableAssignment(assignment.type)) return []
  const primaryLocationId = effectivePrimaryLocationId(employee, date, primaryLocationPeriods)
  const type = normalizeScheduleMoveType(primaryLocationId, destinationLocationId, assignment.type)
  const operation = primaryLocationId === destinationLocationId && type === "regular" && !assignment.note.trim() ? "reset" : "upsert"
  const segments: EditableScheduleSegment[] = segment === "full" ? ["am", "pm"] : [segment]
  return segments.map((itemSegment) => ({
    key: scheduleChangeKey(employee.id, date, itemSegment),
    operation,
    employeeId: employee.id,
    date,
    segment: itemSegment,
    locationId: destinationLocationId,
    type,
    note: assignment.note,
  }))
}

export function validateScheduleSaveInput(input: ScheduleSaveInput) {
  if (!Number.isInteger(input.expectedRevision) || input.expectedRevision < 0) return "최신 일정 revision을 확인하세요."
  if (input.reason.trim().length < 1 || input.reason.trim().length > 1000) return "변경 사유를 1~1000자로 입력하세요."
  if (input.changes.length < 1 || input.changes.length > 500) return "한 번에 1~500건의 변경을 저장할 수 있습니다."
  const keys = new Set<string>()
  for (const change of input.changes) {
    if (!change.employeeId || !change.locationId || !isDateKey(change.date)) return "직원·근무지·날짜를 확인하세요."
    if (change.segment !== "am" && change.segment !== "pm") return "오전 또는 오후 시간대를 선택하세요."
    if (keys.has(change.key)) return "같은 직원·날짜·시간대 변경이 중복되었습니다."
    keys.add(change.key)
    if (change.key !== scheduleChangeKey(change.employeeId, change.date, change.segment)) return "변경 식별자가 일정 정보와 일치하지 않습니다."
    if (change.note.length > 500) return "메모는 500자 이하여야 합니다."
  }
  return null
}
