const STALE = "대기 상태가 바뀌었습니다. 최신 상태를 확인해 주세요.";
const waiting = (row) => row.status === "waiting";
const called = (row) => row.status === "called";
const invited = (row) => called(row) || row.status === "held";
const active = (row) => waiting(row) || invited(row);

function check(condition, reason) {
  if (!condition) throw new Error(reason);
}

/** 시간은 밀리초 단위다. 번호표는 접수 순으로 발급한다. */
export function createQueue(teamCount, graceSeconds) {
  check(Number.isSafeInteger(teamCount) && teamCount >= 0, "팀 수를 확인해 주세요.");
  check(Number.isSafeInteger(graceSeconds) && graceSeconds > 0, "유예 시간을 확인해 주세요.");
  const rows = Array.from({ length: teamCount }, (_, index) => ({
    id: index + 1,
    status: "waiting",
    called: null,
    until: null,
    ended: null,
    postponed: false,
    version: 1,
    nextAdmitted: false,
  }));
  return { graceSeconds, rows };
}

// 처리 완료 → 보류 → 호출 중 → 호출 전 순서다. 보류 팀은 앞선 팀 수에서 뺀다.
export function standings(q) {
  let ahead = 0;
  return q.rows.map(({ ...row }) => {
    row.ahead = active(row) ? ahead : null;
    if (called(row) || waiting(row)) ahead++;
    return row;
  });
}

function verifyVersion(row, version) {
  check(row && active(row) && row.version === version, STALE);
}

function finish(q, row, status, now) {
  const firstActive = q.rows.findIndex(active);
  const position = q.rows.indexOf(row);
  if (status === "admitted") {
    // 미루기로 순번이 달라질 수 있으므로 번호표 대신 현재 줄의 순서를 따른다.
    for (let i = firstActive; i < position; i++) {
      const earlier = q.rows[i];
      if (earlier.status === "held") earlier.nextAdmitted = true;
    }
  }
  q.rows.splice(position, 1);
  q.rows.splice(firstActive, 0, row);
  row.status = status;
  row.ended = now;
  row.version++;
}

function invite(q, row, now) {
  row.status = "called";
  row.called = now;
  // 이후 유예 설정이 바뀌어도 호출 시점의 기한은 유지한다.
  row.until = now + q.graceSeconds * 1000;
  row.version++;
}

export function processTeam(q, op, data, now) {
  check(Number.isSafeInteger(now) && now >= 0, "처리 시각을 확인해 주세요.");
  const row = q.rows.find((r) => r.id === data.id);
  verifyVersion(row, data.version);
  switch (op) {
    case "delay":
      check(waiting(row), "호출 전만 순서를 미룰 수 있습니다.");
      check(!row.postponed, "순서 미루기는 한 번만 가능합니다.");
      check(q.rows[q.rows.length - 1] !== row, "현재 마지막 순서입니다.");
      q.rows.splice(q.rows.indexOf(row), 1);
      q.rows.push(row);
      row.postponed = true;
      row.version++;
      break;
    case "call":
      check(!q.rows.some(called), "호출 중인 팀을 먼저 처리해 주세요.");
      check(q.rows.find(waiting) === row, "맨 앞 대기팀부터 호출해 주세요.");
      invite(q, row, now);
      break;
    case "pass": {
      check(called(row), "호출 중인 팀만 보류할 수 있습니다.");
      check(
        now >= row.until,
        "유예 시간이 끝나야 다음 대기팀을 먼저 호출할 수 있습니다.",
      );
      const next = q.rows.find(waiting);
      check(next, "다음 대기팀이 없습니다.");
      check(
        !("nextId" in data) || data.nextId === next?.id,
        "다음 팀이 변경되었습니다. 명단을 다시 확인해 주세요.",
      );
      row.status = "held";
      row.version++;
      invite(q, next, now);
      break;
    }
    case "admit":
      check(invited(row), "입장 전 먼저 호출해 주세요.");
      finish(q, row, "admitted", now);
      break;
    case "noshow":
      check(
        invited(row) && now >= row.until,
        "호출 후 유예 시간이 끝나야 노쇼 처리할 수 있습니다.",
      );
      finish(q, row, "noshow", now);
      break;
    case "cancel":
      finish(q, row, "cancelled", now);
      break;
    default:
      throw new Error("지원하지 않는 작업입니다.");
  }
  return { ok: true };
}
