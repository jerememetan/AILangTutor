import type { GoalId, RoomCall } from '../../../src/lesson/lesson-contract.ts';
import type { BoardNotes, RoomState } from '../../../src/lesson/room-state.ts';
import { groundedKoreanQuote } from '../assessment.ts';
import type { LessonGoal } from '../lessonPlan.ts';
import type { Assessment } from '../session.ts';
import type { FunctionTool } from './tools.ts';
import { avatarActionTool, queueAvatarAction } from './avatarTools.ts';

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
    description: 'Read the whiteboard and Jiwon’s last avatar action and stage position.',
    parameters: noArguments,
    run: (state) => ({ state }),
  },
  show_whiteboard: {
    description: 'Open the whiteboard and show its saved notes, if any.',
    parameters: noArguments,
    run: (state) => ({ state: setWhiteboardOpen(state, true) }),
  },
  write_whiteboard: {
    description: 'Write a visible Markdown note, replacing any previous notes and opening the whiteboard.',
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
      const notes = readNotes(args);
      if (!notes) return { error: `Supply nonempty Markdown up to ${maxMarkdownLength} characters and modelsActiveGoal.` };
      return {
        state: { ...state, whiteboard: { open: true, notes }, exampleFor: args.modelsActiveGoal ? goal?.id ?? null : null },
      };
    },
  },
  hide_whiteboard: {
    description: 'Close the whiteboard and keep the notes for later.',
    parameters: noArguments,
    run: (state) => ({ state: setWhiteboardOpen(state, false) }),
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

export function setWhiteboardOpen(state: LessonRoomState, open: boolean): LessonRoomState {
  return state.whiteboard.open === open ? state : { ...state, whiteboard: { ...state.whiteboard, open } };
}

export function roomSnapshot({ whiteboard, avatar }: LessonRoomState): RoomState {
  return avatar ? { whiteboard, avatar } : { whiteboard };
}

const boardComparison = (text: string) => text.normalize('NFC').replace(/[\p{P}\s`]+/gu, '');

const containsAnswer = (notes: BoardNotes, answer: string | null) => answer !== null &&
  groundedKoreanQuote(boardComparison(notes.markdown), boardComparison(answer)) !== null;

// Tool results reflect the working state of this turn. The handler commits that
// state along with the assessment, so a failed or retried turn cannot leak edits.
export function createRoomTurn(initial: LessonRoomState, goal: LessonGoal | null, currentAvatar = () => initial.avatar) {
  let state = initial;
  let wroteNotes = false;
  const calls: RoomCall[] = [];
  let queuedAvatar: LessonRoomState['avatar'];

  // Playback can finish while speech transcription or the model is still running.
  const getState = () => ({ ...state, avatar: queuedAvatar ?? currentAvatar() });
  const snapshot = () => roomSnapshot(getState());
  const success = () => ({ ok: true as const, roomState: snapshot() });
  const failure = (error: string) => ({ ok: false as const, error, roomState: snapshot() });

  function runTool(name: string, json: string) {
    let args: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(json || '{}');
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return failure('Expected a JSON object.');
      args = parsed as Record<string, unknown>;
    } catch {
      return failure('Expected valid JSON tool arguments.');
    }
    if (name === avatarActionTool.name) {
      const queued = queueAvatarAction(getState().avatar, args);
      if (queued.error) return failure(queued.error);
      queuedAvatar = queued.avatar;
      return success();
    }
    if (!Object.hasOwn(definitions, name)) return failure('Unknown lesson room tool.');
    const tool: WhiteboardTool = definitions[name as keyof typeof definitions];
    if (tool.parameters === noArguments && Object.keys(args).length) return failure('This tool takes no arguments.');
    const result = tool.run(state, args, goal);
    if ('error' in result) return failure(result.error);
    state = result.state;
    if (name === 'write_whiteboard') wroteNotes = true;
    return success();
  }

  function showsExample(room: LessonRoomState, evidence: string | null) {
    const { open, notes } = room.whiteboard;
    return Boolean(goal && open && notes && (
      room.exampleFor === goal.id || containsAnswer(notes, goal.example) || containsAnswer(notes, evidence)
    ));
  }

  return {
    snapshot,
    calls,
    execute(name: string, json: string, source: RoomCall['source'] = 'server') {
      const result = runTool(name, json);
      calls.push({ name, source, ...(!result.ok && { error: result.error }) });
      return result;
    },
    get state() { return getState(); },
    get wroteNotes() { return wroteNotes; },
    get changedBoard() { return state.whiteboard !== initial.whiteboard; },
    get queuedAvatar() { return Boolean(queuedAvatar); },
    showedExample(evidence: string | null) {
      // The browser only sees the board before and after the turn.
      return showsExample(initial, evidence) || showsExample(state, evidence);
    },
  };
}

export type RoomTurn = ReturnType<typeof createRoomTurn>;

const boardWrite = /\b(?:write|put|add|show|type|draw|place)\b[^.!?]*\b(?:on(?:to)?|in(?:side)?) (?:the |your )?white\s*board\b/i;

export function requestsWhiteboardNotes(transcript: string, previousReply: string) {
  const action = boardWrite.exec(transcript) ??
    /\b(?:open|show)\b[^.!?]*white\s*board\b[^.!?]*\b(?:and|then) (?:write|add|put|type|draw)\b/i.exec(transcript);
  if (action) {
    const beforeAction = transcript.slice(0, action.index).split(/[.!?,;]/).at(-1) ?? '';
    return !/\b(?:not|never|don['’]t|shouldn['’]t|how (?:do|to)|how can i)\b/i.test(beforeAction);
  }
  const acceptsOffer = /^(?:yes|yeah|sure|okay|ok)[,.! ]*(?:(?:go ahead|do that)(?: please)?|please)?[.! ]*$/i.test(transcript.trim());
  return acceptsOffer && /\b(?:i can|would you like me to|do you want me to|shall i)\b/i.test(previousReply) && boardWrite.test(previousReply);
}

export function confirmsWhiteboardWrite(reply: string) {
  return /\bi(?:['’](?:ve|ll)| (?:have|will))\s+(?:now\s+)?(?:written|put|added|write|add)\b[^.!?]*\b(?:on(?:to)?|in(?:side)?) (?:the |your )?white\s*board\b/i.test(reply);
}

export function handleWhiteboardCommand(transcript: string, room: RoomTurn): Assessment | null {
  const request = transcript.toLowerCase().replace(/[,.!?]+/g, ' ').trim().replace(/\s+/g, ' ')
    .replace(/^(?:(?:um+|uh+|okay|actually|please|(?:can|could|would) you) )+/, '')
    .replace(/ please$/, '');
  const open = /^(?:(?:open(?: up)?|show(?: me)?) (?:the |your )?)?white ?board$/.test(request);
  const close = /^(?:close|hide) (?:the |your )?white ?board$/.test(request);
  if (!open && !close) return null;

  room.execute(open ? 'show_whiteboard' : 'hide_whiteboard', '{}');
  return {
    verdict: 'discussion',
    evidence: null,
    english: open ? "The whiteboard is open." : "I've closed the whiteboard.",
    korean: null,
    gaveExample: false,
  };
}
