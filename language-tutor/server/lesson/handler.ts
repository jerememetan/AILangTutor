import { randomUUID } from 'node:crypto';
import { koreanTutorId, levelIds, maxPcmBytes, minPcmBytes, pcmAudioType } from '../../src/lesson/lesson-contract.ts';
import type {
  ChallengeTaskResult, ChallengeTurn, ChallengeView, ChatMessage, LevelId, Recap, SessionView, TutorReply,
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
type ChallengeSession = {
  goals: ChallengeGoals;
  scenario: ChallengeScenario;
  latest: OpenChallengeView;
  firstResult?: ChallengeTaskResult;
  turnResults: Map<string, OpenChallengeView>;
  pendingTurn?: PendingTurn;
};
type Session = {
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
  audio: Map<string, ReplyAudio>;
  pendingTurn?: PendingTurn;
  ended: boolean;
  lastActivity: number;
  controller: AbortController;
  room: RealtimeRoom;
  challenge?: ChallengeSession | null;
  challengeStart?: Promise<ChallengeSession>;
};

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

function processTurn(state: { pendingTurn?: PendingTurn }, id: string, work: () => Promise<Response>) {
  const response = Promise.resolve().then(work).finally(() => { state.pendingTurn = undefined; });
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

function pushLearnerMessage(session: Pick<Session, 'messages'>, text: string, kind: 'speech' | 'hint') {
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
  if (!isUsableRecording(file)) return problem(415, 'This recording could not be used. Try recording the same turn again.');

  return processTurn(challenge, id, () => assessChallengeTurn(session, challenge, id, file, latest));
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
  session: Session, challenge: ChallengeSession, id: string, file: Blob, latest: ActiveChallengeView,
) {
  const { turn } = latest;
  const goal = challenge.goals[turn - 1];
  const cue = challenge.scenario.cues[turn - 1];
  const stillOpen = () => !session.ended && !session.controller.signal.aborted && session.challenge === challenge;
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (!stillOpen()) return turnConflict();
    const { transcript, result } = await session.room.assessChallenge(bytes, { goal, cue, level: session.level });
    if (!stillOpen()) return turnConflict();
    const decision = decideChallengeAttempt(transcript, result);
    pushLearnerMessage(session, transcript, 'speech');
    const heard = transcript.trim() || null;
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

export function createLessonHandler(provider: RealtimeProvider | null, voice: TutorVoice | null) {
  const sessions = new Map<string, Session>();
  const planning = new Map<string, Promise<Session>>();

  return async function handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (request.headers.get('sec-fetch-site') === 'cross-site' ||
      (request.headers.has('origin') && request.headers.get('origin') !== url.origin)) {
      return problem(403, 'Open the lesson from Verba.');
    }
    if (!provider) return problem(503, 'Live voice requires an Inworld API key on the lesson server.');
    if (!voice) return problem(503, 'Configure an ElevenLabs API key and Jiwon’s voice ID on the lesson server.');
    const now = Date.now();
    for (const [id, session] of sessions) {
      if (now - session.lastActivity <= (session.ended ? 60_000 : idleMs)) continue;
      session.controller.abort();
      sessions.delete(id);
    }

    const owner = browserId(request);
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
      if (existing) return json({ sessionId: existing.id, view: existing.latest });
      const key = `${owner ?? ''}/${entryId}`;
      let pending = planning.get(key);
      if (!pending) {
        if (sessions.size + planning.size >= maxSessions) return problem(503, 'The practice room is busy. Try again shortly.');
        pending = (async () => {
          const controller = new AbortController();
          try {
            const room = provider.room(controller.signal);
            const plan = await room.plan(level);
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
              ...start, owner: owner ?? randomUUID(), entryId, level,
              latest: writeView(start, openingReply),
              turnResults: new Map(), ended: false, lastActivity: Date.now(), controller,
            };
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
        return json({ sessionId: session.id, view: session.latest }, 201, { 'Set-Cookie': cookie });
      } catch {
        return problem(502, 'Jiwon couldn’t prepare your speaking goals. Try starting the lesson again.');
      }
    }

    const match = pathname.match(/^\/api\/lesson\/sessions\/([a-f0-9-]{36})\/(turns|end|whiteboard\/(?:open|close)|audio\/([a-f0-9-]{36})|challenge\/(?:start|turns|end)|avatar\/action)$/i);
    const session = match && sessions.get(match[1]);
    if (!session || !owner || owner !== session.owner) {
      return problem(404, 'This lesson is unavailable. Return to the level picker to start again.');
    }
    session.lastActivity = now;
    if (match[2] === 'end' && request.method === 'POST') {
      session.ended = true;
      session.controller.abort();
      session.audio.clear();
      session.turnResults.clear();
      session.messages.length = 0;
      delete session.latest.transcript;
      session.roomState = emptyLessonRoom;
      session.latest.roomState = roomSnapshot(emptyLessonRoom);
      session.challenge = null;
      return json(recap(session.progress));
    }
    if (session.ended) return problem(409, 'This lesson has ended.');

    if (match[3] && request.method === 'GET') {
      const audio = session.audio.get(match[3]);
      if (!audio) return problem(404, 'This reply is unavailable.');
      return streamReply(audio, voice, session.controller.signal);
    }

    if (request.method === 'POST') {
      switch (match[2]) {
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
          return submitChallengeTurn(request, session);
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
    if (cached) return json({ ...cached, roomState: roomSnapshot(session.roomState) });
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
    if (kind === 'speech' && !isUsableRecording(file)) {
      return problem(415, 'This recording could not be used. Hold the button while you speak, then try again.');
    }

    return processTurn(session, id, async () => {
      try {
        let turn: LessonTurn;
        let roomTurn: RoomTurn | undefined;
        if (kind === 'speech' && file instanceof Blob) {
          const bytes = new Uint8Array(await file.arrayBuffer());
          const context = {
            goal: goal ?? null,
            level: session.level,
            previousReply: session.latest.reply,
            priorHelp: goal && session.progress.helpByGoal[goal.id],
            discussing: session.progress.discussing || !goal,
            recentDialogue: session.messages.slice(-6),
          };
          roomTurn = createRoomTurn(session.roomState, goal ?? null, () => session.roomState.avatar);
          const { transcript, result } = await session.room.evaluate(bytes, context, roomTurn);
          const assessment = roomTurn.changedBoard && result?.verdict === 'demonstrated'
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
          pushLearnerMessage(session, turn.transcript, 'speech');
        }
        pushTutorMessage(session, reply);
        session.latest = writeView(session, reply, roomTurn);
        if (turn.kind === 'speech') session.latest.transcript = turn.transcript.trim() || null;
        session.turnResults.set(id, session.latest);
        return json(session.latest);
      } catch (error) {
        if (session.ended) return problem(409, 'This lesson has ended.');
        if (error instanceof InworldRealtimeError) console.warn('[Verba] Speaking turn failed. ' + error.message);
        return problem(502, 'The turn couldn’t be processed. Retry it or record again.');
      } finally {
        session.lastActivity = Date.now();
      }
    });
  };
}
