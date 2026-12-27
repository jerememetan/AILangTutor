import type { AgendaGoal, GoalId, LevelId } from '../../src/lesson/lesson-contract.ts';

export type LessonGoal = AgendaGoal & {
  criterion: string;
  hint: string;
  example: string;
};

export type LessonPlan = {
  title: string;
  opening: string;
  goals: LessonGoal[];
};

export const lessonGoalCounts = { beginner: 2, basic: 3, comfortable: 4 } satisfies Record<LevelId, number>;

const goalFields = {
  title: { type: 'string' },
  practice: { type: 'string' },
  criterion: { type: 'string' },
  hint: { type: 'string' },
  example: { type: 'string' },
};

export const planSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    title: { type: 'string' },
    opening: { type: 'string' },
    goals: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: goalFields,
        required: Object.keys(goalFields),
      },
    },
  },
  required: ['title', 'opening', 'goals'],
};

// These diagnostics contain only schema paths and counts, never learner data or model text.
export class LessonPlanFormatError extends Error {}

function textField(value: unknown, limit: number, field: string) {
  if (typeof value !== 'string') throw new LessonPlanFormatError(`${field} must be a string.`);
  if (!value.trim()) throw new LessonPlanFormatError(`${field} is empty.`);
  if (value.trim().length > limit) {
    throw new LessonPlanFormatError(`${field} has ${value.trim().length} characters; maximum ${limit}.`);
  }
  return value.normalize('NFC').trim().replace(/\s+/gu, ' ');
}

export function readLessonPlan(output: string, level: LevelId): LessonPlan {
  let plan: ReturnType<typeof JSON.parse>;
  try {
    plan = JSON.parse(output);
  } catch {
    const text = output.trim();
    throw new LessonPlanFormatError(`Invalid JSON (starts with object: ${text.startsWith('{')}, ends with object: ${text.endsWith('}')}).`);
  }
  if (!plan || typeof plan !== 'object' || Array.isArray(plan)) {
    throw new LessonPlanFormatError('Expected a JSON lesson object.');
  }
  if (!Array.isArray(plan.goals)) {
    throw new LessonPlanFormatError('goals must be an array.');
  }
  if (plan.goals.length !== lessonGoalCounts[level]) {
    throw new LessonPlanFormatError(`Expected ${lessonGoalCounts[level]} speaking goals for ${level}; received ${plan.goals.length}.`);
  }
  const opening = textField(plan.opening, 250, 'opening');
  const title = textField(plan.title, 80, 'title');
  const seenTitles = new Set<string>();
  const goals = plan.goals.map((goal: Record<string, unknown> | null, index: number): LessonGoal => {
    const path = `goals[${index}]`;
    const title = textField(goal?.title, 80, `${path}.title`);
    const practice = textField(goal?.practice, 200, `${path}.practice`);
    const criterion = textField(goal?.criterion, 360, `${path}.criterion`);
    const hint = textField(goal?.hint, 180, `${path}.hint`);
    const example = textField(goal?.example, 180, `${path}.example`);
    const normalizedTitle = title.toLowerCase();
    if (seenTitles.has(normalizedTitle)) throw new LessonPlanFormatError(`${path}.title duplicates an earlier goal.`);
    if (!/\p{Script=Hangul}/u.test(example)) throw new LessonPlanFormatError(`${path}.example must include Hangul.`);
    seenTitles.add(normalizedTitle);
    return { id: `goal-${index + 1}` as GoalId, title, practice, criterion, hint, example };
  });
  return { title, opening, goals };
}
