import test from "node:test";
import assert from "node:assert/strict";
import { createQueue, processTeam, standings } from "./queue.mjs";
import fixture from "./queue.json" with { type: "json" };

function replay(actions) {
  const q = createQueue(fixture.teamCount, fixture.graceSeconds);
  for (const { time, op, ...team } of actions) processTeam(q, op, team, time);
  return q;
}

test("보류 중인 팀은 대기 순번에서 빠지고 후속 팀의 입장 여부를 확인할 수 있다", () => {
  const q = replay(fixture.actions.slice(0, 4));
  assert.deepEqual(standings(q).map(r => [r.id, r.status, r.ahead]), [
    [3, "admitted", null], [2, "held", 0], [4, "waiting", 0], [1, "waiting", 1],
  ]);
  assert.equal(standings(q)[1].nextAdmitted, true);
});

test("늦게 도착한 보류 팀의 입장이 현재 호출 중인 팀에 영향을 주지 않는다", () => {
  const q = replay(fixture.actions);
  assert.deepEqual(standings(q).map(r => [r.id, r.status]), [
    [3, "admitted"], [2, "admitted"], [4, "noshow"], [1, "called"],
  ]);
});

test("이미 호출한 팀의 유예 기한을 유지하고 다음 호출부터 새 설정을 적용한다", () => {
  const q = replay(fixture.actions.slice(0, 2));
  const team = { id: 2, version: 2, nextId: 3 };
  q.graceSeconds = 90;
  assert.throws(() => processTeam(q, "pass", team, 60_999), /유예 시간/);
  processTeam(q, "pass", team, 61_000);
  assert.equal(standings(q)[1].until, 151_000);
});

test("화면을 연 뒤 다음 팀이 취소했다면 이전 명단으로 호출을 넘기지 않는다", () => {
  const q = replay(fixture.actions.slice(0, 2));
  processTeam(q, "cancel", { id: 3, version: 1 }, 20_000);
  const before = standings(q);
  assert.throws(() => processTeam(q, "pass", fixture.actions[2], 61_000), /다음 팀이 변경/);
  assert.deepEqual(standings(q), before);
});

test("마지막 팀의 미루기와 같은 팀의 재요청을 차단한다", () => {
  const q = createQueue(3, 30);
  assert.throws(() => processTeam(q, "delay", { id: 3, version: 1 }, 0), /마지막/);
  processTeam(q, "delay", { id: 1, version: 1 }, 0);
  processTeam(q, "delay", { id: 2, version: 1 }, 0);
  assert.throws(() => processTeam(q, "delay", { id: 1, version: 1 }, 0), /바뀌었습니다/);
  assert.throws(() => processTeam(q, "delay", { id: 1, version: 2 }, 0), /한 번만/);
});
