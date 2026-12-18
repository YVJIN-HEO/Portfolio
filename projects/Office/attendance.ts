type Tap = "clock_in" | "clock_out"

type DailyAttendance = {
  employeeId: string
  workDate: string
  checkInAt: string | null
  checkOutAt: string | null
  revision: number
}

const seoulDate = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit",
})

/** 같은 직원의 하루 기록에 최초 출근과 퇴근 시각만 반영한다. */
export function recordTap<T extends DailyAttendance>(
  rows: readonly T[],
  employeeId: string,
  action: Tap,
  time: Date,
  createRecord: (workDate: string) => T,
) {
  const workDate = seoulDate.format(time)
  const records = structuredClone([...rows])
  let record = records.find(row => row.employeeId === employeeId && row.workDate === workDate)

  if (action === "clock_out") {
    if (!record?.checkInAt) return { ok: false, message: "출근 기록이 먼저 필요합니다." } as const
    if (time.getTime() < Date.parse(record.checkInAt)) {
      return { ok: false, message: "퇴근 시각이 출근 시각보다 이릅니다." } as const
    }
  }

  if (!record) {
    record = createRecord(workDate)
    records.push(record)
  }

  const field = action === "clock_in" ? "checkInAt" : "checkOutAt"
  const deduplicated = Boolean(record[field])
  if (!deduplicated) {
    record[field] = time.toISOString()
    record.revision++
  }

  return { ok: true, records, record, workDate, occurredAt: record[field]!, deduplicated } as const
}
