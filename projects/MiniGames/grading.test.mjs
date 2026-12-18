import assert from "node:assert/strict";
import test from "node:test";
import questions from "./questions.json" with { type: "json" };
import { compareGrades, gradeQuiz } from "./quiz-grading.ts";
import { defaultUnit, summarizeUnit } from "./unit-scoring.ts";
import { certificateValues } from "./certificate-layout.ts";

const first = { questions, rounds: 3, duration: 10, passScore: 0 };
const revised = { ...first, passScore: 20 };
const answers = [
  { questionId: "q1", choiceId: "o", elapsedMs: 950 },
  { questionId: "q2", choiceId: "b", elapsedMs: 720 },
  { questionId: "q3", choiceId: "b", elapsedMs: 560 },
];
const result = { answers, completed: true };

test("같은 10점이라도 시작한 행사 버전의 통과 기준을 따른다", () => {
  const original = gradeQuiz(first, result);
  const current = gradeQuiz(revised, result);
  assert.equal(original.grade.score, 10);
  assert.deepEqual(current.grade, original.grade);
  assert.equal(original.passed, true);
  assert.equal(current.passed, false);
  assert.equal(gradeQuiz(first, { ...result, completed: false }).passed, false);
});

test("동점일 때는 맞힌 문항의 응답 시간이 짧은 참가자가 앞선다", () => {
  const faster = answers.with(0, { ...answers[0], elapsedMs: 900 });
  const a = gradeQuiz(first, { ...result, answers: faster });
  const b = gradeQuiz(first, result);
  assert.ok(compareGrades(a.grade, b.grade) < 0);
});

test("문항 중복 제출과 제한 시간 초과를 거절한다", () => {
  const late = { ...answers[0], elapsedMs: 10_001 };
  for (const values of [[answers[0], answers[0]], [late]]) {
    assert.throws(() => gradeQuiz(first, { ...result, answers: values }), /유효하지/);
  }
});

test("연결 게임의 합산 점수를 수료증에 반영한다", () => {
  const stages = ["quiz", "touch"].map(id => ({ id, passScore: 0, retryLimit: 0 }));
  const unit = defaultUnit(stages);
  const quiz = gradeQuiz(first, result).grade;
  const touch = { score: 30, ties: [], rankable: true, label: "터치" };
  const summary = summarizeUnit({ stages, unit }, { quiz, touch });
  const fields = certificateValues({
    name: "별",
    title: "환경 퀴즈와 터치 게임",
    completedAt: "2026-12-18T12:00:00+09:00",
    score: summary.score + "점",
  });
  assert.equal(fields.score, "40점");
});
