import type { GoalId } from '../../../src/lesson/lesson-contract.ts';
import type { BoardNotes, RoomState } from '../../../src/lesson/room-state.ts';
import { groundedKoreanQuote } from '../assessment.ts';
import type { LessonGoal } from '../lessonPlan.ts';
import type { FunctionTool } from './tools.ts';

export type LessonRoomState = RoomState & { exampleFor: GoalId | null };

export const emptyLessonRoom: LessonRoomState = {
  whiteboard: { open: false, notes: null },
  exampleFor: null,
};

const noArguments = { type: 'object', additionalProperties: false, properties: {} };
const maxMarkdownLength = 2_000;

type WhiteboardTool = Pick<FunctionTool, 'description' | 'parameters'> & {
  run: (state: LessonRoomState, args: Record<string, unknown>, goal: LessonGoal | null) =>
    { state: LessonRoomState } | { error: string };
};

const definitions = {
  get_room_state: {
    description: 'Read whether the whiteboard is open and which notes it holds.',
    parameters: noArguments,
    run: (state) => ({ state }),
  },
  show_whiteboard: {
    description: 'Open the whiteboard and show its saved notes, if any.',
    parameters: noArguments,
    run: (state) => ({ state: { ...state, whiteboard: { ...state.whiteboard, open: true } } }),
  },
  write_whiteboard: {
    description: 'Replace the Markdown document on an open whiteboard. Open it first if it is closed.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        markdown: {
          type: 'string',
          description: `A lesson note in Markdown, up to ${maxMarkdownLength} characters. Supports headings, paragraphs, lists and tables.`,
        },
        modelsActiveGoal: { type: 'boolean', description: 'True if the note or example shows a possible answer to the active speaking goal.' },
      },
      required: ['markdown', 'modelsActiveGoal'],
    },
    run(state, args, goal) {
      if (!state.whiteboard.open) return { error: 'Open the whiteboard before writing.' };
      const notes = readNotes(args);
      if (!notes) return { error: `Supply nonempty Markdown up to ${maxMarkdownLength} characters and modelsActiveGoal.` };
      return {
        state: { whiteboard: { open: true, notes }, exampleFor: args.modelsActiveGoal ? goal?.id ?? null : null },
      };
    },
  },
  hide_whiteboard: {
    description: 'Close the whiteboard and keep the notes for later.',
    parameters: noArguments,
    run: (state) => ({ state: closeWhiteboard(state) }),
  },
} satisfies Record<string, WhiteboardTool>;

export function whiteboardTool(name: keyof typeof definitions): FunctionTool {
  const { description, parameters } = definitions[name];
  return { type: 'function', name, description, parameters };
}

function readNotes(args: Record<string, unknown>): BoardNotes | null {
  const { markdown, modelsActiveGoal } = args;
  if (Object.keys(args).length !== 2 || typeof markdown !== 'string' || typeof modelsActiveGoal !== 'boolean') {
    return null;
  }
  const text = markdown.normalize('NFC').replace(/\r\n?/g, '\n').replace(/[\p{Cc}\p{Cf}]/gu,
    (character) => character === '\n' || character === '\t' ? character : ' ',
  );
  return text.trim() && Array.from(text).length <= maxMarkdownLength ? { markdown: text } : null;
}

export function closeWhiteboard(state: LessonRoomState): LessonRoomState {
  return state.whiteboard.open ? { ...state, whiteboard: { ...state.whiteboard, open: false } } : state;
}

const boardComparison = (text: string) => text.normalize('NFC').replace(/[\p{P}\s`]+/gu, '');

const containsAnswer = (notes: BoardNotes, answer: string | null) => answer !== null &&
  groundedKoreanQuote(boardComparison(notes.markdown), boardComparison(answer)) !== null;

// Tool results reflect the working state of this turn. The handler commits that
// state along with the assessment, so a failed or retried turn cannot leak edits.
export function createRoomTurn(initial: LessonRoomState, goal: LessonGoal | null) {
  let state = initial;
  let usedTools = false;
  let showedGoalExample = false;
  const visibleNotes = new Set<BoardNotes>();

  function recordVisibleNotes() {
    if (!goal || !state.whiteboard.open || !state.whiteboard.notes) return;
    visibleNotes.add(state.whiteboard.notes);
    showedGoalExample ||= state.exampleFor === goal.id || containsAnswer(state.whiteboard.notes, goal.example);
  }
  recordVisibleNotes();

  const snapshot = (): RoomState => ({ whiteboard: state.whiteboard });
  const success = () => ({ ok: true as const, roomState: snapshot() });
  const failure = (error: string) => ({ ok: false as const, error, roomState: snapshot() });

  function execute(name: string, json: string) {
    usedTools = true;
    let args: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(json || '{}');
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return failure('Expected a JSON object.');
      args = parsed as Record<string, unknown>;
    } catch {
      return failure('Expected valid JSON tool arguments.');
    }
    if (!Object.hasOwn(definitions, name)) return failure('Unknown lesson room tool.');
    const tool: WhiteboardTool = definitions[name as keyof typeof definitions];
    if (tool.parameters === noArguments && Object.keys(args).length) return failure('This tool takes no arguments.');
    const result = tool.run(state, args, goal);
    if ('error' in result) return failure(result.error);
    state = result.state;
    recordVisibleNotes();
    return success();
  }

  return {
    snapshot,
    execute,
    get state() { return state; },
    get usedTools() { return usedTools; },
    showedExample(evidence: string | null) {
      return showedGoalExample || [...visibleNotes].some((notes) => containsAnswer(notes, evidence));
    },
  };
}

export type RoomTurn = ReturnType<typeof createRoomTurn>;
