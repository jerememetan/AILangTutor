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

function textField(value: unknown, limit: number) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > limit) {
    throw new Error('Lesson plan contains invalid text.');
  }
  return value.normalize('NFC').trim().replace(/\s+/gu, ' ');
}

export function readLessonPlan(output: string, level: LevelId): LessonPlan {
  const plan = JSON.parse(output);
  if (!Array.isArray(plan?.goals) || plan.goals.length !== lessonGoalCounts[level]) {
    throw new Error('Lesson plan contains the wrong number of speaking goals.');
  }
  const opening = textField(plan.opening, 250);
  const title = textField(plan.title, 80);
  const seenTitles = new Set<string>();
  const goals = plan.goals.map((goal: Record<string, unknown> | null, index: number): LessonGoal => {
    const title = textField(goal?.title, 80);
    const practice = textField(goal?.practice, 200);
    const criterion = textField(goal?.criterion, 360);
    const hint = textField(goal?.hint, 180);
    const example = textField(goal?.example, 180);
    const normalizedTitle = title.toLowerCase();
    if (seenTitles.has(normalizedTitle) || !/\p{Script=Hangul}/u.test(example)) {
      throw new Error('Lesson plan needs distinct goals with Korean examples.');
    }
    seenTitles.add(normalizedTitle);
    return { id: `goal-${index + 1}` as GoalId, title, practice, criterion, hint, example };
  });
  return { title, opening, goals };
}
