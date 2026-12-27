import { randomUUID } from 'node:crypto';
import { koreanTutorId, levelIds, maxPcmBytes, minPcmBytes, pcmAudioType } from '../../src/lesson/lesson-contract.ts';
import type {
  ChallengeTaskResult, ChallengeTurn, ChallengeView, ChatMessage, LevelId, Recap, SessionView, ToolMode, TutorReply,
} from '../../src/lesson/lesson-contract.ts';
import { acknowledgeAvatarAction } from './agent/avatarTools.ts';
import { createRoomTurn, emptyLessonRoom, roomSnapshot, setWhiteboardOpen } from './agent/whiteboardTools.ts';
import type { LessonRoomState, RoomTurn } from './agent/whiteboardTools.ts';
import { challengeCueReply, challengeSummary, decideChallengeAttempt, pickChallengeGoals } from './challenge.ts';
import type { ChallengeGoals, ChallengeScenario } from './challenge.ts';
import type { SpokenReply, TutorVoice } from './elevenLabsVoice.ts';
import { applyTurn, currentGoal, newProgress } from './session.ts';
import type { LessonTurn, Progress } from './session.ts';
import type { LessonPlan } from './lessonPlan.ts';
import { InworldRealtimeError } from './inworldRealtime.ts';
import type { RealtimeProvider, RealtimeRoom } from './inworldRealtime.ts';
import type { LearningFiles } from '../accounts/learningFiles.ts';
import { memoryContext } from './learningMemory.ts';

const prefix = '/api/lesson/sessions';
export const maxRequestBytes = maxPcmBytes + 16_384;
const idleMs = 30 * 60_000;
const maxSessions = 64;
const maxTurns = 60;
const token = /^[a-f0-9-]{36}$/i;
const cookieName = 'verba_lesson';

type PcmReply = {
  chunks: Uint8Array[];
  readers: Set<ReadableStreamDefaultController<Uint8Array>>;
  done: boolean;
};
type ReplyAudio = { reply: SpokenReply; pcm?: PcmReply };
type OpenChallengeView = Exclude<ChallengeView, { status: 'ended' }>;
type ActiveChallengeView = Extract<ChallengeView, { status: 'active' }>;
type PendingTurn = { id: string; response: Promise<Response> };
type RecordingDraft = { transcript: string; context: string; usedBy?: string };
type ChallengeSession = {
  goals: ChallengeGoals;
  scenario: ChallengeScenario;
  latest: OpenChallengeView;
  firstResult?: ChallengeTaskResult;
  turnResults: Map<string, OpenChallengeView>;
  pendingTurn?: PendingTurn;
};
type Session = {
  persist?: () => Promise<boolean>;
  savedMessageCount?: number;
  learningMemory?: string;
  id: string;
  owner: string;
  entryId: string;
  level: LevelId;
  plan: LessonPlan;
  progress: Progress;
  roomState: LessonRoomState;
  latest: SessionView;
  messages: ChatMessage[];
  turnResults: Map<string, SessionView>;
  drafts: Map<string, RecordingDraft>;
  audio: Map<string, ReplyAudio>;
  pendingTurn?: PendingTurn;
  ended: boolean;
  lastActivity: number;
  controller: AbortController;
  room: RealtimeRoom;
  challenge?: ChallengeSession | null;
  challengeStart?: Promise<ChallengeSession>;
};

// Serverless snapshots contain data only: never sockets, promises, controllers, or PCM audio.
type PackedView<T extends { messages: ChatMessage[] }> = Omit<T, 'messages'> & { messageCount: number };
type PackedChallenge = Omit<ChallengeSession, 'pendingTurn' | 'turnResults'> & {
  turnResults: [string, PackedView<OpenChallengeView>][];
};
export type LessonSnapshot = Omit<Session, 'persist' | 'room' | 'controller' | 'pendingTurn' | 'challengeStart' | 'challenge' | 'turnResults' | 'drafts' | 'audio'> & {
  version: 1;
  toolMode: ToolMode;
  challenge?: PackedChallenge | null;
  turnResults: [string, PackedView<SessionView>][];
  drafts: [string, RecordingDraft][];
  audio: [string, SpokenReply][];
};
function packView<T extends { messages: ChatMessage[] }>(view: T): PackedView<T> {
  const { messages, ...rest } = view;
  return { ...rest, messageCount: messages.length };
}
function unpackView<T extends { messages: ChatMessage[] }>(view: PackedView<T>, messages: ChatMessage[]): T {
  const { messageCount, ...rest } = view;
  return { ...rest, messages: messages.slice(0, messageCount) } as unknown as T;
}

const json = (data: unknown, status = 200, headers?: ConstructorParameters<typeof Headers>[0]) => {
  const responseHeaders = new Headers(headers);
  responseHeaders.set('Cache-Control', 'no-store');
  return Response.json(data, { status, headers: responseHeaders });
};
const problem = (status: number, error: string) => json({ error }, status);

function pendingReply(pending: PendingTurn | undefined, id: string) {
  if (!pending) return;
  return pending.id === id
    ? pending.response.then((response) => response.clone())
    : problem(409, 'The previous turn is still processing. Try again shortly.');
}

async function saveLearningNotes(response: Response, persist?: () => Promise<boolean>) {
  if (response.ok && persist) {
    const saved = await persist();
    response.headers.set('X-Verba-Learning-Notes', saved ? 'saved' : 'pending');
  }
  return response;
}

function processTurn(state: { pendingTurn?: PendingTurn; persist?: () => Promise<boolean> }, id: string, work: () => Promise<Response>) {
  const response = Promise.resolve().then(work).then((result) => saveLearningNotes(result, state.persist))
    .finally(() => { state.pendingTurn = undefined; });
  state.pendingTurn = { id, response };
  return response.then((result) => result.clone());
}
const browserId = (request: Request) => request.headers.get('cookie')?.match(/(?:^|; )verba_lesson=([a-f0-9-]{36})(?:;|$)/i)?.[1];
const recap = ({ completed, helpByGoal }: Progress): Recap => ({ completed, helpByGoal });

const stripDelivery = (text: string) => text.replace(/\[(?:warmly|gently|encouraging)\]\s*/g, '').trim();
const toTutorReply = ({ english, korean, prompt }: SpokenReply): TutorReply => ({
  english: stripDelivery(english),
  korean: korean === null ? null : stripDelivery(korean),
  prompt: stripDelivery(prompt),
});

function pushTutorMessage(session: Pick<Session, 'messages'>, reply: SpokenReply) {
  session.messages.push({ id: randomUUID(), speaker: 'tutor', reply: toTutorReply(reply) });
}

function pushLearnerMessage(session: Pick<Session, 'messages'>, text: string, kind: 'speech' | 'text' | 'hint') {
  const trimmed = text.trim();
  if (!trimmed) return;
  session.messages.push({ id: randomUUID(), speaker: 'learner', text: trimmed, kind });
}

function snapshotMessages(messages: readonly ChatMessage[]): ChatMessage[] {
  return messages.map((message) =>
    message.speaker === 'tutor'
      ? { ...message, reply: { ...message.reply } }
      : { ...message },
  );
}

function cacheReply(session: Pick<Session, 'id' | 'audio'>, reply: SpokenReply) {
  const id = randomUUID();
  session.audio.set(id, { reply });
  // Keep the current reply and a few recent replies for replay and network retries.
  if (session.audio.size > 4) {
    const oldest = session.audio.keys().next().value;
    if (oldest) session.audio.delete(oldest);
  }
  return { reply: toTutorReply(reply), audioPath: prefix + '/' + session.id + '/audio/' + id };
}

function writeView(session: Pick<Session, 'id' | 'audio' | 'plan' | 'progress' | 'messages' | 'roomState' | 'room'>, reply: SpokenReply, roomTurn?: RoomTurn): SessionView {
  return {
    ...recap(session.progress),
    agenda: { title: session.plan.title, goals: session.plan.goals.map(({ id, title, practice }) => ({ id, title, practice })) },
    activeGoal: currentGoal(session.plan, session.progress)?.id ?? null,
    discussing: session.progress.discussing,
    roomState: roomSnapshot(session.roomState),
    toolMode: session.room.toolMode,
    roomCalls: roomTurn?.calls ?? [],
    ...(roomTurn?.queuedAvatar && { replyActionId: session.roomState.avatar?.action.id }),
    ...cacheReply(session, reply),
    messages: snapshotMessages(session.messages),
  };
}

function isUsableRecording(file: unknown): file is Blob {
  return file instanceof Blob && file.type === pcmAudioType &&
    file.size >= minPcmBytes && file.size <= maxPcmBytes && file.size % 2 === 0;
}

function draftContext(session: Session, challengeTurn?: string) {
  if (challengeTurn) {
    const latest = session.challenge?.latest;
    return latest?.status === 'active' && String(latest.turn) === challengeTurn ? `challenge:${challengeTurn}` : null;
  }
  if (session.challengeStart || session.challenge?.latest.status === 'active') return null;
  return `lesson:${currentGoal(session.plan, session.progress)?.id ?? 'discussion'}`;
}

function confirmedInput(session: Session, form: FormData, context: string | null, turnId: string) {
  const text = form.get('transcript');
  if (typeof text !== 'string' || !text.trim() || text.length > 1500) {
    return problem(400, 'Write a message between 1 and 1500 characters before sending.');
  }
  const draftId = form.get('draftId');
  if (draftId === null) return { input: text.trim(), spoken: false };
  const draft = typeof draftId === 'string' ? session.drafts.get(draftId) : undefined;
  if (!draft || !context || draft.context !== context || (draft.usedBy && draft.usedBy !== turnId)) {
    return problem(409, 'This recording is no longer active. Discard it and record again.');
  }
  return { input: text.trim(), spoken: text.trim() === draft.transcript, draft };
}

async function reviewRecording(request: Request, session: Session) {
  if (session.ended) return problem(409, 'This lesson has ended.');
  const form = await request.formData().catch(() => null);
  const id = form?.get('draftId');
  const challengeTurn = form?.get('turn');
  if (!form || typeof id !== 'string' || !token.test(id) ||
    (challengeTurn !== null && challengeTurn !== '1' && challengeTurn !== '2')) {
    return problem(400, 'This recording draft is invalid.');
  }
  const context = draftContext(session, challengeTurn ?? undefined);
  if (!context || (!challengeTurn && (form.get('goalId') || null) !== (currentGoal(session.plan, session.progress)?.id ?? null))) {
    return problem(409, 'The speaking prompt has changed. Record again.');
  }
  const cached = session.drafts.get(id);
  if (cached) return cached.context === context && !cached.usedBy
    ? json({ draftId: id, transcript: cached.transcript }) : problem(409, 'This recording is no longer active.');
  const pending = pendingReply(session.pendingTurn, id);
  if (pending) return pending;
  if (session.challenge?.pendingTurn || session.challengeStart) return problem(409, 'Wait for the current turn to finish.');
  const file = form.get('audio');
  if (!isUsableRecording(file)) return problem(415, 'This recording could not be used. Record again.');
  return processTurn(session, id, async () => {
    try {
      const transcript = (await session.room.transcribe(new Uint8Array(await file.arrayBuffer()))).trim().slice(0, 1500);
      if (session.ended || draftContext(session, challengeTurn ?? undefined) !== context) {
        return problem(409, 'The speaking prompt has changed. Record again.');
      }
      session.drafts.set(id, { transcript, context });
      if (session.drafts.size > 8) session.drafts.delete(session.drafts.keys().next().value!);
      return json({ draftId: id, transcript });
    } catch {
      return problem(502, 'Couldn’t transcribe that recording. Try again, or type your message.');
    }
  });
}

const endedChallenge: ChallengeView = { status: 'ended' };
const turnConflict = () => problem(409, 'This challenge turn is no longer active.');

function activeChallengeView(session: Session, turn: ChallengeTurn, reply: SpokenReply): ActiveChallengeView {
  return { status: 'active', turn, ...cacheReply(session, reply), messages: snapshotMessages(session.messages) };
}

function completeChallengeView(
  session: Session,
  results: [ChallengeTaskResult, ChallengeTaskResult],
  reply: SpokenReply,
): OpenChallengeView {
  return { status: 'complete', results, ...cacheReply(session, reply), messages: snapshotMessages(session.messages) };
}

async function startChallenge(session: Session) {
  if (session.challenge === null) return json(endedChallenge);
  if (session.challenge) return json(session.challenge.latest);
  if (currentGoal(session.plan, session.progress)) return problem(409, 'Finish the lesson to start the challenge.');
  if (session.pendingTurn) return problem(409, 'Wait for Jiwon to finish processing your turn.');
  session.challengeStart ??= (async () => {
    const goals = pickChallengeGoals(session.plan, session.progress);
    const scenario = await session.room.planChallenge(session.level, goals);
    if (session.ended || session.controller.signal.aborted || session.challenge === null) {
      throw new Error('Challenge closed during setup.');
    }
    const openingReply = challengeCueReply(scenario.cues[0], scenario.opening, 'warmly');
    pushTutorMessage(session, openingReply);
    const latest = activeChallengeView(session, 1, openingReply);
    const challenge: ChallengeSession = { goals, scenario, latest, turnResults: new Map() };
    session.challenge = challenge;
    return challenge;
  })().finally(() => {
    session.challengeStart = undefined;
    session.lastActivity = Date.now();
  });
  try {
    return json((await session.challengeStart).latest);
  } catch {
    if (session.ended || session.controller.signal.aborted || session.challenge === null) return turnConflict();
    return problem(502, 'Jiwon couldn’t prepare the challenge. Try starting it again.');
  }
}

async function submitChallengeTurn(request: Request, session: Session) {
  const form = await request.formData().catch(() => null);
  const id = form?.get('turnId');
  const submittedTurn = form?.get('turn');
  const kind = form?.get('kind');
  if (typeof id !== 'string' || !token.test(id) || (submittedTurn !== '1' && submittedTurn !== '2') ||
    (kind !== null && kind !== 'skip')) {
    return problem(400, 'The challenge turn is invalid.');
  }
  const challenge = session.challenge;
  if (!challenge || session.ended || session.controller.signal.aborted) return turnConflict();
  const cached = challenge.turnResults.get(id);
  if (cached) return json(cached);
  const pending = pendingReply(challenge.pendingTurn, id);
  if (pending) return pending;
  if (session.pendingTurn) return problem(409, 'Wait for the recording to finish processing.');
  const { latest } = challenge;
  if (latest.status !== 'active' || String(latest.turn) !== submittedTurn) {
    return json({ error: 'The challenge has moved on. The current turn is ready.', view: latest }, 409);
  }
  if (challenge.turnResults.size >= maxTurns) return problem(429, 'This challenge reached its turn limit.');
  if (kind === 'skip') {
    if (!latest.canSkip) return problem(400, 'Attempt this challenge prompt before moving on.');
    return storeChallengeResult(challenge, id, advanceChallenge(session, challenge, latest.turn, 'practice', null));
  }
  const file = form?.get('audio');
  const confirmed = form!.has('transcript') ? confirmedInput(session, form!, draftContext(session, submittedTurn), id) : null;
  if (confirmed instanceof Response) return confirmed;
  if (!confirmed && !isUsableRecording(file)) return problem(415, 'This recording could not be used. Try recording the same turn again.');

  return processTurn(challenge, id, async () => {
    const response = await assessChallengeTurn(session, challenge, id, confirmed?.input ?? file as Blob, latest, confirmed?.spoken ?? true);
    if (response.ok && confirmed && 'draft' in confirmed && confirmed.draft) confirmed.draft.usedBy = id;
    return response;
  });
}

function storeChallengeResult(challenge: ChallengeSession, id: string, view: OpenChallengeView) {
  challenge.latest = view;
  challenge.turnResults.set(id, view);
  return json(view);
}

function advanceChallenge(
  session: Session, challenge: ChallengeSession, turn: ChallengeTurn,
  outcome: ChallengeTaskResult['outcome'], quote: string | null,
) {
  const { title, example } = challenge.goals[turn - 1];
  const result = { title, outcome, quote, example };
  if (turn === 1) {
    challenge.firstResult = result;
    const reply = challengeCueReply(challenge.scenario.cues[1], 'Here’s the next prompt.', 'warmly');
    pushTutorMessage(session, reply);
    return activeChallengeView(session, 2, reply);
  }
  if (!challenge.firstResult) throw new Error('The first turn is missing.');
  const results: [ChallengeTaskResult, ChallengeTaskResult] = [challenge.firstResult, result];
  const reply = challengeSummary(results);
  pushTutorMessage(session, reply);
  return completeChallengeView(session, results, reply);
}

async function assessChallengeTurn(
  session: Session, challenge: ChallengeSession, id: string, file: Blob | string, latest: ActiveChallengeView, spoken = true,
) {
  const { turn } = latest;
  const goal = challenge.goals[turn - 1];
  const cue = challenge.scenario.cues[turn - 1];
  const stillOpen = () => !session.ended && !session.controller.signal.aborted && session.challenge === challenge;
  try {
    const bytes = typeof file === 'string' ? file : new Uint8Array(await file.arrayBuffer());
    if (!stillOpen()) return turnConflict();
    const { transcript, result } = await session.room.assessChallenge(bytes, { goal, cue, level: session.level });
    if (!stillOpen()) return turnConflict();
    const decision = decideChallengeAttempt(transcript, result);
    pushLearnerMessage(session, transcript, spoken ? 'speech' : 'text');
    const heard = transcript.trim() || null;
    if (!spoken) {
      const reply = challengeCueReply(cue, 'Thanks for the written practice. Now try saying your answer aloud.', 'gently');
      pushTutorMessage(session, reply);
      return storeChallengeResult(challenge, id, { ...activeChallengeView(session, turn, reply), canSkip: latest.canSkip, transcript: heard });
    }
    if (decision.kind === 'result' && decision.outcome === 'independent') {
      const view = advanceChallenge(session, challenge, turn, 'independent', decision.quote);
      return storeChallengeResult(challenge, id, { ...view, transcript: heard });
    }
    const lead = decision.kind === 'result' ? 'That answer didn’t meet this goal yet. Try this prompt again.'
      : decision.kind === 'question' ? 'Try what you remember, or tell me if you’re unsure.'
      : 'I didn’t catch that clearly. Try recording again.';
    const reply = challengeCueReply(cue, lead, 'gently');
    pushTutorMessage(session, reply);
    const view = activeChallengeView(session, turn, reply);
    return storeChallengeResult(challenge, id, {
      ...view, canSkip: decision.kind === 'result' || latest.canSkip, transcript: heard,
    });
  } catch (error) {
    if (!stillOpen()) return turnConflict();
    if (error instanceof InworldRealtimeError) console.warn('[Verba] Challenge turn failed. ' + error.message);
    return problem(502, 'The challenge turn couldn’t be processed. Retry it or record again.');
  } finally {
    session.lastActivity = Date.now();
  }
}

function streamReply(audio: ReplyAudio, voice: TutorVoice, signal: AbortSignal) {
  if (!audio.pcm) {
    const pcm: PcmReply = { chunks: [], readers: new Set(), done: false };
    audio.pcm = pcm;
    let bytes = 0;
    void voice(audio.reply, (chunk) => {
      bytes += chunk.byteLength;
      if (bytes > maxPcmBytes) throw new Error('Tutor audio is too long.');
      pcm.chunks.push(chunk);
      for (const reader of pcm.readers) reader.enqueue(chunk);
    }, signal).then(() => {
      pcm.done = true;
      for (const reader of pcm.readers) reader.close();
      pcm.readers.clear();
    }, (error: unknown) => {
      audio.pcm = undefined;
      for (const reader of pcm.readers) reader.error(error);
      pcm.readers.clear();
    });
  }

  const pcm = audio.pcm;
  let reader: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of pcm.chunks) controller.enqueue(chunk);
      if (pcm.done) controller.close();
      else pcm.readers.add(controller);
      reader = controller;
    },
    cancel() { pcm.readers.delete(reader); },
  });
  return new Response(body, { headers: { 'Content-Type': pcmAudioType, 'Cache-Control': 'no-store' } });
}

export function createLessonHandler(provider: RealtimeProvider | null, voice: TutorVoice | null,
  options: { accounts?: { authenticate(request: Request): Promise<string | null>; files: LearningFiles } | null } = {}) {
  const sessions = new Map<string, Session>();
  const planning = new Map<string, Promise<Session>>();
  const accounts = options.accounts;

  function attachLearningFile(session: Session) {
    // Track an acknowledged prefix rather than taking only the most recent messages.
    // A prolonged provider outage must not silently discard earlier unsaved turns.
    session.savedMessageCount ??= session.messages.length;
    let pending: Promise<boolean> | undefined;
    session.persist = () => {
      if (pending) return pending;
      const savedMessageCount = session.savedMessageCount!;
      const end = Math.min(session.messages.length, savedMessageCount + 8);
      if (end === savedMessageCount) return Promise.resolve(true);
      const context = structuredClone(memoryContext(session.level, session.plan, session.progress, session.messages.slice(savedMessageCount, end),
        session.challenge?.latest.status === 'complete' ? session.challenge.latest.results : undefined));
      pending = Promise.resolve().then(() => accounts!.files.update(session.owner, (previous) => session.room.remember(previous, context))).then((markdown) => {
        session.learningMemory = markdown;
        session.savedMessageCount = end;
        return end === session.messages.length;
      }).catch((error: unknown) => {
        // A notebook failure must not discard an already accepted reply or block the room.
        // Keep the previous file and retry the unsaved changes after the next accepted turn.
        const code = (error as NodeJS.ErrnoException | undefined)?.code;
        const detail = error instanceof InworldRealtimeError ? error.message
          : typeof code === 'string' && /^[A-Z0-9_]{1,32}$/.test(code) ? `File error ${code}.` : 'Learning file update failed.';
        console.warn('[Verba] Learning notes not saved. ' + detail);
        return false;
      }).finally(() => { pending = undefined; });
      return pending;
    };
  }

  async function handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (request.headers.get('sec-fetch-site') === 'cross-site' ||
      (request.headers.has('origin') && request.headers.get('origin') !== url.origin)) {
      return problem(403, 'Open the lesson from Verba.');
    }
    if (accounts === null) return problem(503, 'Google sign-in is not configured on this server yet.');
    let owner: string | null | undefined;
    try { owner = accounts ? await accounts.authenticate(request) : browserId(request); }
    catch {
      console.warn('[Verba] Account verification unavailable.');
      return problem(503, 'Your account could not be verified right now. Try again.');
    }
    if (accounts && !owner) return problem(401, 'Sign in with Google to continue.');
    if (url.pathname === '/api/account/learning' && request.method === 'GET') {
      if (!accounts || !owner) return problem(401, 'Sign in to read your learning notes.');
      try { return json({ markdown: await accounts.files.read(owner) }); }
      catch {
        console.warn('[Verba] Learning notes could not be loaded.');
        return problem(503, 'Your learning notes could not be loaded. Try again.');
      }
    }
    if (!provider) return problem(503, 'Live voice requires an Inworld API key on the lesson server.');
    if (!voice) return problem(503, 'Configure an ElevenLabs API key and Jiwon’s voice ID on the lesson server.');
    const now = Date.now();
    for (const [id, session] of sessions) {
      if (now - session.lastActivity <= (session.ended ? 60_000 : idleMs)) continue;
      session.controller.abort();
      sessions.delete(id);
    }

    const { pathname } = url;
    if (pathname === prefix && request.method === 'POST') {
      const body = await request.json().catch(() => null) as { level?: unknown; entryId?: unknown; tutorId?: unknown } | null;
      const level = levelIds.find((id) => id === body?.level);
      const entryId = body?.entryId;
      if (body?.tutorId !== koreanTutorId || !level || typeof entryId !== 'string' || !token.test(entryId)) {
        return problem(400, 'Choose a valid level for Jiwon.');
      }
      const existing = [...sessions.values()].find((candidate) =>
        owner && candidate.owner === owner && candidate.entryId === entryId);
      if (existing) return saveLearningNotes(json({ sessionId: existing.id, view: existing.latest }), existing.persist);
      const key = `${owner ?? ''}/${entryId}`;
      let pending = planning.get(key);
      if (!pending) {
        if (sessions.size + planning.size >= maxSessions) return problem(503, 'The practice room is busy. Try again shortly.');
        pending = (async () => {
          const controller = new AbortController();
          try {
            const room = provider.room(controller.signal);
            const learningMemory = accounts && owner ? await accounts.files.read(owner) : '';
            const plan = await room.plan(level, learningMemory);
            const start = {
              id: randomUUID(),
              plan,
              progress: newProgress(),
              roomState: emptyLessonRoom,
              audio: new Map<string, ReplyAudio>(),
              messages: [] as ChatMessage[],
              room,
            };
            const openingReply: SpokenReply = {
              delivery: 'warmly',
              english: plan.opening,
              korean: null,
              prompt: plan.goals[0].practice,
            };
            pushTutorMessage(start, openingReply);
            const session: Session = {
              ...start, owner: owner ?? randomUUID(), entryId, level, learningMemory,
              latest: writeView(start, openingReply),
              turnResults: new Map(), drafts: new Map(), ended: false, lastActivity: Date.now(), controller,
            };
            if (accounts) attachLearningFile(session);
            sessions.set(session.id, session);
            return session;
          } catch (error) {
            controller.abort();
            const detail = error instanceof InworldRealtimeError ? error.message : 'Unexpected lesson setup error.';
            console.warn('[Verba] Lesson setup failed. ' + detail);
            throw error;
          }
        })().finally(() => planning.delete(key));
        planning.set(key, pending);
      }

      try {
        const session = await pending;
        const cookie = `${cookieName}=${session.owner}; HttpOnly; SameSite=Strict; Path=/api/lesson${url.protocol === 'https:' ? '; Secure' : ''}`;
        return json({ sessionId: session.id, view: session.latest }, 201, accounts ? undefined : { 'Set-Cookie': cookie });
      } catch {
        return problem(502, 'Jiwon couldn’t prepare your speaking goals. Try starting the lesson again.');
      }
    }

    const match = pathname.match(/^\/api\/lesson\/sessions\/([a-f0-9-]{36})\/(turns|transcriptions|end|whiteboard\/(?:open|close)|audio\/([a-f0-9-]{36})|challenge\/(?:start|turns|end)|avatar\/action)$/i);
    const session = match && sessions.get(match[1]);
    if (!session || !owner || owner !== session.owner) {
      return problem(404, 'This lesson is unavailable. Return to the level picker to start again.');
    }
    session.lastActivity = now;
    if (match[2] === 'end' && request.method === 'POST') {
      session.ended = true;
      const response = await saveLearningNotes(json(recap(session.progress)), session.persist);
      session.persist = undefined;
      session.controller.abort();
      session.audio.clear();
      session.turnResults.clear();
      session.drafts.clear();
      session.messages.length = 0;
      delete session.latest.transcript;
      session.roomState = emptyLessonRoom;
      session.latest.roomState = roomSnapshot(emptyLessonRoom);
      session.challenge = null;
      return response;
    }
    if (session.ended) return problem(409, 'This lesson has ended.');

    if (match[3] && request.method === 'GET') {
      const audio = session.audio.get(match[3]);
      if (!audio) return problem(404, 'This reply is unavailable.');
      return streamReply(audio, voice, session.controller.signal);
    }

    if (request.method === 'POST') {
      switch (match[2]) {
        case 'transcriptions':
          return reviewRecording(request, session);
        case 'whiteboard/open':
        case 'whiteboard/close':
          if (session.pendingTurn) return problem(409, 'Wait for Jiwon to finish processing your turn.');
          session.roomState = setWhiteboardOpen(session.roomState, match[2] === 'whiteboard/open');
          session.latest = { ...session.latest, roomState: roomSnapshot(session.roomState) };
          return json(session.latest);
        case 'avatar/action': {
          const body = await request.json().catch(() => null);
          if (session.ended) return problem(409, 'This lesson has ended.');
          const avatar = session.roomState.avatar;
          if (!avatar || body?.id !== avatar.action.id) return problem(404, 'This avatar action is unavailable.');
          if (body.outcome !== 'completed' && body.outcome !== 'unavailable') return problem(400, 'Invalid avatar action outcome.');
          session.roomState = { ...session.roomState, avatar: acknowledgeAvatarAction(avatar, body.outcome) };
          session.latest = { ...session.latest, roomState: roomSnapshot(session.roomState) };
          return json(session.roomState.avatar);
        }
        case 'challenge/start':
          return startChallenge(session);
        case 'challenge/turns':
          return saveLearningNotes(await submitChallengeTurn(request, session), session.persist);
        case 'challenge/end':
          if (session.challenge === undefined && !session.challengeStart) return turnConflict();
          session.challenge = null;
          return json(endedChallenge);
      }
    }

    if (match[2] !== 'turns' || request.method !== 'POST') return problem(405, 'Use a supported lesson action.');
    const form = await request.formData().catch(() => null);
    const id = form?.get('turnId');
    const kind = form?.get('kind');
    const file: unknown = form?.get('audio');
    if (!form || typeof id !== 'string' || !token.test(id) || (kind !== 'speech' && kind !== 'hint' && kind !== 'resume')) {
      return problem(400, 'The turn is invalid. Try a new turn.');
    }
    if (session.ended) return problem(409, 'This lesson has ended.');
    const cached = session.turnResults.get(id);
    if (cached) return saveLearningNotes(json({ ...cached, roomState: roomSnapshot(session.roomState) }), session.persist);
    const pending = pendingReply(session.pendingTurn, id);
    if (pending) return pending;
    if (session.challengeStart || session.challenge?.latest.status === 'active') {
      return problem(409, 'Return to the lesson before talking with Jiwon.');
    }
    const goal = currentGoal(session.plan, session.progress);
    if (form.get('goalId') !== (goal?.id ?? null) || (!goal && kind !== 'speech')) {
      return json({ error: 'The lesson has moved on. The current goal is ready.', view: session.latest }, 409);
    }
    if (session.turnResults.size >= maxTurns) return problem(429, 'This lesson reached its turn limit. Start a new lesson to keep practising.');
    const confirmed = kind === 'speech' && form.has('transcript') ? confirmedInput(session, form, draftContext(session), id) : null;
    if (confirmed instanceof Response) return confirmed;
    if (kind === 'speech' && !confirmed && !isUsableRecording(file)) {
      return problem(415, 'This recording could not be used. Hold the button while you speak, then try again.');
    }

    return processTurn(session, id, async () => {
      try {
        let turn: LessonTurn;
        let roomTurn: RoomTurn | undefined;
        if (kind === 'speech' && (confirmed || file instanceof Blob)) {
          const bytes = confirmed?.input ?? new Uint8Array(await (file as Blob).arrayBuffer());
          const context = {
            goal: goal ?? null,
            level: session.level,
            previousReply: session.latest.reply,
            priorHelp: goal && session.progress.helpByGoal[goal.id],
            discussing: session.progress.discussing || !goal,
            recentDialogue: session.messages.slice(-6),
            learningMemory: session.learningMemory,
          };
          roomTurn = createRoomTurn(session.roomState, goal ?? null, () => session.roomState.avatar);
          const { transcript, result } = await session.room.evaluate(bytes, context, roomTurn);
          const written = confirmed && !confirmed.spoken && result?.verdict === 'demonstrated';
          const assessment = written
            ? { ...result, verdict: 'retry' as const, evidence: null, english: 'That works in writing. Now try saying your answer aloud.', korean: null, gaveExample: false }
            : roomTurn.changedBoard && result?.verdict === 'demonstrated'
            ? { ...result, verdict: 'discussion' as const, evidence: null }
            : result;
          turn = { id, goal: goal?.id ?? null, kind, transcript, result: assessment };
        } else if (goal && kind !== 'speech') {
          turn = { id, goal: goal.id, kind };
        } else {
          return problem(400, 'The turn is invalid. Try a new turn.');
        }
        if (session.ended || session.controller.signal.aborted) return problem(409, 'This lesson has ended.');
        const boardHelp = goal && turn.kind === 'speech' && roomTurn?.showedExample(turn.result?.evidence ?? null);
        const priorProgress = boardHelp ? {
          ...session.progress,
          recallRequired: true,
          helpByGoal: { ...session.progress.helpByGoal, [goal.id]: 'Practised with a whiteboard example.' },
        } : session.progress;
        const { progress, reply } = applyTurn(session.plan, priorProgress, turn);
        const roomState = roomTurn?.state ?? session.roomState;
        session.roomState = priorProgress.recallRequired && !progress.recallRequired ? setWhiteboardOpen(roomState, false) : roomState;
        session.progress = progress;
        if (turn.kind === 'hint') {
          pushLearnerMessage(session, 'Asked for a hint', 'hint');
        } else if (turn.kind === 'speech') {
          pushLearnerMessage(session, turn.transcript, confirmed && !confirmed.spoken ? 'text' : 'speech');
        }
        pushTutorMessage(session, reply);
        session.latest = writeView(session, reply, roomTurn);
        if (turn.kind === 'speech') session.latest.transcript = turn.transcript.trim() || null;
        session.turnResults.set(id, session.latest);
        if (confirmed && 'draft' in confirmed && confirmed.draft) confirmed.draft.usedBy = id;
        return json(session.latest);
      } catch (error) {
        if (session.ended) return problem(409, 'This lesson has ended.');
        if (error instanceof InworldRealtimeError) console.warn('[Verba] Speaking turn failed. ' + error.message);
        return problem(502, 'The turn couldn’t be processed. Retry it or record again.');
      } finally {
        session.lastActivity = Date.now();
      }
    });
  }
  const requestHandler = async (request: Request): Promise<Response> => {
    try { return await handle(request); }
    catch {
      console.warn('[Verba] Unexpected lesson request failure.');
      return problem(503, 'The lesson request could not be completed. Try again.');
    }
  };
  return Object.assign(requestHandler, {
    // One active room per account in the cloud adapter; existing local multi-room behavior remains unchanged.
    snapshot(owner: string): LessonSnapshot | null {
      const session = [...sessions.values()].reverse().find((candidate) => candidate.owner === owner);
      if (!session || session.ended) return null;
      const { persist, room, controller, pendingTurn, challengeStart, challenge, turnResults, drafts, audio, ...data } = session;
      if (pendingTurn || challengeStart || challenge?.pendingTurn) throw new Error('Cannot snapshot an in-flight lesson.');
      let storedChallenge: PackedChallenge | null | undefined;
      if (challenge) {
        const { pendingTurn: _pending, turnResults: results, ...details } = challenge;
        storedChallenge = { ...details, turnResults: [...results].map(([id, view]) => [id, packView(view)]) };
      } else storedChallenge = challenge;
      return structuredClone({ ...data, version: 1 as const, toolMode: room.toolMode, challenge: storedChallenge,
        turnResults: [...turnResults].map(([id, view]) => [id, packView(view)] as [string, PackedView<SessionView>]), drafts: [...drafts],
        audio: [...audio].map(([id, sound]) => [id, sound.reply] as [string, SpokenReply]) });
    },
    restore(snapshot: LessonSnapshot, owner: string) {
      if (!provider || snapshot.version !== 1 || snapshot.owner !== owner || snapshot.ended) throw new Error('Invalid saved lesson.');
      if (Date.now() - snapshot.lastActivity > idleMs) return;
      const { version, toolMode, challenge, turnResults, drafts, audio, ...data } = structuredClone(snapshot);
      const controller = new AbortController();
      const room = provider.room(controller.signal, toolMode);
      let restoredChallenge: ChallengeSession | null | undefined;
      if (challenge) {
        const { turnResults: results, ...details } = challenge;
        restoredChallenge = { ...details, turnResults: new Map(results.map(([id, view]) => [id, unpackView<OpenChallengeView>(view, data.messages)])) };
      } else restoredChallenge = challenge;
      const session: Session = { ...data, controller, room, challenge: restoredChallenge,
        turnResults: new Map(turnResults.map(([id, view]) => [id, unpackView<SessionView>(view, data.messages)])), drafts: new Map(drafts),
        audio: new Map(audio.map(([id, reply]) => [id, { reply }])) };
      if (accounts) attachLearningFile(session);
      sessions.set(session.id, session);
    },
    dispose() {
      for (const session of sessions.values()) session.controller.abort();
      sessions.clear();
    },
  });
}
