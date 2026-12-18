import assert from "node:assert/strict";
import test from "node:test";
import taps from "./taps.json" with { type: "json" };
import { recordTap } from "./attendance.ts";
import {
  buildScheduleMoveChanges,
  effectiveAssignment,
  validateScheduleSaveInput,
} from "./schedule-move.ts";

const date = "2026-12-18";
const employee = {
  id: "staff-1", employeeId: "staff-1", name: "직원 1",
  title: "", position: "", primaryLocationId: "A",
};
const day = {
  date, employee, segment: "full", primaryLocationPeriods: [],
  assignment: effectiveAssignment([], employee, date, "am"),
  destinationLocationId: "B",
};

test("종일 파견은 오전·오후 두 건으로 저장하고 중복된 시간대를 거절한다", () => {
  const changes = buildScheduleMoveChanges(day);
  assert.deepEqual(changes.map(row => row.segment), ["am", "pm"]);
  assert.ok(changes.every(row => row.type === "dispatch" && row.operation === "upsert"));
  const draft = { changes, expectedRevision: 0, force: false, reason: "시설 B 지원" };
  assert.equal(validateScheduleSaveInput(draft), null);
  const duplicate = { ...draft, changes: [...changes, changes[0]] };
  assert.match(validateScheduleSaveInput(duplicate), /중복/);
});

test("발령일 이후에는 새 근무지로 복귀하면 파견 기록을 해제한다", () => {
  const primaryLocationPeriods = [{
    id: "move-1", employeeId: employee.id, locationId: "B",
    effectiveFrom: date, revision: 1,
  }];
  const move = { ...day, segment: "pm", primaryLocationPeriods };
  const [before] = buildScheduleMoveChanges({ ...move, date: "2026-12-17" });
  const [after] = buildScheduleMoveChanges(move);
  assert.equal(before.operation, "upsert");
  assert.equal(after.operation, "reset");
  assert.equal(after.type, "regular");
});

test("출퇴근 순서가 틀리면 거절하고 중복 태그는 최초 시각을 유지한다", () => {
  const makeRow = workDate => ({
    employeeId: employee.id, workDate, checkInAt: null, checkOutAt: null, revision: 0,
  });
  let rows = [];
  for (const tap of taps) {
    const event = recordTap(rows, employee.id, tap.action, new Date(tap.time), makeRow);
    const result = !event.ok ? "rejected" : event.deduplicated ? "unchanged" : "saved";
    assert.equal(result, tap.result);
    if (event.ok) rows = event.records;
  }
  assert.equal(rows.length, 1);
  assert.equal(rows[0].revision, 2);
  assert.equal(rows[0].workDate, date);
  assert.equal(rows[0].checkInAt, new Date(taps[1].time).toISOString());
  assert.equal(rows[0].checkOutAt, new Date(taps[4].time).toISOString());
});
