const OPERATIONS = new Set(['+', '-', '*', '/']);

export function validateSettings(settings) {
  if (settings === null || typeof settings !== 'object') {
    throw new TypeError('Settings must be an object');
  }

  const { questionCount, operations, min, max } = settings;
  if (!Number.isInteger(questionCount) || questionCount <= 0) {
    throw new RangeError('Question count must be a positive integer');
  }
  if (!Array.isArray(operations) || operations.length === 0 || operations.some((operation) => !OPERATIONS.has(operation))) {
    throw new TypeError('Operations must be a non-empty array of supported operators');
  }
  if (!Number.isInteger(min) || !Number.isInteger(max) || min > max) {
    throw new RangeError('Range must have integer bounds with min <= max');
  }
  return true;
}

function randomInteger(random, min, max) {
  const value = random();
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value >= 1) {
    throw new RangeError('Random source must return a number in [0, 1)');
  }
  return min + Math.floor(value * (max - min + 1));
}

function makeQuestion(a, operation, b) {
  let answer;
  switch (operation) {
    case '+': answer = a + b; break;
    case '-': answer = a - b; break;
    case '*': answer = a * b; break;
    case '/': answer = a / b; break;
    default: throw new TypeError('Unsupported operation');
  }
  return { a, operation, b, answer };
}

export function generateQuestions(settings, random = Math.random) {
  validateSettings(settings);
  if (typeof random !== 'function') throw new TypeError('Random source must be a function');
  const { questionCount, operations, min, max } = settings;
  const candidates = [];
  for (const operation of operations) {
    for (let a = min; a <= max; a += 1) {
      for (let b = min; b <= max; b += 1) {
        const answer = operation === '+' ? a + b
          : operation === '-' ? a - b
            : operation === '*' ? a * b
              : b === 0 || a % b !== 0 ? NaN : a / b;
        if (operation === '-' && answer < min) continue;
        if (operation === '/' && (!Number.isInteger(answer) || b === 0)) continue;
        if (answer < min || answer > max) continue;
        candidates.push(makeQuestion(a, operation, b));
      }
    }
  }
  if (candidates.length === 0) throw new RangeError('Settings cannot produce a valid question');
  const questions = [];
  for (let i = 0; i < questionCount; i += 1) {
    questions.push({ ...candidates[randomInteger(random, 0, candidates.length - 1)] });
  }
  return questions;
}

export function checkAnswer(question, answer) {
  return Boolean(question && Number.isFinite(answer) && answer === question.answer);
}

export function submitAnswer(exercise, questionIndex, answer) {
  if (!exercise || !Array.isArray(exercise.questions)) throw new TypeError('Exercise must contain questions');
  if (!Number.isInteger(questionIndex) || questionIndex < 0 || questionIndex >= exercise.questions.length) {
    throw new RangeError('Question index is out of range');
  }
  const submitted = exercise.submissions ?? (exercise.submissions = []);
  if (submitted[questionIndex] !== undefined) return { accepted: false, correct: submitted[questionIndex].correct };
  const question = exercise.questions[questionIndex];
  const result = { answer, correct: checkAnswer(question, answer) };
  submitted[questionIndex] = result;
  return { accepted: true, ...result };
}

export function summarizeResults(exercise) {
  if (!exercise || !Array.isArray(exercise.questions)) throw new TypeError('Exercise must contain questions');
  const submissions = exercise.submissions ?? [];
  const answered = exercise.questions.flatMap((question, index) => {
    const submission = submissions[index];
    return submission === undefined ? [] : [{ question, ...submission }];
  });
  const correctCount = answered.filter((item) => item.correct).length;
  const wrongAnswers = answered.filter((item) => !item.correct).map((item) => ({
    ...item.question,
    userAnswer: item.answer,
    correctAnswer: item.question.answer,
  }));
  return {
    correctCount,
    totalCount: exercise.questions.length,
    answeredCount: answered.length,
    percentage: exercise.questions.length === 0 ? 0 : correctCount / exercise.questions.length * 100,
    wrongAnswers,
  };
}

export function createRetryExercise(exercise) {
  const summary = summarizeResults(exercise);
  return {
    type: 'retry',
    questions: summary.wrongAnswers.map(({ userAnswer, correctAnswer, ...question }) => ({ ...question })),
    submissions: [],
  };
}
