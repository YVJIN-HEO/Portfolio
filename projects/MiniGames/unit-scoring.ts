/** 연결 게임의 진행 순서, 점수 환산, 순위 집계 */
type Stage = { id: string; passScore: number; retryLimit: number };
type EventDraft = { stages: Stage[]; unit?: UnitConfig };
type Play = {
  browserKey?: string;
  nickname?: string;
  mode: "off" | "stats" | "records";
  createdAt: string;
  completedAt?: string;
  finished: boolean;
  unitSummary?: UnitSummary;
};

export type UnitConfig = {
  enabled: boolean;
  title: string;
  order: "sequence" | "random";
  scoring: "sum" | "normalized";
  targets: Record<string, number>;
};
export type UnitSummary = {
  ruleKey: string;
  score: number;
  rankable: boolean;
  stages: { stageId: string; score: number; points: number }[];
};
export type Grade = {
  score: number;
  ties: number[];
  rankable: boolean;
  label: string;
};
export const UNIT_STAGE_ID = "__unit__";
export const defaultUnit = (
  stages: Stage[],
  title = "게임 챌린지",
): UnitConfig => ({
  enabled: true,
  title,
  order: "sequence",
  scoring: "sum",
  targets: Object.fromEntries(stages.map((stage) => [stage.id, 100])),
});

export function validateUnit(draft: Pick<EventDraft, "stages" | "unit">): void {
  const unit = draft.unit;
  if (!unit?.enabled) return;
  if (draft.stages.length < 2)
    throw new Error("연결 유닛에는 게임을 2개 이상 선택해 주세요.");
  if (!unit.title.trim() || unit.title.length > 100)
    throw new Error("유닛명을 1~100자로 입력해 주세요.");
  if (!["sequence", "random"].includes(unit.order))
    throw new Error("유닛 실행 순서를 확인해 주세요.");
  if (!["sum", "normalized"].includes(unit.scoring))
    throw new Error("유닛 합산 방식을 확인해 주세요.");
  if (unit.scoring === "normalized") {
    for (const stage of draft.stages) {
      const target = unit.targets[stage.id];
      if (!Number.isFinite(target) || target <= 0 || target > 100000) {
        throw new Error(
          "각 게임의 환산 기준 점수를 1~100000 사이로 입력해 주세요.",
        );
      }
    }
  }
}

/** 참여를 시작할 때 한 번만 섞고, 다시 열면 저장된 순서를 따른다. */
export function chooseStageOrder(
  draft: Pick<EventDraft, "stages" | "unit">,
  random = Math.random,
): string[] {
  const order = draft.stages.map((stage) => stage.id);
  if (draft.unit?.enabled && draft.unit.order === "random") {
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.min(i, Math.max(0, Math.floor(random() * (i + 1))));
      [order[i], order[j]] = [order[j], order[i]];
    }
  }
  return order;
}

export function orderedStages(
  draft: Pick<EventDraft, "stages">,
  order?: string[],
): Stage[] {
  if (!order) return draft.stages;
  if (
    order.length !== draft.stages.length ||
    new Set(order).size !== order.length
  )
    throw new Error("참여 게임 순서가 올바르지 않습니다.");
  const stages = new Map(draft.stages.map((stage) => [stage.id, stage]));
  return order.map((id) => {
    const stage = stages.get(id);
    if (!stage) throw new Error("참여 게임이 발행본과 다릅니다.");
    return stage;
  });
}

export function summarizeUnit(
  draft: Pick<EventDraft, "unit" | "stages">,
  grades: Record<string, Grade>,
  ruleKey = "local",
): UnitSummary | undefined {
  if (!draft.unit?.enabled) return;
  validateUnit(draft);
  const stages = draft.stages.map((stage) => {
    const grade = grades[stage.id];
    if (!grade || !Number.isFinite(grade.score))
      throw new Error("모든 게임의 채택 점수가 필요합니다.");
    const points =
      draft.unit!.scoring === "sum"
        ? grade.score
        : Math.min(
            100,
            (Math.max(0, grade.score) / draft.unit!.targets[stage.id]) * 100,
          );
    return {
      stageId: stage.id,
      score: grade.score,
      points: Math.round(points * 100) / 100,
    };
  });
  return {
    ruleKey,
    score:
      Math.round(stages.reduce((sum, stage) => sum + stage.points, 0) * 100) /
      100,
    rankable: draft.stages.every((stage) => grades[stage.id].rankable),
    stages,
  };
}

/** 무작위로 진행해도 같은 조건으로 플레이한 기록은 함께 집계한다. */
export function unitRuleParts(
  draft: Pick<EventDraft, "unit" | "stages">,
  ruleKeys: Record<string, string>,
) {
  if (!draft.unit?.enabled) return undefined;
  const games = draft.stages.map((stage) => ({
    ruleKey: ruleKeys[stage.id],
    passScore: stage.passScore,
    retryLimit: stage.retryLimit,
    target:
      draft.unit!.scoring === "normalized"
        ? draft.unit!.targets[stage.id]
        : undefined,
  }));
  if (draft.unit.order === "random")
    games.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  return {
    version: "unit-1.0.0",
    order: draft.unit.order,
    scoring: draft.unit.scoring,
    games,
  };
}

export function unitLeaderboard(
  plays: Play[],
  ruleKey: string,
  policy: "first" | "best",
) {
  const chosen = new Map<string, Play>();
  for (const play of plays
    .filter(
      (play) =>
        play.finished &&
        play.mode === "records" &&
        play.browserKey &&
        play.unitSummary?.rankable &&
        play.unitSummary.ruleKey === ruleKey,
    )
    .sort((a, b) =>
      (a.completedAt || a.createdAt).localeCompare(
        b.completedAt || b.createdAt,
      ),
    )) {
    const previous = chosen.get(play.browserKey!);
    if (
      !previous ||
      (policy === "best" &&
        play.unitSummary!.score > previous.unitSummary!.score)
    )
      chosen.set(play.browserKey!, play);
  }
  const rows = [...chosen.values()].sort(
    (a, b) => b.unitSummary!.score - a.unitSummary!.score,
  );
  let rank = 1;
  return rows.slice(0, 100).map((play, index) => {
    if (index && play.unitSummary!.score !== rows[index - 1].unitSummary!.score)
      rank = index + 1;
    return {
      rank,
      nickname: play.nickname || "익명",
      score: play.unitSummary!.score,
      ties: [] as number[],
    };
  });
}
