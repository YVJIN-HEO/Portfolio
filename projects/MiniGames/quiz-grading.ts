import type { Grade } from "./unit-scoring.ts";

export type Choice = { id: string; text: string; image?: string };
export type Question = {
  id: string;
  type: "choice" | "ox";
  text: string;
  image?: string;
  choices: Choice[];
  answerId: string;
  explanation: string;
  points: number;
};

export type Answer = { questionId: string; choiceId: string; elapsedMs: number };
export type QuizStage = {
  questions: Question[];
  rounds: number;
  duration: number;
  passScore: number;
};

/** 참여를 시작할 때 확정된 발행본의 문항과 통과 점수를 사용한다. */
export function gradeQuiz(
  stage: QuizStage,
  result: { answers: Answer[]; completed: boolean },
) {
  const questions = stage.questions.slice(0, stage.rounds);
  let correct = 0,
    total = 0;
  const seen = new Set<string>();
  for (const a of result.answers ?? []) {
    const q = questions.find((q) => q.id === a.questionId);
    if (
      !q ||
      seen.has(q.id) ||
      !q.choices.some((x) => x.id === a.choiceId) ||
      !Number.isFinite(a.elapsedMs) ||
      a.elapsedMs < 0 ||
      a.elapsedMs > stage.duration * 1000
    )
      throw new Error("답안이 유효하지 않습니다.");
    seen.add(q.id);
    if (a.choiceId === q.answerId) {
      correct += q.points;
      total += a.elapsedMs;
    }
  }
  if (seen.size > stage.rounds) throw new Error("문항 수가 다릅니다.");
  const grade: Grade = {
    score: correct,
    ties: [-total || 0],
    rankable: true,
    label: "정답 배점",
  };
  const passed = result.completed && (stage.passScore === 0 || grade.score >= stage.passScore);
  return { grade, passed };
}

export function compareGrades(a: Grade, b: Grade) {
  return (
    b.score - a.score ||
    a.ties.reduce((v, t, i) => v || (b.ties[i] ?? 0) - t, 0)
  );
}
