import { assessmentSchema } from '../assessment.ts';
import { challengeAssessmentSchema, challengeScenarioSchema } from '../challenge.ts';
import { planSchema } from '../lessonPlan.ts';
import { whiteboardTool } from './whiteboardTools.ts';
import { avatarActionTool } from './avatarTools.ts';

export type FunctionTool = {
  type: 'function';
  name: string;
  description: string;
  parameters: object;
};

export type AgentStage = {
  finalTool: FunctionTool;
  actions: readonly FunctionTool[];
  maxTokens: number;
};

// The final tool returns structured data. Actions can run before that reply.
export const agentTools = {
  lessonPlan: {
    finalTool: {
      type: 'function',
      name: 'plan_speaking_lesson',
      description: 'Provide a level-appropriate speaking agenda for this lesson. Call this exactly once.',
      parameters: planSchema,
    },
    actions: [],
    maxTokens: 1000,
  },
  coaching: {
    finalTool: {
      type: 'function',
      name: 'assess_speaking_goal',
      description: 'Submit your assessment and coaching for the latest learner turn. Call this exactly once.',
      parameters: assessmentSchema,
    },
    actions: [
      whiteboardTool('get_room_state'),
      whiteboardTool('show_whiteboard'),
      whiteboardTool('write_whiteboard'),
      whiteboardTool('hide_whiteboard'),
      avatarActionTool,
    ],
    maxTokens: 450,
  },
  challengePlan: {
    finalTool: {
      type: 'function',
      name: 'plan_speaking_challenge',
      description: 'Provide the opening and two ordered cues for the orientation roleplay.',
      parameters: challengeScenarioSchema,
    },
    actions: [],
    maxTokens: 700,
  },
  challengeAssessment: {
    finalTool: {
      type: 'function',
      name: 'assess_challenge_turn',
      description: 'Assess the latest roleplay attempt and quote the learner when demonstrated.',
      parameters: challengeAssessmentSchema,
    },
    actions: [],
    maxTokens: 220,
  },
} satisfies Record<string, AgentStage>;
