import test from 'node:test';
import assert from 'node:assert/strict';
import { validateSettings } from '../src/math.mjs';

const valid = { questionCount: 5, operations: ['+', '/'], min: 1, max: 12 };

function independentlyValidate(settings) {
  if (!settings || !Number.isInteger(settings.questionCount) || settings.questionCount <= 0) return false;
  if (!Array.isArray(settings.operations) || settings.operations.length === 0) return false;
  if (!settings.operations.every((op) => ['+', '-', '*', '/'].includes(op))) return false;
  return Number.isInteger(settings.min) && Number.isInteger(settings.max) && settings.min <= settings.max;
}

test('accepts valid settings', () => {
  assert.equal(validateSettings(valid), true);
  assert.equal(independentlyValidate(valid), true);
});

test('rejects non-object settings with TypeError', () => {
  for (const settings of [null, undefined, 'settings']) {
    assert.throws(() => validateSettings(settings), TypeError);
  }
});

test('rejects non-positive or non-integer question counts with RangeError', () => {
  for (const questionCount of [0, -1, 1.5, NaN]) {
    assert.throws(() => validateSettings({ ...valid, questionCount }), RangeError);
  }
});

test('rejects empty or unsupported operation sets with TypeError', () => {
  for (const operations of [[], ['%'], '+']) {
    assert.throws(() => validateSettings({ ...valid, operations }), TypeError);
  }
});

test('rejects missing, non-integer, or reversed ranges with RangeError', () => {
  for (const range of [
    { min: undefined, max: 12 },
    { min: 1, max: undefined },
    { min: 1.5, max: 12 },
    { min: 8, max: 3 },
  ]) {
    assert.throws(() => validateSettings({ ...valid, ...range }), RangeError);
  }
});

test('independent validator catches a mutated frozen invariant', () => {
  const output = { ...valid };
  output.questionCount = 0;
  assert.throws(() => {
    assert.equal(independentlyValidate(output), true);
  }, (error) => error?.code === 'ERR_ASSERTION');
});

import { generateQuestions, checkAnswer, submitAnswer, summarizeResults, createRetryExercise } from '../src/math.mjs';

test('generates configured question count within range using selected operations', () => {
  const settings = { questionCount: 8, operations: ['+', '/'], min: 1, max: 12 };
  const questions = generateQuestions(settings, () => 0);
  assert.equal(questions.length, settings.questionCount);
  assert.ok(questions.every(({ operation, a, b, answer }) => settings.operations.includes(operation) && a >= settings.min && a <= settings.max && b >= settings.min && b <= settings.max && answer >= settings.min && answer <= settings.max));
  assert.ok(questions.every(({ operation, a, b }) => operation !== '/' || (b !== 0 && a % b === 0)));
});

test('generates valid questions for every operation and respects subtraction and division constraints', () => {
  for (const operation of ['+', '-', '*', '/']) {
    const questions = generateQuestions({ questionCount: 10, operations: [operation], min: 1, max: 12 }, () => 0.99);
    assert.equal(questions.length, 10);
    assert.ok(questions.every((question) => question.operation === operation && question.answer >= 1 && question.answer <= 12));
    assert.ok(questions.every((question) => operation !== '-' || question.a - question.b >= 0));
    assert.ok(questions.every((question) => operation !== '/' || (question.b !== 0 && Number.isInteger(question.answer) && question.a % question.b === 0)));
  }
});

test('rejects settings that cannot produce any valid question and invalid random values', () => {
  assert.throws(() => generateQuestions({ questionCount: 1, operations: ['/'], min: 2, max: 2 }, () => 0), RangeError);
  assert.throws(() => generateQuestions({ questionCount: 1, operations: ['+'], min: 1, max: 1 }, () => 1), RangeError);
});

test('scores correct and incorrect submissions once and derives isolated retry questions', () => {
  const exercise = { questions: [
    { a: 1, operation: '+', b: 2, answer: 3 },
    { a: 7, operation: '-', b: 4, answer: 3 },
  ], submissions: [] };
  assert.equal(checkAnswer(exercise.questions[0], 3), true);
  assert.equal(checkAnswer(exercise.questions[1], 4), false);
  assert.deepEqual(submitAnswer(exercise, 0, 3), { accepted: true, answer: 3, correct: true });
  assert.deepEqual(submitAnswer(exercise, 1, 4), { accepted: true, answer: 4, correct: false });
  const original = summarizeResults(exercise);
  assert.equal(original.correctCount, 1);
  assert.equal(original.totalCount, 2);
  assert.equal(original.answeredCount, 2);
  assert.equal(original.percentage, 50);
  assert.deepEqual(original.wrongAnswers.map((question) => question.correctAnswer), [3]);
  assert.deepEqual(submitAnswer(exercise, 1, 3), { accepted: false, correct: false });
  assert.deepEqual(summarizeResults(exercise), original);
  const retry = createRetryExercise(exercise);
  assert.equal(retry.questions.length, 1);
  assert.deepEqual(retry.questions[0], exercise.questions[1]);
  submitAnswer(retry, 0, 3);
  assert.equal(summarizeResults(retry).correctCount, 1);
  assert.deepEqual(summarizeResults(exercise), original);
});

test('reports no wrong answers for a fully correct exercise and does not create retry questions', () => {
  const exercise = { questions: [{ a: 2, operation: '+', b: 2, answer: 4 }], submissions: [] };
  submitAnswer(exercise, 0, 4);
  assert.deepEqual(summarizeResults(exercise).wrongAnswers, []);
  assert.deepEqual(createRetryExercise(exercise).questions, []);
});

test('generates valid arithmetic questions within configured bounds', () => {
  const settings = { questionCount: 12, operations: ['+', '-', '*', '/'], min: 1, max: 12 };
  const randomValues = [0, 0.25, 0.5, 0.75];
  let index = 0;
  const questions = generateQuestions(settings, () => randomValues[index++ % randomValues.length]);
  assert.equal(questions.length, settings.questionCount);
  assert.ok(questions.every(({ a, b, answer, operation }) =>
    settings.operations.includes(operation)
    && a >= settings.min && a <= settings.max
    && b >= settings.min && b <= settings.max
    && answer >= settings.min && answer <= settings.max));
  assert.ok(questions.every(({ a, b, operation }) => operation !== '/' || (b !== 0 && a % b === 0)));

  const mutatedOutput = questions.map((question) => ({ ...question }));
  mutatedOutput[0].answer = settings.max + 1;
  assert.throws(() => {
    assert.ok(mutatedOutput.every(({ answer }) => answer >= settings.min && answer <= settings.max));
  }, (error) => error?.code === 'ERR_ASSERTION');
});

test('scores submitted answers once and derives wrong-answer retry questions', () => {
  const exercise = {
    questions: [
      { a: 2, operation: '+', b: 3, answer: 5 },
      { a: 8, operation: '-', b: 3, answer: 5 },
    ],
    submissions: [],
  };
  assert.equal(submitAnswer(exercise, 0, 5).accepted, true);
  assert.equal(submitAnswer(exercise, 1, 4).accepted, true);
  const originalSummary = summarizeResults(exercise);
  assert.equal(originalSummary.correctCount, 1);
  assert.equal(originalSummary.totalCount, 2);
  assert.equal(originalSummary.percentage, 50);
  assert.deepEqual(originalSummary.wrongAnswers.map(({ correctAnswer }) => correctAnswer), [5]);
  assert.equal(submitAnswer(exercise, 1, 5).accepted, false);
  assert.deepEqual(summarizeResults(exercise), originalSummary);

  const retry = createRetryExercise(exercise);
  assert.deepEqual(retry.questions, [exercise.questions[1]]);
  submitAnswer(retry, 0, 5);
  assert.equal(summarizeResults(retry).correctCount, 1);
  assert.deepEqual(summarizeResults(exercise), originalSummary);
});
