import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import viteConfig from '../../vite.config.ts';
import { minPcmBytes, pcmAudioType, pcmSampleRate } from '../../src/lesson/lesson-contract.ts';
import type {
  ChallengeTurn, ChallengeView, ChatMessage, GoalId, LevelId, OpenLesson, Recap, SessionView,
} from '../../src/lesson/lesson-contract.ts';
import type { ChallengeScenario } from './challenge.ts';
import { createElevenLabsVoice } from './elevenLabsVoice.ts';
import type { TutorVoice } from './elevenLabsVoice.ts';
import { createLessonHandler } from './handler.ts';
import type { LessonSnapshot } from './handler.ts';
import { createCloudLessonHandler, createSupabaseRoomStore } from './cloudRooms.ts';
import type { CloudRoomStore } from './cloudRooms.ts';
import { createVercelApi } from '../../api/verba.ts';
import { createRealtimeProvider } from './inworldRealtime.ts';
import type { RealtimeProvider, RealtimeRoom } from './inworldRealtime.ts';
import { readLessonPlan } from './lessonPlan.ts';
import type { Assessment } from './session.ts';

const base = 'http://localhost/api/lesson/sessions';
const clips = {
  greeting: '안녕하십니까',
  name: '제 이름은 제레미예요',
  question: '성함이 어떻게 되세요?',
  help: 'How do I say hello politely?',
  badQuote: 'Hello',
};

const modelGoals = [
  { title: 'Open with a Korean greeting', practice: 'Greet Jiwon as you would on the first day of class.', criterion: 'Use a polite Korean greeting.', hint: 'Think of a phrase for saying hello.', example: clips.greeting },
  { title: 'Introduce yourself by name', practice: 'Say your name in Korean to a classmate you just met.', criterion: 'Give your name in a Korean sentence.', hint: 'Use the pattern for introducing yourself.', example: clips.name },
  { title: 'Ask a new classmate their name', practice: 'Ask Jiwon what her name is.', criterion: 'Ask your conversation partner for their name in Korean.', hint: 'Turn the Korean word for name into a polite question.', example: clips.question },
  { title: 'Add a personal detail', practice: 'Tell Jiwon where you are from as part of your introduction.', criterion: 'State where you are from in Korean.', hint: 'Use a place name with the expression for coming from somewhere.', example: '저는 싱가포르에서 왔어요.' },
  { title: 'React to a shared interest', practice: 'Jiwon likes music. Ask her a follow-up about it.', criterion: 'Ask a relevant follow-up question in Korean.', hint: 'Ask what kind of music she likes.', example: '어떤 음악을 좋아하세요?' },
  { title: 'Change register for a professor', practice: 'Introduce yourself to a professor you are meeting for the first time.', criterion: 'Introduce yourself using formal Korean endings.', hint: 'Think of the more formal sentence ending.', example: '저는 제레미입니다.' },
];

function modelAgenda(level: LevelId) {
  const order = level === 'comfortable' ? [3, 2, 4, 5] : level === 'basic' ? [0, 1, 2] : [0, 1];
  return {
    title: level === 'comfortable' ? 'Making a first impression' : 'Meeting a classmate',
    opening: level === 'beginner' ? 'Hi! If you’re new to Korean, you can ask me in English.' : 'Hi! Imagine it’s your first day of class.',
    goals: order.map((index) => modelGoals[index]),
  };
}

function transcriptAudio(text: string) {
  const bytes = new Uint8Array(minPcmBytes);
  bytes.set(new TextEncoder().encode(text));
  return new Blob([bytes], { type: pcmAudioType });
}
const demonstrated = (evidence: string): Assessment => ({
  verdict: 'demonstrated', evidence, english: 'Good practice.', korean: null, gaveExample: false,
});
const scenario: ChallengeScenario = {
  opening: 'You just arrived at exchange orientation.',
  cues: [
    { english: 'Greet your new exchange buddy.', korean: null },
    { english: 'Tell me your name.', korean: '이름이 뭐예요?' },
  ],
};
const lessonRoom: RealtimeRoom = {
  toolMode: 'native',
  async remember(previous, context) { return previous + '\n' + JSON.stringify(context); },
  async transcribe(audio) { return new TextDecoder().decode(audio).replace(/\0+$/, '').trim(); },
  async plan(level) { return readLessonPlan(JSON.stringify(modelAgenda(level)), level); },
  async planChallenge() { return scenario; },
  async assessChallenge(audio) {
    const transcript = typeof audio === 'string' ? audio : new TextDecoder().decode(audio).replace(/\0+$/, '').trim();
    if (!transcript) return { transcript, result: null };
    if (transcript === clips.help) return { transcript, result: { verdict: 'question', evidence: null } };
    if (transcript === "I don't know") return { transcript, result: { verdict: 'practice', evidence: null } };
    if (transcript === clips.badQuote) {
      return { transcript, result: { verdict: 'demonstrated', evidence: clips.greeting } };
    }
    return { transcript, result: { verdict: 'demonstrated', evidence: transcript } };
  },
  async evaluate(audio) {
    const transcript = typeof audio === 'string' ? audio : new TextDecoder().decode(audio).replace(/\0+$/, '').trim();
    if (!transcript) return { transcript, result: null };
    if (transcript === clips.help) {
      return {
        transcript,
        result: { verdict: 'side-question', evidence: null, english: 'Here’s a polite greeting.', korean: '안녕하세요.', gaveExample: true },
      };
    }
    return { transcript, result: demonstrated(transcript === clips.badQuote ? clips.greeting : transcript) };
  },
};

const fixtureVoice: TutorVoice = async (_reply, emit) => { emit(new Uint8Array([1, 2, 3, 4])); };

function fixtureProvider(overrides: (signal: AbortSignal) => Partial<RealtimeRoom> = () => ({})): RealtimeProvider {
  return { room: (signal) => ({ ...lessonRoom, ...overrides(signal) }) };
}

function entryRequest(level: LevelId, entryId = randomUUID(), priorCookie = '') {
  return new Request(base, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: priorCookie },
    body: JSON.stringify({ tutorId: 'vita', level, entryId }),
  });
}

test('the Vite proxy preserves the browser host for the lesson origin check', async () => {
  for (const config of [viteConfig.server, viteConfig.preview]) {
    const proxy = config?.proxy?.['/api/lesson'];
    assert.ok(proxy && typeof proxy === 'object');
    assert.equal(proxy.changeOrigin, false);
  }

  const handler = createLessonHandler(fixtureProvider(), fixtureVoice);
  const browserOrigin = 'http://localhost:5173';
  function open(host: string, site: string) {
    const headers = new Headers({ Origin: browserOrigin, 'Sec-Fetch-Site': site, 'Content-Type': 'application/json' });
    return handler(new Request(host + '/api/lesson/sessions', {
      method: 'POST', headers,
      body: JSON.stringify({ tutorId: 'vita', level: 'beginner', entryId: randomUUID() }),
    }));
  }
  assert.equal((await open(browserOrigin, 'same-origin')).status, 201);
  assert.equal((await open('http://127.0.0.1:8787', 'same-origin')).status, 403);
  assert.equal((await open(browserOrigin, 'cross-site')).status, 403);
});

async function enter(handler: ReturnType<typeof createLessonHandler>, level: LevelId = 'beginner', entryId = randomUUID(), priorCookie = '') {
  const response = await handler(entryRequest(level, entryId, priorCookie));
  assert.ok(response.ok);
  const cookie = response.headers.get('set-cookie')?.split(';')[0] ?? priorCookie;
  assert.ok(cookie);
  const { sessionId, view } = await response.json() as OpenLesson;
  return { cookie, sessionId, view };
}

function turn(session: Awaited<ReturnType<typeof enter>>, goal: GoalId | null, answer?: string, id = randomUUID(), clip?: Blob) {
  const body = new FormData();
  body.set('turnId', id);
  if (goal) body.set('goalId', goal);
  body.set('kind', answer === undefined ? 'hint' : 'speech');
  if (answer !== undefined) body.set('audio', clip ?? transcriptAudio(answer), 'answer');
  return new Request(`${base}/${session.sessionId}/turns`, {
    method: 'POST', headers: { Cookie: session.cookie }, body,
  });
}

type TestSession = Awaited<ReturnType<typeof enter>>;
type TestHandler = ReturnType<typeof createLessonHandler>;

test('signed-in learners read their own Markdown and Jiwon reads and updates it during lessons', async () => {
  const alice = randomUUID(), bob = randomUUID();
  const notes = new Map([[alice, '# Korean\nStill practising polite greetings.']]);
  let planningMemory = '';
  const accounts = {
    authenticate: async (request: Request) => request.headers.get('authorization')?.replace('Bearer ', '') ?? null,
    files: {
      read: async (id: string) => notes.get(id) ?? '',
      update: async (id: string, edit: (text: string) => Promise<string>) => { const next = await edit(notes.get(id) ?? ''); notes.set(id, next); return next; },
    },
  };
  const handler = createLessonHandler(fixtureProvider(() => ({
    async plan(level, memory) { planningMemory = memory ?? ''; return lessonRoom.plan(level); },
  })), fixtureVoice, { accounts });
  const signed = (request: Request, id = alice) => { const headers = new Headers(request.headers); headers.set('Authorization', 'Bearer ' + id); return new Request(request, { headers }); };
  assert.equal((await handler(entryRequest('beginner'))).status, 401);
  const opened = await handler(signed(entryRequest('beginner')));
  assert.equal(opened.status, 201);
  const session = { cookie: '', ...await opened.json() };
  assert.match(planningMemory, /polite greetings/);
  assert.equal((await handler(signed(turn(session, 'goal-1', clips.greeting)))).status, 200);
  assert.match(notes.get(alice)!, /안녕하십니까/);
  const overview = await handler(signed(new Request('http://localhost/api/account/learning')));
  assert.equal((await overview.json()).markdown, notes.get(alice));
  const foreign = await handler(signed(new Request('http://localhost/api/account/learning'), bob));
  assert.equal((await foreign.json()).markdown, '');
  assert.equal((await handler(signed(new Request(`${base}/${session.sessionId}/end`, { method: 'POST' }), bob))).status, 404);
});

test('cloud requests restore the active agenda, transcript drafts, audio, and idempotency across cold starts', async () => {
  const alice = randomUUID(), bob = randomUUID();
  const snapshots = new Map<string, LessonSnapshot>(), leases = new Map<string, string>(), notes = new Map<string, string>();
  const roomStore: CloudRoomStore = {
    async acquire(owner, lease) {
      if (leases.has(owner)) return { acquired: false };
      leases.set(owner, lease);
      const state = snapshots.get(owner);
      return { acquired: true, state: state ? JSON.parse(JSON.stringify(state)) : null };
    },
    async read(owner) { return snapshots.get(owner) ?? null; },
    async finish(owner, lease, state) {
      if (leases.get(owner) !== lease) return false;
      if (state) snapshots.set(owner, JSON.parse(JSON.stringify(state)));
      else snapshots.delete(owner);
      leases.delete(owner);
      return true;
    },
    async release(owner, lease) { if (leases.get(owner) === lease) leases.delete(owner); },
  };
  let evaluations = 0, plans = 0, saveFails = true;
  const restoredModes: unknown[] = [], controllers: AbortSignal[] = [];
  const provider: RealtimeProvider = { room(signal, mode) {
    restoredModes.push(mode); controllers.push(signal);
    return { ...lessonRoom, toolMode: 'restricted', async plan(level) { plans++; return lessonRoom.plan(level); },
      async evaluate(audio, context) { evaluations++; return lessonRoom.evaluate(audio, context); } };
  } };
  const options = {
    authenticate: async (request: Request) => request.headers.get('authorization')?.replace('Bearer ', '') ?? null,
    allowUser: (id: string) => [alice, bob].includes(id), rooms: roomStore,
    files: { read: async (id: string) => notes.get(id) ?? '', async update(id: string, edit: (text: string) => Promise<string>) {
      if (saveFails) throw new Error('temporary cloud storage outage');
      const next = await edit(notes.get(id) ?? ''); notes.set(id, next); return next;
    } },
  };
  // Construct an entirely new handler for every request, like independent function instances.
  function request(input: Request, id = alice) {
    const headers = new Headers(input.headers); headers.set('Authorization', 'Bearer ' + id);
    return createCloudLessonHandler(provider, fixtureVoice, options)(new Request(input, { headers }));
  }
  const entryId = randomUUID();
  const opened = await request(entryRequest('beginner', entryId));
  assert.equal(opened.status, 201);
  const session = { cookie: '', ...await opened.json() as OpenLesson };
  assert.equal(plans, 1);
  assert.equal((await request(entryRequest('beginner', entryId))).status, 200);
  assert.equal(plans, 1);
  assert.equal((await request(new Request('http://localhost' + session.view.audioPath), bob)).status, 404);
  const audio = await request(new Request('http://localhost' + session.view.audioPath));
  assert.deepEqual(new Uint8Array(await audio.arrayBuffer()), new Uint8Array([1, 2, 3, 4]));

  const draftId = randomUUID(), draft = new FormData();
  draft.set('draftId', draftId); draft.set('goalId', 'goal-1'); draft.set('audio', transcriptAudio(clips.greeting));
  const draftResponse = await request(new Request(`${base}/${session.sessionId}/transcriptions`, { method: 'POST', body: draft }));
  assert.equal(draftResponse.status, 200);
  const transcript = (await draftResponse.json()).transcript;
  assert.equal(transcript, clips.greeting);
  const turnId = randomUUID();
  function confirmed(id = turnId) {
    const body = new FormData(); body.set('kind', 'speech'); body.set('goalId', 'goal-1'); body.set('turnId', id);
    body.set('draftId', draftId); body.set('transcript', transcript);
    return new Request(`${base}/${session.sessionId}/turns`, { method: 'POST', body });
  }
  const accepted = await request(confirmed());
  assert.equal(accepted.status, 200);
  assert.equal(accepted.headers.get('X-Verba-Learning-Notes'), 'pending');
  assert.equal((await accepted.json()).activeGoal, 'goal-2');
  assert.equal(evaluations, 1);
  assert.equal(snapshots.get(alice)?.savedMessageCount, 1);
  saveFails = false;
  const retry = await request(confirmed());
  assert.equal(retry.status, 200);
  assert.equal(retry.headers.get('X-Verba-Learning-Notes'), 'saved');
  assert.equal(evaluations, 1);
  assert.match(notes.get(alice)!, /greeting/i);
  assert.ok(restoredModes.includes('restricted'));
  assert.ok(controllers.every((signal) => signal.aborted));
  assert.equal((await request(confirmed(randomUUID()), bob)).status, 404);
  leases.set(alice, randomUUID());
  assert.equal((await request(confirmed())).status, 409);
  leases.delete(alice);
  assert.equal((await request(new Request(`${base}/${session.sessionId}/end`, { method: 'POST' }))).status, 200);
  assert.equal(snapshots.has(alice), false);
  assert.equal((await request(confirmed())).status, 404);
});

test('Vercel exposes only public Auth configuration and fails closed without an invited-user list', async () => {
  const api = createVercelApi({ SUPABASE_URL: 'https://project.supabase.co', SUPABASE_PUBLISHABLE_KEY: 'publishable', SUPABASE_SECRET_KEY: 'sb_secret_private' });
  const config = await api(new Request('https://verba.test/api/verba?route=account/config'));
  assert.deepEqual(await config.json(), { enabled: true, url: 'https://project.supabase.co', publishableKey: 'publishable' });
  const lesson = await api(new Request('https://verba.test/api/verba?route=lesson/sessions', { method: 'POST', body: '{}' }));
  assert.equal(lesson.status, 503);
  assert.equal((await api(new Request('https://verba.test/api/verba?route=../secret'))).status, 404);
});

test('a serialized lesson preserves challenge progress and avatar and whiteboard state across restoration', async () => {
  const owner = randomUUID();
  const accounts = { authenticate: async () => owner, files: { read: async () => '', update: async (_id: string, edit: (text: string) => Promise<string>) => edit('') } };
  const provider = fixtureProvider(() => ({ async evaluate(audio, context, tools) {
    const transcript = typeof audio === 'string' ? audio : new TextDecoder().decode(audio).replace(/\0+$/, '').trim();
    if (transcript === 'Show the board') {
      tools?.execute('write_whiteboard', JSON.stringify({ markdown: '# Notes\nLearning Hangul', modelsActiveGoal: false }));
      tools?.execute('play_avatar_action', JSON.stringify({ action: 'wave' }));
      return { transcript, result: { verdict: 'discussion', evidence: null, english: 'Here are the notes.', korean: null, gaveExample: false } };
    }
    return lessonRoom.evaluate(audio, context, tools);
  } }));
  let handler = createLessonHandler(provider, fixtureVoice, { accounts });
  const session = { cookie: '', ...await (await handler(entryRequest('beginner'))).json() as OpenLesson };
  const reset = () => {
    const state = JSON.parse(JSON.stringify(handler.snapshot(owner))) as LessonSnapshot;
    handler.dispose(); handler = createLessonHandler(provider, fixtureVoice, { accounts });
    handler.restore(state, owner);
  };
  const board = await (await handler(turn(session, 'goal-1', 'Show the board'))).json() as SessionView;
  assert.equal(board.roomState.whiteboard.notes?.markdown, '# Notes\nLearning Hangul');
  assert.ok(board.roomState.avatar?.action.id);
  reset();
  const acknowledgement = await handler(new Request(`${base}/${session.sessionId}/avatar/action`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: board.roomState.avatar!.action.id, outcome: 'completed' }),
  }));
  assert.equal(acknowledgement.status, 200);
  reset();
  const first = await (await handler(turn(session, 'goal-1', clips.greeting))).json() as SessionView;
  assert.equal(first.activeGoal, 'goal-2');
  assert.equal(first.roomState.whiteboard.notes?.markdown, '# Notes\nLearning Hangul');
  reset();
  const second = await (await handler(turn(session, 'goal-2', clips.name))).json() as SessionView;
  assert.equal(second.activeGoal, null);
  reset();
  assert.equal((await handler(new Request(`${base}/${session.sessionId}/challenge/start`, { method: 'POST' }))).status, 200);
  reset();
  function challenge(turnNumber: string, answer: string, turnId = randomUUID()) {
    const body = new FormData(); body.set('turnId', turnId); body.set('turn', turnNumber); body.set('audio', transcriptAudio(answer));
    return new Request(`${base}/${session.sessionId}/challenge/turns`, { method: 'POST', body });
  }
  const id = randomUUID();
  const challengeFirst = await (await handler(challenge('1', clips.greeting, id))).json();
  assert.equal(challengeFirst.turn, 2);
  reset();
  assert.equal((await (await handler(challenge('1', clips.greeting, id))).json()).turn, 2);
  const complete = await (await handler(challenge('2', clips.name))).json();
  assert.equal(complete.status, 'complete');
  assert.equal(complete.results.length, 2);
  handler.dispose();
});

test('cloud room store uses the private RPCs and carries a lease token when committing', async () => {
  const calls: { name: string; body: unknown }[] = [], owner = randomUUID(), lease = randomUUID();
  const store = createSupabaseRoomStore({ url: 'https://project.supabase.co', publishableKey: 'publishable' }, 'sb_secret_test', async (url, init) => {
    assert.equal(new Headers(init?.headers).get('apikey'), 'sb_secret_test');
    const name = new URL(String(url)).pathname.split('/').pop()!;
    calls.push({ name, body: JSON.parse(String(init?.body)) });
    return Response.json(name === 'verba_acquire_room' ? { acquired: true, state: null } : name === 'verba_finish_room' ? true : null);
  });
  assert.deepEqual(await store.acquire(owner, lease), { acquired: true, state: null });
  assert.equal(await store.finish(owner, lease, null), true);
  assert.deepEqual(calls, [
    { name: 'verba_acquire_room', body: { p_owner: owner, p_lease: lease } },
    { name: 'verba_finish_room', body: { p_owner: owner, p_lease: lease, p_state: null } },
  ]);
});

test('authentication outages and notebook read failures have distinct errors', async () => {
  const owner = randomUUID();
  let authUnavailable = true;
  const accounts = { authenticate: async () => {
    if (authUnavailable) throw new Error('identity service unavailable');
    return owner;
  }, files: { read: async () => { throw new Error('cannot read notes'); }, update: async () => '' } };
  const handler = createLessonHandler(fixtureProvider(), fixtureVoice, { accounts });
  const request = () => new Request('http://localhost/api/account/learning');
  const auth = await handler(request());
  assert.equal(auth.status, 503);
  assert.match((await auth.json()).error, /account could not be verified/);
  authUnavailable = false;
  const notes = await handler(request());
  assert.equal(notes.status, 503);
  assert.match((await notes.json()).error, /learning notes could not be loaded/);
});

test('a failed learning-note write does not block accepted replies or later turns and can retry without regrading', async () => {
  const user = randomUUID();
  let fail = true, assessments = 0, markdown = '';
  const accounts = { authenticate: async () => user, files: {
    read: async () => markdown,
    update: async (_id: string, edit: (text: string) => Promise<string>) => {
      if (fail) throw new Error('disk unavailable');
      return markdown = await edit(markdown);
    },
  } };
  const handler = createLessonHandler(fixtureProvider(() => ({ async evaluate(audio, context) {
    assessments++; return lessonRoom.evaluate(audio, context);
  } })), fixtureVoice, { accounts });
  const response = await handler(entryRequest('beginner'));
  const session = { cookie: '', ...await response.json() };
  const id = randomUUID();
  const first = await handler(turn(session, 'goal-1', clips.greeting, id));
  assert.equal(first.status, 200);
  assert.equal(first.headers.get('X-Verba-Learning-Notes'), 'pending');
  const view = await first.json() as SessionView;
  assert.equal(view.activeGoal, 'goal-2');
  assert.equal(view.completed.length, 1);
  assert.equal(markdown, '');
  const repeat = await handler(turn(session, 'goal-1', clips.greeting, id));
  assert.equal(repeat.status, 200);
  assert.equal(repeat.headers.get('X-Verba-Learning-Notes'), 'pending');
  assert.equal(assessments, 1);
  const nextId = randomUUID();
  const second = await handler(turn(session, 'goal-2', clips.name, nextId));
  assert.equal(second.status, 200);
  assert.equal(second.headers.get('X-Verba-Learning-Notes'), 'pending');
  assert.equal((await second.json() as SessionView).completed.length, 2);
  fail = false;
  const recovered = await handler(turn(session, 'goal-2', clips.name, nextId));
  assert.equal(recovered.status, 200);
  assert.equal(recovered.headers.get('X-Verba-Learning-Notes'), 'saved');
  assert.equal(assessments, 2);
  assert.ok(markdown.includes(clips.name));
  assert.match(markdown, /안녕하십니까/);
});

test('written practice is labelled as text and has no spoken evidence in the memory update', async () => {
  let context: any;
  const accounts = { authenticate: async () => randomUUID(), files: { read: async () => '', update: async (_id: string, edit: (text: string) => Promise<string>) => edit('') } };
  const user = randomUUID();
  accounts.authenticate = async () => user;
  const handler = createLessonHandler(fixtureProvider(() => ({ async remember(previous, value) { context = value; return previous + '# Korean notes'; } })), fixtureVoice, { accounts });
  const response = await handler(entryRequest('beginner'));
  const session = { cookie: '', ...await response.json() };
  assert.equal((await handler(confirmedRequest(session, clips.greeting))).status, 200);
  assert.equal(context.goals[0].evidence, null);
  assert.equal(context.conversation.find((item: ChatMessage) => item.speaker === 'learner').kind, 'text');
});

test('a notebook outage retains the older unsaved turns until they can be summarized', async () => {
  const user = randomUUID();
  let fail = true;
  let markdown = '';
  const accounts = { authenticate: async () => user, files: {
    read: async () => markdown,
    update: async (_id: string, edit: (text: string) => Promise<string>) => {
      if (fail) throw new Error('notebook unavailable');
      return markdown = await edit(markdown);
    },
  } };
  const handler = createLessonHandler(fixtureProvider(), fixtureVoice, { accounts });
  const response = await handler(entryRequest('beginner'));
  const session = { cookie: '', ...await response.json() };
  for (let index = 1; index <= 6; index++) {
    const result = await handler(confirmedRequest(session, `Korean practice topic ${index}`));
    assert.equal(result.status, 200);
    assert.equal(result.headers.get('X-Verba-Learning-Notes'), 'pending');
  }
  fail = false;
  const first = await handler(confirmedRequest(session, 'Korean practice topic 7'));
  assert.equal(first.headers.get('X-Verba-Learning-Notes'), 'pending');
  assert.ok(markdown.includes('Korean practice topic 1'));
  assert.ok(!markdown.includes('Korean practice topic 7'));
  const second = await handler(confirmedRequest(session, 'Korean practice topic 8'));
  assert.equal(second.headers.get('X-Verba-Learning-Notes'), 'saved');
  for (let index = 1; index <= 8; index++) assert.ok(markdown.includes(`Korean practice topic ${index}`));
});

function reviewRequest(session: TestSession, text = clips.greeting, challengeTurn?: ChallengeTurn, draftId = randomUUID()) {
  const body = new FormData();
  body.set('draftId', draftId);
  if (challengeTurn) body.set('turn', String(challengeTurn));
  else body.set('goalId', session.view.activeGoal ?? '');
  body.set('audio', transcriptAudio(text), 'answer');
  return new Request(`${base}/${session.sessionId}/transcriptions`, {
    method: 'POST', headers: { Cookie: session.cookie }, body,
  });
}

function confirmedRequest(session: TestSession, text: string, draftId?: string, challengeTurn?: ChallengeTurn, turnId = randomUUID()) {
  const body = new FormData();
  body.set('turnId', turnId);
  body.set('transcript', text);
  if (draftId) body.set('draftId', draftId);
  if (challengeTurn) body.set('turn', String(challengeTurn));
  else {
    if (session.view.activeGoal) body.set('goalId', session.view.activeGoal);
    body.set('kind', 'speech');
  }
  return new Request(`${base}/${session.sessionId}/${challengeTurn ? 'challenge/turns' : 'turns'}`, {
    method: 'POST', headers: { Cookie: session.cookie }, body,
  });
}

test('transcription waits for confirmation, caches retries, and unchanged recorded speech can advance', async () => {
  let assessments = 0;
  let transcriptions = 0;
  const handler = createLessonHandler(fixtureProvider(() => ({
    async transcribe(audio) { transcriptions++; return lessonRoom.transcribe(audio); },
    async evaluate(input, context) { assessments++; return lessonRoom.evaluate(input, context); },
  })), fixtureVoice);
  const session = await enter(handler);
  const draftId = randomUUID();
  for (let i = 0; i < 2; i++) {
    const response = await handler(reviewRequest(session, clips.greeting, undefined, draftId));
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { draftId, transcript: clips.greeting });
  }
  assert.equal(transcriptions, 1);
  assert.equal(assessments, 0);
  const turnId = randomUUID();
  for (let i = 0; i < 2; i++) {
    const response = await handler(confirmedRequest(session, clips.greeting, draftId, undefined, turnId));
    assert.equal(response.status, 200);
    const view = await response.json() as SessionView;
    assert.equal(view.activeGoal, 'goal-2');
    assert.equal(view.completed.length, 1);
    assert.equal(view.transcript, clips.greeting);
  }
  assert.equal(assessments, 1);
});

test('typed and edited answers reach the tutor but do not demonstrate speaking', async () => {
  for (const editRecording of [false, true]) {
    const handler = createLessonHandler(fixtureProvider(), fixtureVoice);
    const session = await enter(handler);
    let draftId: string | undefined;
    if (editRecording) {
      const response = await handler(reviewRequest(session));
      assert.equal(response.status, 200);
      draftId = (await response.json()).draftId;
    }
    const response = await handler(confirmedRequest(session, clips.name, draftId));
    assert.equal(response.status, 200);
    const view = await response.json() as SessionView;
    assert.equal(view.activeGoal, 'goal-1');
    assert.equal(view.completed.length, 0);
    assert.equal(view.transcript, clips.name);
    assert.match(view.reply.english, /aloud/i);
  }
});

test('confirmed messages reject blank, oversized, unknown, stale, and foreign receipts', async () => {
  const handler = createLessonHandler(fixtureProvider(), fixtureVoice);
  const session = await enter(handler);
  for (const text of ['   ', 'a'.repeat(1501)]) {
    assert.equal((await handler(confirmedRequest(session, text))).status, 400);
  }
  assert.equal((await handler(confirmedRequest(session, clips.greeting, randomUUID()))).status, 409);
  const response = await handler(reviewRequest(session));
  assert.equal(response.status, 200);
  const { draftId } = await response.json();
  const other = await enter(handler);
  assert.equal((await handler(confirmedRequest(other, clips.greeting, draftId))).status, 409);
  assert.equal((await handler(confirmedRequest(session, clips.greeting, draftId))).status, 200);
  session.view.activeGoal = 'goal-2';
  assert.equal((await handler(confirmedRequest(session, clips.greeting, draftId))).status, 409);
});

test('challenge review keeps written practice on the same prompt and advances only on confirmed speech', async () => {
  const handler = createLessonHandler(fixtureProvider(), fixtureVoice);
  const session = await enter(handler);
  await finishLesson(handler, session);
  assert.equal((await handler(challengeRequest(session, 'start'))).status, 200);
  const typed = await handler(confirmedRequest(session, clips.greeting, undefined, 1));
  assert.equal(typed.status, 200);
  const practice = await typed.json();
  assert.equal(practice.turn, 1);
  assert.match(practice.reply.english, /aloud/i);
  assert.equal(practice.canSkip, undefined);
  const response = await handler(reviewRequest(session, clips.greeting, 1));
  assert.equal(response.status, 200);
  const { draftId } = await response.json();
  const spoken = await handler(confirmedRequest(session, clips.greeting, draftId, 1));
  assert.equal(spoken.status, 200);
  assert.equal((await spoken.json()).turn, 2);
  assert.equal((await handler(confirmedRequest(session, clips.greeting, draftId, 2))).status, 409);
});

function challengeRequest(session: TestSession, action: string, body?: FormData) {
  return new Request(base + '/' + session.sessionId + '/challenge/' + action, {
    method: 'POST', headers: { Cookie: session.cookie }, body,
  });
}

function challengeTurn(session: TestSession, number: ChallengeTurn, answer?: string, id: string = randomUUID(), skip = false) {
  const body = new FormData();
  body.set('turnId', id);
  body.set('turn', String(number));
  if (answer !== undefined) body.set('audio', transcriptAudio(answer), 'answer');
  if (skip) body.set('kind', 'skip');
  return challengeRequest(session, 'turns', body);
}

async function finishLesson(handler: TestHandler, session: TestSession, helpWith?: GoalId) {
  let view = session.view;
  for (const goal of view.agenda.goals) {
    if (goal.id === helpWith) assert.ok((await handler(turn(session, goal.id))).ok);
    const response = await handler(turn(session, goal.id, clips.greeting));
    assert.ok(response.ok);
    view = await response.json() as SessionView;
  }
  assert.equal(view.activeGoal, null);
  return view;
}

type ClientEvent = {
  type: string;
  session?: {
    model: string;
    instructions: string;
    tools?: { name: string }[];
    output_modalities: string[];
    text_generation_config?: { reasoning: { effort: string } };
    audio: { input: { turn_detection: unknown; transcription: { prompts: string[] } }; output?: unknown };
    providerData: { auto_tool_response: boolean };
  };
  response?: {
    metadata: Record<string, string>;
    tool_choice?: string;
    instructions: string;
    tools?: { name: string }[];
    max_output_tokens: number;
  };
  item?: { type: string; call_id?: string; output?: string; role?: string; content?: { type: string; text: string }[] };
  audio?: string;
};

class FakeInworldSocket extends EventTarget {
  readyState: number = WebSocket.OPEN;
  sessionTools: { name: string }[] = [];
  onSend: (event: ClientEvent) => void;

  constructor(onSend: (socket: FakeInworldSocket, event: ClientEvent) => void) {
    super();
    this.onSend = (event) => onSend(this, event);
    queueMicrotask(() => this.emit({ type: 'session.created' }));
  }

  send(data: string) {
    const event: ClientEvent = JSON.parse(data);
    if (event.session?.tools) this.sessionTools = event.session.tools;
    queueMicrotask(() => this.onSend(event));
  }

  emit(event: object) {
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(event) }));
  }

  close() {
    if (this.readyState === WebSocket.CLOSED) return;
    this.readyState = WebSocket.CLOSED;
    this.dispatchEvent(new Event('close'));
  }
}

function sendTranscript(socket: FakeInworldSocket, text: string) {
  socket.emit({ type: 'input_audio_buffer.committed', item_id: 'current-turn' });
  socket.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'current-turn', transcript: text });
}

function sendToolResult(socket: FakeInworldSocket, request: ClientEvent, result: object) {
  const name = (request.response?.tools ?? socket.sessionTools)[0]?.name;
  const response = { id: name, metadata: request.response?.metadata };
  socket.emit({ type: 'response.created', response });
  socket.emit({
    type: 'response.function_call_arguments.done', response_id: response.id,
    name, call_id: `call-${name}`, arguments: JSON.stringify(result),
  });
  socket.emit({ type: 'response.done', response: { ...response, status: 'completed' } });
}

const pcmClip = new Blob([new Uint8Array(minPcmBytes)], { type: pcmAudioType });

test('restricted Inworld notebook generation uses the accepted lesson output budget', async () => {
  const controller = new AbortController();
  let notebookRequests = 0;
  const provider = createRealtimeProvider({ INWORLD_API_KEY: 'fake' }, () => new FakeInworldSocket((socket, event) => {
    if (event.type === 'session.update') socket.emit({ type: 'session.updated' });
    if (event.type !== 'response.create' || !event.response) return;
    if (event.response.tools) {
      socket.emit({ type: 'error', error: { message: 'Tool calling is currently restricted on your plan.' } });
      return;
    }
    if (event.response.max_output_tokens > 1000) {
      socket.emit({ type: 'error', error: { type: 'invalid_request_error', code: 'invalid_request', param: 'max_output_tokens' } });
      return;
    }
    const isNotebook = event.response.instructions.includes('private notebook update');
    if (isNotebook) notebookRequests++;
    const response = { id: 'structured-response', metadata: event.response.metadata };
    socket.emit({ type: 'response.created', response });
    socket.emit({ type: 'response.output_text.done', response_id: response.id, text: JSON.stringify(isNotebook
      ? { markdown: '# Korean\nCurrent level: New to it\nPractised syllable blocks in writing.' } : modelAgenda('beginner')) });
    socket.emit({ type: 'response.done', response: { ...response, status: 'completed' } });
  }) as unknown as WebSocket);
  assert.ok(provider);
  try {
    const room = provider.room(controller.signal);
    await room.plan('beginner');
    assert.equal(room.toolMode, 'restricted');
    const notes = await room.remember('', { date: '2026-12-27', level: 'beginner', goals: [], conversation: [] });
    assert.match(notes, /Practised syllable blocks in writing/);
    assert.equal(notebookRequests, 1);
  } finally { controller.abort(); }
});

test('Inworld edits the Korean Markdown using previous notes and verified lesson facts', async () => {
  const controller = new AbortController();
  const provider = createRealtimeProvider({ INWORLD_API_KEY: 'fake' }, () => new FakeInworldSocket((socket, event) => {
    if (event.type === 'session.update') socket.emit({ type: 'session.updated' });
    if (event.type !== 'response.create') return;
    assert.equal(event.response?.tools?.[0].name, 'write_learning_memory');
    assert.equal(event.response?.tools?.[0].type, 'function');
    assert.ok(event.response!.max_output_tokens <= 1000);
    assert.match(event.response?.instructions ?? '', /previousMarkdown/);
    assert.match(event.response?.instructions ?? '', /verifiedLesson/);
    assert.match(event.response?.instructions ?? '', /spoken independently/);
    sendToolResult(socket, event, { markdown: '# Korean\n\n## Next lesson\nRecall a greeting.' });
  }) as unknown as WebSocket);
  assert.ok(provider);
  try {
    const markdown = await provider.room(controller.signal).remember('# Korean\nGreeting spoken independently.', {
      date: '2026-12-16', level: 'beginner', goals: [], conversation: [],
    });
    assert.match(markdown, /## Next lesson/);
  } finally { controller.abort(); }
});

test('Inworld review removes draft audio from context and assesses only the confirmed text', async () => {
  const controller = new AbortController();
  const sent: ClientEvent[] = [];
  const provider = createRealtimeProvider({ INWORLD_API_KEY: 'fake' }, () =>
    new FakeInworldSocket((socket, event) => {
      sent.push(event);
      if (event.type === 'session.update') socket.emit({ type: 'session.updated' });
      if (event.type === 'input_audio_buffer.commit') sendTranscript(socket, clips.greeting);
      if (event.type === 'response.create') {
        assert.match(event.response?.instructions ?? '', /제 이름은 제레미예요/);
        sendToolResult(socket, event, demonstrated(clips.name));
      }
    }) as unknown as WebSocket);
  assert.ok(provider);
  try {
    const room = provider.room(controller.signal);
    assert.equal(await room.transcribe(new Uint8Array(minPcmBytes)), clips.greeting);
    // Flush the fake socket's queued send event, just as the real socket sends in order.
    await Promise.resolve();
    assert.equal(sent.filter((event) => event.type === 'response.create').length, 0);
    assert.deepEqual(sent.find((event) => event.type === 'conversation.item.delete'), {
      type: 'conversation.item.delete', item_id: 'current-turn',
    });
    const plan = readLessonPlan(JSON.stringify(modelAgenda('beginner')), 'beginner');
    const result = await room.evaluate(clips.name, {
      goal: plan.goals[0], level: 'beginner', previousReply: { english: 'Try a greeting.', korean: null, prompt: '' },
      discussing: false, recentDialogue: [],
    });
    assert.equal(result.transcript, clips.name);
    assert.equal(sent.filter((event) => event.type === 'input_audio_buffer.commit').length, 1);
    assert.ok(sent.some((event) => event.item?.content?.some((part) => part.type === 'input_text' && part.text === clips.name)));
  } finally {
    controller.abort();
  }
});

test('transcription failure is retryable, silence can be edited, and ending cancels a pending draft', async () => {
  let fail = true;
  const handler = createLessonHandler(fixtureProvider(() => ({
    async transcribe() {
      if (fail) throw new Error('STT unavailable');
      return '';
    },
    async evaluate() { throw new Error('A draft must never be assessed'); },
  })), fixtureVoice);
  const session = await enter(handler);
  const draftId = randomUUID();
  assert.equal((await handler(reviewRequest(session, '', undefined, draftId))).status, 502);
  fail = false;
  const retry = await handler(reviewRequest(session, '', undefined, draftId));
  assert.equal(retry.status, 200);
  assert.deepEqual(await retry.json(), { draftId, transcript: '' });

  let release!: (text: string) => void;
  const slowHandler = createLessonHandler(fixtureProvider(() => ({
    transcribe: () => new Promise<string>((resolve) => { release = resolve; }),
  })), fixtureVoice);
  const slowSession = await enter(slowHandler);
  const pending = slowHandler(reviewRequest(slowSession));
  while (!release) await new Promise((resolve) => setImmediate(resolve));
  await slowHandler(new Request(`${base}/${slowSession.sessionId}/end`, { method: 'POST', headers: { Cookie: slowSession.cookie } }));
  release(clips.greeting);
  assert.equal((await pending).status, 409);
});

function whiteboardRequest(session: TestSession, action: 'open' | 'close', cookie = session.cookie) {
  return new Request(`${base}/${session.sessionId}/whiteboard/${action}`, {
    method: 'POST', headers: { Cookie: cookie },
  });
}

test('Inworld gets results for distinct room tools and the latest state after the learner closes the board', async () => {
  const results = new Map<string, { ok: boolean; roomState: SessionView['roomState'] }>();
  const notes = { markdown: ['## Korean greeting', '', '| Korean | English |', '| --- | --- |', `| ${clips.greeting} | Hello (polite) |`].join('\n') };
  const written = { whiteboard: { open: true, notes } };
  const closed = { whiteboard: { open: false, notes } };
  const help = {
    verdict: 'side-question', evidence: null, english: 'Here is a polite greeting.', korean: null, gaveExample: false,
  };
  const clapPreference = 'Hey next time can you clap when i do well.';
  const clapAcknowledgement = 'Sure, I’ll clap when you do well.';
  const decline = 'Can you clap your hands?';
  let transcript = '';
  let roomRequests = 0;
  type Call = { name: string; id: string; args: object };
  let batch: Call[] = [];
  let expectedBefore: SessionView['roomState'] | undefined;
  let expectedAfter: SessionView['roomState'] | undefined;
  const provider = createRealtimeProvider({ INWORLD_API_KEY: 'fake' }, () =>
    new FakeInworldSocket((socket, message) => {
      if (message.type === 'session.update') {
        assert.match(message.session?.instructions ?? '', /animated figure on screen is you/);
        socket.emit({ type: 'session.updated' });
      }
      if (message.type === 'input_audio_buffer.commit') sendTranscript(socket, transcript);
      if (message.item?.type === 'function_call_output' && message.item.call_id && message.item.output) {
        results.set(message.item.call_id, JSON.parse(message.item.output));
      }
      if (message.type !== 'response.create' || !message.response) return;
      if (message.response.tools?.[0].name === 'plan_speaking_lesson') {
        sendToolResult(socket, message, modelAgenda('beginner'));
        return;
      }
      if (!batch.length) {
        if (expectedAfter) assert.ok(message.response.instructions.includes(JSON.stringify(expectedAfter)));
        if (results.has('celebrate')) assert.match(message.response.instructions, /Speak as yourself/);
        expectedAfter = undefined;
        const result = transcript === clapPreference
          ? { ...help, verdict: 'discussion', english: clapAcknowledgement }
          : transcript === decline ? { ...help, verdict: 'discussion', english: 'Let’s try this one quietly.' }
          : transcript === clips.greeting ? demonstrated(clips.greeting) : help;
        sendToolResult(socket, message, result);
        return;
      }
      roomRequests++;
      assert.equal(message.response.tools, undefined, 'coaching uses the tools registered on the session');
      assert.deepEqual(socket.sessionTools.map(({ name }) => name), [
        'assess_speaking_goal', 'get_room_state', 'show_whiteboard', 'write_whiteboard', 'hide_whiteboard',
        'play_avatar_action',
      ]);
      if (expectedBefore) assert.ok(message.response.instructions.includes(JSON.stringify(expectedBefore)));
      if (batch.some(({ id }) => id === 'celebrate')) {
        assert.ok(message.response.instructions.includes(JSON.stringify(clapPreference)));
      }
      const response = { id: randomUUID(), metadata: message.response.metadata };
      socket.emit({ type: 'response.created', response });
      // Arguments can finish out of order. Replay by the provider's output index.
      batch.map((call, output_index) => ({ call, output_index })).reverse().forEach(({ call, output_index }) =>
        socket.emit({
          type: 'response.function_call_arguments.done', response_id: response.id, output_index,
          name: call.name, call_id: call.id, arguments: JSON.stringify(call.args),
        }));
      batch = [];
      socket.emit({ type: 'response.done', response: { ...response, status: 'completed' } });
    }) as unknown as WebSocket);
  const handler = createLessonHandler(provider, fixtureVoice);
  const session = await enter(handler);
  const firstId = randomUUID();
  assert.deepEqual(session.view.roomState.whiteboard, { open: false, notes: null });

  async function say(text: string, id = randomUUID()) {
    transcript = text;
    const response = await handler(turn(session, 'goal-1', text, id, pcmClip));
    assert.equal(response.status, 200);
    return await response.json() as SessionView;
  }

  batch = [
    { name: 'show_whiteboard', id: 'open', args: {} },
    { name: 'write_whiteboard', id: 'write', args: { ...notes, modelsActiveGoal: false } },
  ];
  expectedAfter = written;
  const write = await say('Open the board and write a polite Korean greeting with its meaning.', firstId);
  assert.deepEqual(write.roomState, written);
  assert.deepEqual(results.get('open'), { ok: true, roomState: { whiteboard: { open: true, notes: null } } });
  assert.deepEqual(results.get('write'), { ok: true, roomState: written });
  assert.equal(write.completed.length, 0);

  assert.equal((await handler(whiteboardRequest(session, 'open', ''))).status, 404);
  const manualClose = await (await handler(whiteboardRequest(session, 'close'))).json() as SessionView;
  assert.deepEqual(manualClose.roomState, closed);
  assert.equal(manualClose.audioPath, write.audioPath);
  assert.deepEqual((await say('Retry the same recording', firstId)).roomState, closed);
  const manualOpen = await (await handler(whiteboardRequest(session, 'open'))).json() as SessionView;
  assert.deepEqual(manualOpen.roomState, written);
  assert.equal(manualOpen.audioPath, write.audioPath);
  await handler(whiteboardRequest(session, 'close'));

  batch = [{ name: 'get_room_state', id: 'peek', args: {} }];
  expectedBefore = closed;
  expectedAfter = closed;
  await say('Is the whiteboard still open?');
  assert.deepEqual(results.get('peek'), { ok: true, roomState: closed });

  batch = [{ name: 'show_whiteboard', id: 'reopen', args: {} }];
  expectedBefore = closed;
  expectedAfter = written;
  assert.deepEqual((await say('Open the whiteboard.')).roomState, written);
  assert.deepEqual(results.get('reopen'), { ok: true, roomState: written });
  assert.equal(roomRequests, 3);

  const recall = await say(clips.greeting);
  assert.match(recall.reply.english, /try it once more from memory/);
  assert.equal(recall.completed.length, 0);
  assert.deepEqual(recall.roomState, closed);

  const quiet = await say(decline);
  assert.equal(quiet.reply.english, 'Let’s try this one quietly.');
  assert.equal(quiet.roomState.avatar, undefined);

  const preference = await say(clapPreference);
  assert.equal(preference.reply.english, clapAcknowledgement);
  assert.equal(preference.roomState.avatar, undefined);

  // The model can use that preference on a later successful answer.
  batch = [{ name: 'play_avatar_action', id: 'celebrate', args: { action: 'clap' } }];
  const celebrated = await say(clips.greeting);
  assert.equal(celebrated.toolMode, 'native');
  assert.deepEqual(celebrated.roomCalls, [{ name: 'play_avatar_action', source: 'native' }]);
  assert.equal(celebrated.replyActionId, celebrated.roomState.avatar?.action.id);
  assert.equal(celebrated.activeGoal, 'goal-2');
  assert.equal(celebrated.completed[0]?.quote, clips.greeting);
  assert.equal(celebrated.roomState.avatar?.action.name, 'clap');
  assert.equal(celebrated.roomState.avatar.action.status, 'queued');
  assert.deepEqual(results.get('celebrate'), { ok: true, roomState: celebrated.roomState });
});

test('records avatar playback once, preserves it on retries, and shows the model the confirmed position', async () => {
  let seenPosition: unknown;
  const handler = createLessonHandler(fixtureProvider(() => ({
    async evaluate(_audio, _context, roomTurn) {
      assert.ok(roomTurn);
      const state = roomTurn.snapshot();
      seenPosition = state.avatar?.position;
      if (!state.avatar) {
        assert.equal(roomTurn.execute('play_avatar_action', '{"action":"step_left"}').ok, true);
        assert.equal(roomTurn.execute('play_avatar_action', '{"action":"clap"}').ok, false);
      }
      return { transcript: 'What can you do on the stage?', result: {
        verdict: 'discussion', english: 'I can step to the left.', korean: null, evidence: null, gaveExample: false,
      } };
    },
  })), fixtureVoice);
  const session = await enter(handler);
  const turnId = randomUUID();
  const speak = (id: string) => handler(turn(session, 'goal-1', 'Step left', id));
  const accepted = await (await speak(turnId)).json() as SessionView;
  assert.ok(accepted.roomState.avatar);
  const { action } = accepted.roomState.avatar;
  assert.equal(action.status, 'queued');
  assert.equal(accepted.roomState.avatar.position, 'center');
  const acknowledge = (outcome: string, cookie = session.cookie) => handler(new Request(`${base}/${session.sessionId}/avatar/action`, {
    method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ id: action.id, outcome }),
  }));
  assert.equal((await acknowledge('completed', '')).status, 404);
  assert.equal((await acknowledge('maybe')).status, 400);
  const expected = { position: 'left', action: { ...action, status: 'completed' } };
  assert.deepEqual(await (await acknowledge('completed')).json(), expected);
  assert.deepEqual(await (await acknowledge('unavailable')).json(), expected);
  const retry = await (await speak(turnId)).json() as SessionView;
  assert.deepEqual(retry.roomState.avatar, expected);
  const next = await (await speak(randomUUID())).json() as SessionView;
  assert.equal(seenPosition, 'left');
  assert.deepEqual(next.roomState.avatar, expected);
  assert.equal(retry.replyActionId, action.id);
  assert.equal(next.replyActionId, undefined);
  assert.deepEqual(next.roomCalls, []);
});

test('reading the whiteboard does not discard a demonstrated answer', async () => {
  const handler = createLessonHandler(fixtureProvider(() => ({
    async evaluate(_audio, _context, roomTurn) {
      assert.equal(roomTurn?.execute('get_room_state', '{}').ok, true);
      return { transcript: clips.greeting, result: demonstrated(clips.greeting) };
    },
  })), fixtureVoice);
  const session = await enter(handler);
  const response = await handler(turn(session, 'goal-1', clips.greeting));
  assert.equal(response.status, 200);
  const view = await response.json() as SessionView;
  assert.equal(view.activeGoal, 'goal-2');
  assert.equal(view.completed[0]?.quote, clips.greeting);
});

test('a whiteboard example hidden throughout a learner-facing turn does not require recall', async () => {
  const markdown = `## Polite greeting\n\n**${clips.greeting}**`;
  const request = 'Save a greeting for later and keep the board closed.';
  const handler = createLessonHandler(fixtureProvider(() => ({
    async evaluate(audio, context, roomTurn) {
      const transcript = new TextDecoder().decode(audio).replace(/\0+$/, '').trim();
      if (transcript !== request) return lessonRoom.evaluate(audio, context);
      assert.equal(roomTurn?.execute('show_whiteboard', '{}').ok, true);
      assert.equal(roomTurn?.execute('write_whiteboard', JSON.stringify({ markdown, modelsActiveGoal: true })).ok, true);
      assert.equal(roomTurn?.execute('hide_whiteboard', '{}').ok, true);
      return {
        transcript,
        result: { verdict: 'discussion', evidence: null, english: "I've saved the note for later.", korean: null, gaveExample: false },
      };
    },
  })), fixtureVoice);
  const session = await enter(handler);
  const saved = await handler(turn(session, 'goal-1', request));
  assert.equal(saved.status, 200);
  const view = await saved.json() as SessionView;
  assert.deepEqual(view.roomState.whiteboard, { open: false, notes: { markdown } });
  assert.equal(view.helpByGoal['goal-1'], undefined);

  const answer = await handler(turn(session, 'goal-1', clips.greeting));
  assert.equal(answer.status, 200);
  assert.equal((await answer.json() as SessionView).activeGoal, 'goal-2');
});

test('failed turns discard board edits and a learner close cannot race a speaking turn', async () => {
  let failTurn!: () => void;
  let toolsRan!: () => void;
  const started = new Promise<void>((resolve) => { toolsRan = resolve; });
  const fail = new Promise<void>((resolve) => { failTurn = resolve; });
  let attempts = 0;
  const handler = createLessonHandler(fixtureProvider(() => ({
    async evaluate(_audio, _context, roomTurn) {
      assert.ok(roomTurn);
      assert.deepEqual(roomTurn.snapshot().whiteboard, { open: false, notes: null });
      if (++attempts === 1) {
        assert.equal(roomTurn.execute('show_whiteboard', '{}').ok, true);
        toolsRan();
        await fail;
        throw new Error('Provider stopped before returning its reply.');
      }
      return { transcript: 'Open the board.', result: { verdict: 'discussion', evidence: null, english: 'Try again.', korean: null, gaveExample: false } };
    },
  })), fixtureVoice);
  const session = await enter(handler);
  const id = randomUUID();
  const first = handler(turn(session, 'goal-1', 'Open the board.', id));
  await started;
  const concurrentClose = await handler(whiteboardRequest(session, 'close'));
  failTurn();
  assert.equal(concurrentClose.status, 409);
  assert.equal((await first).status, 502);
  const retry = await handler(turn(session, 'goal-1', 'Open the board.', id));
  assert.equal(retry.status, 200);
  assert.deepEqual((await retry.json() as SessionView).roomState, session.view.roomState);
});

test('plans, uses the whiteboard, and assesses via validated text when Inworld restricts tools', async () => {
  let connections = 0;
  let toolRequests = 0;
  let transcript = 'Please open the whiteboard and write a note.';
  const markdown = '## Saying hello';
  const finalFeedback = 'Nice work! You introduced your name politely.';
  let boardRequests = 0;
  let avatarRequests = 0;
  let pauseTranscription: ((resume: () => void) => void) | undefined;
  const indirectRequest = 'Could you show me some acrobatics?';
  const playfulMoment = 'I did it! That deserves a tiny celebration.';
  const translationRequest = 'How do you say “do a backflip” in Korean?';
  const cheerfulWave = 'Can you do a cheerful wave?';
  const clapRequest = 'Can you clap your hands?';
  const laterClap = 'Can you clap when I finish the next goal?';
  const firstRequest = 'Hey, can you do a backflip, please?';
  const repeatRequest = 'Can you do another backflip?';
  const commands = [
    ["You didn't do one. Do one, please.", 'backflip'],
    ['One more time, please.', 'backflip'],
    ['Again!', 'backflip'],
    ["I didn't see it. How about clapping? Can you try clapping?", 'clap'],
    ['Can you wave your hands?', 'wave'],
    ['Could you strike a victory pose?', 'victory_pose'],
    ['Jiwon, step to the left for me.', 'step_left'],
    [playfulMoment, 'backflip'],
  ];
  const actions = new Map([...commands, [firstRequest, 'backflip'], [repeatRequest, 'backflip']]);
  let actionSubmitted = false;
  const actionReply = { verdict: 'discussion', evidence: null, english: 'You got it!', korean: null, gaveExample: false };
  const provider = createRealtimeProvider({ INWORLD_API_KEY: 'fake' }, () => {
    connections++;
    return new FakeInworldSocket((socket, event) => {
      if (event.type === 'session.update') socket.emit({ type: 'session.updated' });
      if (event.type === 'input_audio_buffer.commit') {
        actionSubmitted = false;
        const finish = () => sendTranscript(socket, transcript);
        if (pauseTranscription) pauseTranscription(finish);
        else finish();
      }
      if (event.type !== 'response.create' || !event.response) return;
      assert.ok(event.response.max_output_tokens <= 1000);
      if (event.response.tools) {
        toolRequests++;
        socket.emit({ type: 'error', error: { message: 'Tool calling is currently restricted on your plan.' } });
        return;
      }
      assert.equal(event.response.tool_choice, undefined);
      assert.match(event.response.instructions, /one compact JSON object/);
      const instructions = event.response.instructions;
      let output: object;
      if (instructions.includes('Write a brief English welcome')) {
        output = modelAgenda('beginner');
      } else if (transcript === clips.greeting) {
        output = demonstrated(clips.greeting);
      } else if (transcript === clips.name) {
        output = { ...demonstrated(clips.name), english: finalFeedback + ' *claps*' };
      } else if (transcript === cheerfulWave || transcript === clapRequest || transcript === laterClap) {
        output = { ...actionReply, english: 'Here goes!' };
      } else if (transcript === indirectRequest) {
        avatarRequests++;
        if (avatarRequests === 2) {
          assert.match(instructions, /You said you would do a gesture, but no action was accepted/);
          output = { roomActions: [{ name: 'play_avatar_action', arguments: { action: 'backflip' } }] };
        } else {
          if (avatarRequests === 3) assert.match(instructions, /"name":"backflip","status":"queued"/);
          output = { verdict: 'discussion', evidence: null, english: "Sure, I'll try a backflip!", korean: null, gaveExample: false };
        }
      } else if (actions.has(transcript)) {
        const action = actions.get(transcript);
        assert.match(instructions, /gesture when it fits the mood/);
        assert.ok(instructions.includes(JSON.stringify(transcript)));
        if (!actionSubmitted && transcript === repeatRequest) {
          assert.match(instructions, /"name":"backflip","status":"completed"/);
        }
        if (actionSubmitted) {
          assert.match(instructions, new RegExp(`"name":"${action}","status":"queued"`));
          assert.match(instructions, /Keep tool names, queues, playback status, and stage directions out of your spoken reply/);
          output = actionReply;
        } else {
          output = { roomActions: [{ name: 'play_avatar_action', arguments: { action } }] };
          actionSubmitted = true;
        }
      } else if (transcript === translationRequest) {
        output = actionReply;
      } else if (++boardRequests === 1) {
        assert.match(instructions, /"roomActions"/);
        output = { verdict: 'discussion', evidence: null, english: 'I’ll put a note on the whiteboard.', korean: null, gaveExample: false };
      } else if (boardRequests === 2) {
        assert.match(instructions, /Write the requested lesson notes on the whiteboard now/);
        output = { markdown, modelsActiveGoal: false };
      } else {
        assert.match(instructions, /"whiteboard":\{"open":true,"notes":\{"markdown":"## Saying hello"/);
        assert.match(instructions, /notes have been saved and are visible/);
        output = { verdict: 'discussion', evidence: null, english: 'The board is open.', korean: null, gaveExample: false };
      }
      const response = { id: 'text-response', metadata: event.response.metadata };
      socket.emit({ type: 'response.created', response });
      socket.emit({ type: 'response.output_text.done', response_id: 'old-response', text: 'unrelated' });
      socket.emit({ type: 'response.output_text.done', response_id: response.id, text: JSON.stringify(output) });
      socket.emit({ type: 'response.done', response: { ...response, status: 'completed' } });
    }) as unknown as WebSocket;
  });
  const handler = createLessonHandler(provider, fixtureVoice);
  const session = await enter(handler);
  assert.equal(session.view.agenda.goals.length, 2);
  const combinedRequest = transcript;
  assert.equal(session.view.toolMode, 'restricted');
  transcript = 'Um, actually can you open up the whiteboard?';
  const opened = await handler(turn(session, 'goal-1', transcript));
  assert.equal(opened.status, 200);
  const openedView = await opened.json() as SessionView;
  assert.deepEqual(openedView.roomCalls, [{ name: 'show_whiteboard', source: 'server' }]);
  assert.deepEqual(openedView.roomState.whiteboard, { open: true, notes: null });
  assert.equal(openedView.reply.english, 'The whiteboard is open.');
  assert.equal(openedView.activeGoal, 'goal-1');
  transcript = 'Please close the whiteboard.';
  const closed = await handler(turn(session, 'goal-1', transcript));
  assert.equal(closed.status, 200);
  assert.deepEqual((await closed.json() as SessionView).roomState.whiteboard, { open: false, notes: null });
  assert.equal(boardRequests, 0);
  transcript = combinedRequest;
  const board = await handler(turn(session, 'goal-1', transcript));
  assert.equal(board.status, 200);
  assert.deepEqual((await board.json() as SessionView).roomState.whiteboard, { open: true, notes: { markdown } });
  assert.equal(boardRequests, 3);
  transcript = clips.greeting;
  const answer = await handler(turn(session, 'goal-1', clips.greeting));
  assert.equal(answer.status, 200);
  assert.equal((await answer.json() as SessionView).activeGoal, 'goal-2');
  assert.equal(connections, 2);
  assert.equal(toolRequests, 1);
  async function say(request: string) {
    transcript = request;
    const response = await handler(turn(session, 'goal-2', request));
    assert.equal(response.status, 200, request);
    return (await response.json() as SessionView).roomState.avatar?.action;
  }
  async function acknowledge(id: string) {
    const receipt = await handler(new Request(`${base}/${session.sessionId}/avatar/action`, {
      method: 'POST', headers: { Cookie: session.cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, outcome: 'completed' }),
    }));
    assert.equal(receipt.status, 200);
  }

  const firstFlip = await say(firstRequest);
  assert.equal(firstFlip?.name, 'backflip');
  assert.equal(firstFlip.status, 'queued');
  const transcription = new Promise<() => void>((resolve) => { pauseTranscription = resolve; });
  const nextFlip = say(repeatRequest);
  const finishTranscription = await transcription;
  await acknowledge(firstFlip.id);
  pauseTranscription = undefined;
  finishTranscription();
  const secondFlip = await nextFlip;
  assert.equal(secondFlip?.name, 'backflip');
  assert.equal(secondFlip.status, 'queued');
  assert.notEqual(secondFlip.id, firstFlip.id);
  await acknowledge(secondFlip.id);

  for (const [request, expected] of [...commands, [indirectRequest, 'backflip']]) {
    const action = await say(request);
    assert.equal(action?.name, expected, request);
    assert.equal(action.status, 'queued', request);
    await acknowledge(action.id);
  }
  const afterTranslation = await say(translationRequest);
  assert.equal(afterTranslation?.status, 'completed');

  const later = await say(laterClap);
  assert.deepEqual(later, afterTranslation);
  const wave = await say(cheerfulWave);
  assert.equal(wave?.name, 'wave');
  assert.equal(wave.status, 'queued');
  assert.notEqual(wave.id, afterTranslation?.id);

  transcript = clapRequest;
  const busy = await handler(turn(session, 'goal-2', clapRequest));
  assert.equal(busy.status, 200);
  const busyView = await busy.json() as SessionView;
  assert.equal(busyView.roomCalls[0].source, 'server');
  assert.match(busyView.roomCalls[0].error ?? '', /already performing/);
  assert.equal(busyView.reply.english, 'Give me a moment.');
  assert.deepEqual(busyView.roomState.avatar?.action, wave);
  await acknowledge(wave.id);

  const clap = await say(clapRequest);
  assert.equal(clap?.name, 'clap');
  assert.equal(clap.status, 'queued');
  assert.notEqual(clap.id, wave.id);
  await acknowledge(clap.id);

  transcript = clips.name;
  const finalTurn = await handler(turn(session, 'goal-2', clips.name));
  assert.equal(finalTurn.status, 200);
  const finished = await finalTurn.json() as SessionView;
  assert.equal(finished.activeGoal, null);
  assert.equal(finished.completed.length, 2);
  assert.equal(finished.reply.english, finalFeedback + ' You finished all your speaking goals for this lesson.');
  const finalAction = finished.roomState.avatar?.action;
  assert.equal(finalAction?.name, 'clap');
  assert.equal(finalAction.status, 'queued');
  await acknowledge(finalAction.id);

  assert.equal(avatarRequests, 3);
  assert.equal(boardRequests, 3);
});

test('lesson setup logs the Inworld stage and codes without exposing provider payloads', async (t) => {
  const warnings = t.mock.method(console, 'warn', () => {});
  const provider = createRealtimeProvider({ INWORLD_API_KEY: 'fake' }, () =>
    new FakeInworldSocket((socket, event) => {
      if (event.type === 'session.update') {
        socket.emit({ type: 'error', error: {
          type: 'invalid_request_error',
          code: 'invalid_value',
          param: 'session.model',
          message: 'private response payload',
        } });
      }
    }) as unknown as WebSocket);
  const handler = createLessonHandler(provider, fixtureVoice);
  const response = await handler(entryRequest('beginner'));
  assert.equal(response.status, 502);
  const body = await response.text();
  assert.match(body, /prepare your speaking goals/);
  assert.doesNotMatch(body, /invalid_value|private response payload/);
  assert.equal(warnings.mock.callCount(), 1);
  assert.match(String(warnings.mock.calls[0].arguments[0]), /session configuration.*invalid_value.*session\.model/);
  assert.doesNotMatch(String(warnings.mock.calls[0].arguments[0]), /private response payload/);
});

test('the same Inworld room plans a lesson and a challenge and assesses the latest speech', async () => {
  const controller = new AbortController();
  let connections = 0;
  const calls: string[] = [];
  const provider = createRealtimeProvider({ INWORLD_API_KEY: 'fake' }, () => {
    connections++;
    return new FakeInworldSocket((socket, event) => {
      if (event.type === 'session.update') socket.emit({ type: 'session.updated' });
      if (event.type === 'input_audio_buffer.commit') sendTranscript(socket, '안녕하십니까');
      if (event.type !== 'response.create') return;
      const name = event.response?.tools?.[0].name ?? '';
      assert.deepEqual(event.response?.tools?.map((tool) => tool.name), [name]);
      calls.push(name);
      if (name === 'plan_speaking_lesson') sendToolResult(socket, event, modelAgenda('beginner'));
      if (name === 'plan_speaking_challenge') {
        assert.doesNotMatch(event.response?.instructions ?? '', /Think of a phrase|안녕하세요/);
        sendToolResult(socket, event, scenario);
      }
      if (name === 'assess_challenge_turn') {
        assert.match(event.response?.instructions ?? '', /안녕하십니까/);
        sendToolResult(socket, event, { verdict: 'demonstrated', evidence: '안녕하십니까' });
      }
    }) as unknown as WebSocket;
  });
  assert.ok(provider);
  try {
    const room = provider.room(controller.signal);
    const { goals } = await room.plan('beginner');
    const planned = await room.planChallenge('beginner', [goals[0], goals[1]]);
    const attempt = await room.assessChallenge(new Uint8Array(minPcmBytes), {
      goal: goals[0], cue: planned.cues[0], level: 'beginner',
    });
    assert.deepEqual(planned, scenario);
    assert.deepEqual(attempt, { transcript: '안녕하십니까', result: { verdict: 'demonstrated', evidence: '안녕하십니까' } });
    assert.equal(connections, 1);
    assert.deepEqual(calls, ['plan_speaking_lesson', 'plan_speaking_challenge', 'assess_challenge_turn']);
  } finally {
    controller.abort();
  }
});

test('retries unexpected script as Korean and only assesses usable transcripts', async () => {
  const controller = new AbortController();
  const audio = new Uint8Array(minPcmBytes).fill(42);
  const attempts = [
    { automatic: '你好', expected: clips.greeting, retry: Response.json({ transcription: { transcript: clips.greeting } }) },
    { automatic: 'こんにちは', expected: clips.name, retry: Response.json({ transcription: { transcript: clips.name } }) },
    { automatic: clips.help, expected: clips.help },
    { automatic: clips.greeting, expected: clips.greeting },
    { automatic: '你好', expected: '', retry: new Response(null, { status: 503 }) },
    { automatic: 'こんにちは', expected: '', retry: Response.json({ transcription: { transcript: '  ' } }) },
    { automatic: '안녕 你好', expected: clips.greeting, retry: Response.json({ transcription: { transcript: clips.greeting } }) },
    { automatic: 'こんにちは', expected: '', retry: Response.json({ transcription: { transcript: 'こんにちは' } }) },
  ];
  let turnIndex = 0;
  const retryRequests: unknown[] = [];
  const graded: number[] = [];
  const provider = createRealtimeProvider(
    { INWORLD_API_KEY: 'fake' },
    () => new FakeInworldSocket((socket, event) => {
      const attempt = attempts[turnIndex];
      if (event.type === 'session.update') {
        assert.deepEqual(event.session?.audio.input.transcription.prompts, ['안녕하세요', '한글']);
        socket.emit({ type: 'session.updated' });
      }
      if (event.type === 'input_audio_buffer.commit') sendTranscript(socket, attempt.automatic);
      if (event.type !== 'response.create') return;
      graded.push(turnIndex);
      const context = event.response?.instructions.split('\n').at(-2);
      assert.equal(JSON.parse(context ?? '{}').transcript, attempt.expected);
      const name = event.response?.tools?.[0].name;
      const result = name === 'assess_challenge_turn'
        ? { verdict: 'demonstrated', evidence: attempt.expected }
        : demonstrated(attempt.expected);
      sendToolResult(socket, event, result);
    }) as unknown as WebSocket,
    async (url, init) => {
      retryRequests.push({
        turnIndex, url, method: init?.method,
        authorization: new Headers(init?.headers).get('authorization'),
        body: JSON.parse(String(init?.body)),
      });
      return attempts[turnIndex].retry ?? new Response(null, { status: 500 });
    },
  );
  assert.ok(provider);
  const { goals: [goal] } = readLessonPlan(JSON.stringify(modelAgenda('beginner')), 'beginner');
  try {
    const room = provider.room(controller.signal);
    for (const [index, { expected }] of attempts.entries()) {
      turnIndex = index;
      const turn = index === 1
        ? await room.assessChallenge(audio, { goal, cue: scenario.cues[0], level: 'beginner' })
        : await room.evaluate(audio, {
          goal, level: 'beginner', previousReply: { english: '', korean: null, prompt: 'Try a greeting.' },
          discussing: false, recentDialogue: [],
        });
      assert.equal(turn.transcript, expected);
      assert.equal(turn.result?.evidence, expected || undefined);
    }
    assert.deepEqual(graded, [0, 1, 2, 3, 6]);
    assert.deepEqual(retryRequests, [0, 1, 4, 5, 6, 7].map((index) => ({
      turnIndex: index,
      url: 'https://api.inworld.ai/stt/v1/transcribe',
      method: 'POST',
      authorization: 'Basic fake',
      body: {
        transcribeConfig: {
          modelId: 'inworld/inworld-stt-1',
          audioEncoding: 'LINEAR16',
          sampleRateHertz: pcmSampleRate,
          numberOfChannels: 1,
          language: 'ko',
        },
        audioData: { content: Buffer.from(audio).toString('base64') },
      },
    })));
  } finally {
    controller.abort();
  }
});

test('HTTPS speech mode sends WAV, keeps English, and retries unexpected script as Korean', async () => {
  const controller = new AbortController();
  const audio = new Uint8Array(minPcmBytes).fill(42);
  const languages: (string | undefined)[] = [];
  const expected = [clips.help, clips.greeting];
  const transcripts = [clips.help, '你好', clips.greeting];
  let graded = 0;
  const provider = createRealtimeProvider(
    { INWORLD_API_KEY: 'fake', INWORLD_TRANSCRIPTION_TRANSPORT: 'https' },
    () => new FakeInworldSocket((socket, event) => {
      assert.ok(!event.type.startsWith('input_audio_buffer.'));
      if (event.type === 'session.update') socket.emit({ type: 'session.updated' });
      if (event.type === 'response.create') sendToolResult(socket, event, demonstrated(expected[graded++]));
    }) as unknown as WebSocket,
    async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      assert.equal(new Headers(init?.headers).get('authorization'), 'Basic fake');
      assert.equal(body.transcribeConfig.sampleRateHertz, pcmSampleRate);
      languages.push(body.transcribeConfig.language);
      const wav = Buffer.from(body.audioData.content, 'base64');
      assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
      assert.equal(wav.toString('ascii', 8, 12), 'WAVE');
      assert.equal(wav.readUInt32LE(24), pcmSampleRate);
      assert.equal(wav.readUInt16LE(22), 1);
      assert.equal(wav.readUInt16LE(34), 16);
      assert.equal(wav.readUInt32LE(40), audio.byteLength);
      assert.deepEqual(wav.subarray(44), Buffer.from(audio));
      return Response.json({ transcription: { transcript: transcripts.shift() } });
    },
  );
  assert.ok(provider);
  const { goals: [goal] } = readLessonPlan(JSON.stringify(modelAgenda('beginner')), 'beginner');
  try {
    const room = provider.room(controller.signal);
    for (const transcript of expected) {
      const turn = await room.evaluate(audio, {
        goal, level: 'beginner', previousReply: { english: '', korean: null, prompt: 'Try a greeting.' },
        discussing: false, recentDialogue: [],
      });
      assert.equal(turn.transcript, transcript);
    }
    assert.deepEqual(languages, [undefined, undefined, 'ko-KR']);
    assert.equal(graded, 2);
  } finally {
    controller.abort();
  }
});

test('the challenge keeps missed prompts active and reports a skipped skill accurately', async () => {
  let planned = 0;
  let assessments = 0;
  let voiceCalls = 0;
  const handler = createLessonHandler(fixtureProvider(() => ({
    async planChallenge(level, goals) {
      planned++;
      assert.equal(level, 'comfortable');
      assert.deepEqual(goals.map(({ id }) => id), ['goal-1', 'goal-3']);
      return scenario;
    },
    async assessChallenge(audio, context) {
      assessments++;
      return lessonRoom.assessChallenge(audio, context);
    },
  })), async (reply, emit, signal) => {
    voiceCalls++;
    await fixtureVoice(reply, emit, signal);
  });
  const session = await enter(handler, 'comfortable');
  assert.equal((await handler(challengeRequest(session, 'start'))).status, 409);
  const snapshot = await finishLesson(handler, session, 'goal-3');
  const stranger = await enter(handler);
  assert.equal((await handler(challengeRequest({ ...session, cookie: stranger.cookie }, 'start'))).status, 404);
  const begin = () => handler(challengeRequest(session, 'start')).then((response) => response.json() as Promise<ChallengeView>);
  const [first, duplicateStart] = await Promise.all([begin(), begin()]);
  assert.deepEqual(first, duplicateStart);
  assert.equal(planned, 1);
  assert.equal(first.status, 'active');
  assert.equal(first.turn, 1);
  assert.equal('results' in first, false);
  assert.equal((await handler(challengeTurn(session, 1))).status, 415);
  assert.equal((await handler(challengeTurn(session, 1, undefined, randomUUID(), true))).status, 400);
  assert.equal(assessments, 0);
  const answer = async (number: ChallengeTurn, speech: string, id?: string) => {
    const response = await handler(challengeTurn(session, number, speech, id));
    assert.ok(response.ok);
    return await response.json() as ChallengeView;
  };
  const silence = await answer(1, '');
  assert.equal(silence.status, 'active');
  assert.equal(silence.turn, 1);
  assert.equal(silence.transcript, null);
  assert.match(silence.reply.english, /recording again/);
  const question = await answer(1, clips.help);
  assert.equal(question.status, 'active');
  assert.equal(question.turn, 1);
  assert.match(question.reply.english, /what you remember/);
  const inventedEvidence = await answer(1, clips.badQuote);
  assert.equal(inventedEvidence.status, 'active');
  assert.equal(inventedEvidence.turn, 1);
  const id = randomUUID();
  const second = await answer(1, '안녕하십니까', id);
  assert.equal(second.status, 'active');
  assert.equal(second.turn, 2);
  assert.equal(second.transcript, '안녕하십니까');
  assert.equal('results' in second, false);
  assert.deepEqual(await answer(1, '안녕하십니까', id), second);
  assert.equal(assessments, 4);
  const finalId = randomUUID();
  const missed = await answer(2, "I don't know", finalId);
  assert.equal(missed.status, 'active');
  assert.equal(missed.turn, 2);
  assert.equal(missed.canSkip, true);
  assert.equal('results' in missed, false);
  assert.deepEqual(await answer(2, "I don't know", finalId), missed);
  const skipId = randomUUID();
  const skip = async (): Promise<ChallengeView> => {
    const response = await handler(challengeTurn(session, 2, undefined, skipId, true));
    assert.ok(response.ok);
    return response.json();
  };
  const final = await skip();
  assert.equal(final.status, 'complete');
  assert.deepEqual(final.results.map(({ outcome }) => outcome), ['independent', 'practice']);
  assert.equal(final.results[0].quote, '안녕하십니까');
  assert.equal(final.results[1].quote, null);
  assert.ok(final.results[1].example);
  assert.match(final.reply.english, /1 out of 2/);
  assert.deepEqual(await skip(), final);
  assert.deepEqual(await begin(), final);
  for (let replay = 0; replay < 2; replay++) {
    const response = await handler(new Request(new URL(final.audioPath, base), { headers: { Cookie: session.cookie } }));
    assert.deepEqual(new Uint8Array(await response.arrayBuffer()), new Uint8Array([1, 2, 3, 4]));
  }
  assert.equal(voiceCalls, 1);
  assert.equal(assessments, 5);
  const recap = await handler(new Request(base + '/' + session.sessionId + '/end', {
    method: 'POST', headers: { Cookie: session.cookie },
  })).then((response) => response.json());
  assert.deepEqual(recap, { completed: snapshot.completed, helpByGoal: snapshot.helpByGoal });
});

test('a correct retry of the final challenge prompt demonstrates both skills', async () => {
  const handler = createLessonHandler(fixtureProvider(), fixtureVoice);
  const session = await enter(handler);
  await finishLesson(handler, session);
  assert.ok((await handler(challengeRequest(session, 'start'))).ok);
  assert.ok((await handler(challengeTurn(session, 1, clips.greeting))).ok);
  const missed: ChallengeView = await handler(challengeTurn(session, 2, "I don't know")).then((r) => r.json());
  assert.equal(missed.status, 'active');
  assert.equal(missed.turn, 2);
  const retried: ChallengeView = await handler(challengeTurn(session, 2, clips.name)).then((r) => r.json());
  assert.equal(retried.status, 'complete');
  assert.deepEqual(retried.results.map(({ outcome, quote }) => ({ outcome, quote })), [
    { outcome: 'independent', quote: clips.greeting },
    { outcome: 'independent', quote: clips.name },
  ]);
});

test('a Hangul discussion keeps its context, can resume the exercise, and continues after the agenda', async () => {
  const hangulQuestion = 'How do I learn the characters in Korean?';
  const followUp = 'How do those two letters fit together?';
  const translation = 'How do I say thank you?';
  const hangulReply: Assessment = {
    verdict: 'discussion', evidence: null, english: 'Hangul letters are grouped into syllable blocks.',
    korean: 'ㄱ + ㅏ → 가', gaveExample: false,
  };
  const handler = createLessonHandler(fixtureProvider(() => ({
    async evaluate(audio, context) {
      const transcript = new TextDecoder().decode(audio).replace(/\0+$/, '').trim();
      if (transcript === hangulQuestion) return { transcript, result: hangulReply };
      if (transcript === followUp) {
        assert.equal(context.discussing, true);
        assert.ok(context.recentDialogue.some((item) => item.speaker === 'learner' && item.text === hangulQuestion));
        assert.equal(context.previousReply.korean, hangulReply.korean);
        return { transcript, result: { ...hangulReply, english: 'Put the consonant on the left and the vowel on the right.' } };
      }
      if (transcript === translation) {
        assert.equal(context.goal, null);
        return { transcript, result: { ...hangulReply, english: 'This is a polite way to thank someone.', korean: '감사합니다.' } };
      }
      return lessonRoom.evaluate(audio, context);
    },
  })), fixtureVoice);
  const session = await enter(handler);
  const say = async (goal: GoalId | null, transcript: string): Promise<SessionView> => {
    const response = await handler(turn(session, goal, transcript));
    assert.ok(response.ok);
    return response.json();
  };
  const first = await say('goal-1', hangulQuestion);
  assert.equal(first.discussing, true);
  assert.equal(first.reply.prompt, '');
  assert.equal(first.reply.korean, hangulReply.korean);
  const follow = await say('goal-1', followUp);
  assert.match(follow.reply.english, /consonant on the left/);
  assert.equal(follow.activeGoal, 'goal-1');
  assert.deepEqual(follow.helpByGoal, {});
  assert.deepEqual(follow.completed, []);

  const body = new FormData();
  body.set('kind', 'resume');
  body.set('goalId', 'goal-1');
  body.set('turnId', randomUUID());
  const resumed: SessionView = await handler(new Request(base + '/' + session.sessionId + '/turns', {
    method: 'POST', body, headers: { Cookie: session.cookie },
  })).then((response) => response.json());
  assert.equal(resumed.discussing, false);
  assert.equal(resumed.reply.prompt, session.view.agenda.goals[0].practice);
  await say('goal-1', clips.greeting);
  const completed = await say('goal-2', clips.name);
  const continued = await say(null, translation);
  assert.equal(continued.discussing, true);
  assert.equal(continued.activeGoal, null);
  assert.equal(continued.reply.korean, '감사합니다.');
  assert.deepEqual(continued.completed, completed.completed);
});

test('challenge setup and speech retry after provider errors, and closing discards late assessments', async () => {
  let plans = 0;
  let assessments = 0;
  let assessing: () => void = () => {};
  const inFlight = new Promise<void>((resolve) => { assessing = resolve; });
  let release: () => void = () => {};
  const hold = new Promise<void>((resolve) => { release = resolve; });
  const handler = createLessonHandler(fixtureProvider(() => ({
    async planChallenge() {
      if (++plans === 1) throw new Error('Temporary planning failure');
      return scenario;
    },
    async assessChallenge(audio, context) {
      if (++assessments === 1) throw new Error('Temporary assessment failure');
      assessing();
      await hold;
      return lessonRoom.assessChallenge(audio, context);
    },
  })), fixtureVoice);
  const session = await enter(handler);
  await finishLesson(handler, session);
  assert.equal((await handler(challengeRequest(session, 'start'))).status, 502);
  assert.ok((await handler(challengeRequest(session, 'start'))).ok);
  const id = randomUUID();
  assert.equal((await handler(challengeTurn(session, 1, clips.greeting, id))).status, 502);
  const retry = handler(challengeTurn(session, 1, clips.greeting, id));
  await inFlight;
  const close = () => handler(challengeRequest(session, 'end')).then((response) => response.json());
  assert.deepEqual(await close(), { status: 'ended' });
  release();
  assert.equal((await retry).status, 409);
  assert.deepEqual(await close(), { status: 'ended' });
  assert.deepEqual(await handler(challengeRequest(session, 'start')).then((response) => response.json()), { status: 'ended' });
  assert.equal((await handler(challengeTurn(session, 1, clips.greeting))).status, 409);
  assert.equal(assessments, 2);
});

test('Inworld checks spoken evidence while ElevenLabs streams the welcome early and caches it for replay', async () => {
  let connections = 0;
  let synthesizedReplies = 0;
  let plans = 0;
  let receivedOpeningMessage = false;
  let transcriptionCount = 0;
  let closed: FakeInworldSocket | undefined;
  let finishAudio: () => void = () => assert.fail('Tutor audio has not started.');
  const assessments = [clips.badQuote, clips.greeting];
  const voice = createElevenLabsVoice({
    ELEVENLABS_API_KEY: 'test-elevenlabs',
    ELEVENLABS_VOICE_ID: 'test-anna',
  }, async (url, init) => {
    synthesizedReplies++;
    assert.equal(url, 'https://api.elevenlabs.io/v1/text-to-speech/test-anna/stream?output_format=pcm_24000');
    assert.equal(new Headers(init?.headers).get('xi-api-key'), 'test-elevenlabs');
    assert.deepEqual(JSON.parse(String(init?.body)), {
      text: `[warmly] ${modelAgenda('beginner').opening} [encouraging] ${modelGoals[0].practice}`,
      model_id: 'eleven_v4',
    });
    return new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2]));
        finishAudio = () => {
          controller.enqueue(new Uint8Array([3, 4]));
          controller.close();
        };
      },
    }));
  });
  const provider = createRealtimeProvider({ INWORLD_API_KEY: 'fake' }, (url, headers) => {
    assert.match(url, /^wss:\/\/api\.inworld\.ai\/api\/v1\/realtime\/session\?key=/);
    assert.equal(headers.Authorization, 'Basic fake');
    connections++;
    const fixture = new FakeInworldSocket((socket, event) => {
      switch (event.type) {
        case 'session.update':
          assert.equal(event.session?.model, 'openai/gpt-6-luna');
          assert.equal(event.session?.text_generation_config?.reasoning.effort, 'NONE');
          assert.equal(event.session?.audio.input.turn_detection, null);
          assert.equal(event.session?.providerData.auto_tool_response, false);
          assert.deepEqual(event.session?.output_modalities, ['text']);
          assert.equal(event.session?.audio.output, undefined);
          socket.emit({ type: 'session.updated' });
          break;
        case 'input_audio_buffer.append':
          assert.equal(Buffer.from(event.audio ?? '', 'base64').length, minPcmBytes);
          break;
        case 'input_audio_buffer.commit':
          socket.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'earlier-turn', transcript: clips.greeting });
          sendTranscript(socket, assessments[transcriptionCount++]);
          break;
        case 'response.create':
          assert.equal(event.response?.tool_choice, 'required');
          if (event.response?.tools?.[0].name === 'plan_speaking_lesson') {
            assert.ok(receivedOpeningMessage, 'The first response needs a user message in the conversation.');
            plans++;
            assert.match(event.response.instructions, /beginner.*exactly 2/);
            sendToolResult(socket, event, modelAgenda('beginner'));
          } else {
            assert.match(event.response?.instructions ?? '', /"id":"goal-1".*"criterion":"Use a polite Korean greeting."/);
            sendToolResult(socket, event, demonstrated(clips.greeting));
          }
          break;
        case 'conversation.item.create':
          if (event.item?.type === 'message') {
            assert.equal(plans, 0);
            assert.equal(event.item.role, 'user');
            assert.deepEqual(event.item.content, [{ type: 'input_text', text: 'Prepare my Korean speaking lesson.' }]);
            receivedOpeningMessage = true;
          } else {
            assert.match(event.item?.call_id ?? '', /^call-(assess_speaking_goal|plan_speaking_lesson)$/);
          }
          break;
        default:
          assert.fail(`Unexpected event ${event.type}`);
      }
    });
    closed = fixture;
    return fixture as unknown as WebSocket;
  });
  const handler = createLessonHandler(provider, voice);
  const session = await enter(handler);
  const audioRequest = () => new Request(new URL(session.view.audioPath, base), { headers: { Cookie: session.cookie } });
  const opening = await handler(audioRequest());
  assert.equal(opening.headers.get('content-type'), pcmAudioType);
  const reader = opening.body!.getReader();
  assert.deepEqual(Array.from((await reader.read()).value!), [1, 2]);
  const replay = await handler(audioRequest());
  finishAudio();
  assert.deepEqual(Array.from(await replay.bytes()), [1, 2, 3, 4]);
  assert.deepEqual(Array.from((await reader.read()).value!), [3, 4]);
  assert.equal((await reader.read()).done, true);
  assert.equal(synthesizedReplies, 1);

  const forged = await handler(turn(session, 'goal-1', 'pcm', randomUUID(), pcmClip));
  assert.equal((await forged.json() as SessionView).completed.length, 0);
  const valid = await handler(turn(session, 'goal-1', 'pcm', randomUUID(), pcmClip));
  assert.equal((await valid.json() as SessionView).activeGoal, 'goal-2');
  assert.equal(connections, 1);
  assert.equal(plans, 1);

  await handler(new Request(`${base}/${session.sessionId}/end`, {
    method: 'POST', headers: { Cookie: session.cookie },
  }));
  assert.equal(closed?.readyState, WebSocket.CLOSED);
});

test('Realtime reconnects on a retry after the socket drops during transcription', async () => {
  let connections = 0;
  const provider = createRealtimeProvider({ INWORLD_API_KEY: 'fake' }, () => {
    const first = ++connections === 1;
    return new FakeInworldSocket((socket, event) => {
      if (event.type === 'session.update') socket.emit({ type: 'session.updated' });
      if (event.type === 'input_audio_buffer.commit') {
        if (first) socket.close();
        else sendTranscript(socket, clips.greeting);
      }
      if (event.type === 'response.create') {
        const isPlan = event.response?.tools?.[0].name === 'plan_speaking_lesson';
        sendToolResult(socket, event, isPlan ? modelAgenda('beginner') : demonstrated(clips.greeting));
      }
    }) as unknown as WebSocket;
  });
  const handler = createLessonHandler(provider, fixtureVoice);
  const session = await enter(handler);
  const id = randomUUID();
  assert.equal((await handler(turn(session, 'goal-1', 'pcm', id, pcmClip))).status, 502);
  const retry = await handler(turn(session, 'goal-1', 'pcm', id, pcmClip));
  assert.equal((await retry.json() as SessionView).activeGoal, 'goal-2');
  assert.equal(connections, 2);
});

test('a concurrent retry shares the original result and a stale recording receives the current goal', async () => {
  let evaluations = 0;
  let entered!: () => void;
  let release!: () => void;
  const started = new Promise<void>((resolve) => { entered = resolve; });
  const finish = new Promise<void>((resolve) => { release = resolve; });
  const handler = createLessonHandler(fixtureProvider(() => ({
    async evaluate() {
      evaluations++;
      entered();
      await finish;
      return { transcript: clips.greeting, result: demonstrated(clips.greeting) };
    },
  })), fixtureVoice);
  const session = await enter(handler);
  const id = randomUUID();
  const original = handler(turn(session, 'goal-1', clips.greeting, id));
  await started;
  const duplicate = handler(turn(session, 'goal-1', clips.greeting, id));
  const conflict = await handler(turn(session, 'goal-1', clips.greeting));
  assert.equal(conflict.status, 409);
  assert.match((await conflict.json()).error, /still processing/);
  release();
  const results = await Promise.all([original, duplicate]);
  assert.deepEqual(results.map((response) => response.status), [200, 200]);
  const [accepted, replayed] = await Promise.all(results.map((response) => response.json()));
  assert.deepEqual(accepted, replayed);
  assert.equal(accepted.completed.length, 1);
  assert.equal(evaluations, 1);

  const stale = await handler(turn(session, 'goal-1', clips.greeting));
  assert.equal(stale.status, 409);
  assert.equal((await stale.json()).view.activeGoal, 'goal-2');
  assert.equal(evaluations, 1);
});

test('runs the basic demo, English question, fresh Korean recall, three goals and recap', async () => {
  const handler = createLessonHandler(fixtureProvider(), fixtureVoice);
  const session = await enter(handler, 'basic');
  assert.equal(session.view.completed.length, 0);
  const accepted = new Set<string>();
  async function say(goal: GoalId, answer: string) {
    const response = await handler(turn(session, goal, answer));
    assert.equal(response.status, 200);
    const view = await response.json() as SessionView;
    assert.ok(!accepted.has(view.audioPath));
    accepted.add(view.audioPath);
    return view;
  }
  const explanation = await say('goal-1', clips.help);
  assert.equal(explanation.completed.length, 0);
  assert.equal(explanation.transcript, clips.help);
  assert.equal(explanation.reply.korean, '안녕하세요.');
  assert.equal((await say('goal-1', clips.greeting)).completed.length, 0);
  assert.equal((await say('goal-1', clips.greeting)).activeGoal, 'goal-2');
  assert.equal((await say('goal-2', clips.name)).activeGoal, 'goal-3');
  const final = await say('goal-3', clips.question);
  assert.equal(final.activeGoal, null);
  assert.equal(final.transcript, clips.question);
  assert.deepEqual(final.completed.map((item) => item.quote), [clips.greeting, clips.name, clips.question]);
  assert.equal(final.helpByGoal['goal-1'], 'Asked for an explanation.');
  assert.match(final.reply.english, /finished all your speaking goals/);
});

test('progress requires grounded Korean speech and remains zero on silence, invalid evidence, or hint', async () => {
  const handler = createLessonHandler(fixtureProvider(), fixtureVoice);
  const session = await enter(handler);
  assert.equal(session.view.transcript, undefined);
  for (const answer of [undefined, ' ', clips.badQuote]) {
    const response = await handler(turn(session, 'goal-1', answer));
    const view = await response.json() as SessionView;
    assert.equal(view.activeGoal, 'goal-1');
    assert.equal(view.completed.length, 0);
    assert.equal(view.transcript, answer === undefined ? undefined : answer.trim() || null);
  }
  const wrongFormat = await handler(turn(session, 'goal-1', 'hello', randomUUID(), new Blob(['hi'], { type: 'text/plain' })));
  assert.equal(wrongFormat.status, 415);
});

test('deduplicates retries, isolates browser sessions, and starts a clean room on re-entry', async () => {
  const handler = createLessonHandler(fixtureProvider(), fixtureVoice);
  const entryId = randomUUID();
  const session = await enter(handler, 'comfortable', entryId);
  assert.equal(session.view.agenda.goals.length, 4);
  assert.equal((await enter(handler, 'comfortable', entryId, session.cookie)).sessionId, session.sessionId);
  const turnId = randomUUID();
  const first = await handler(turn(session, 'goal-1', clips.greeting, turnId)).then((r) => r.json());
  const replay = await handler(turn(session, 'goal-1', clips.greeting, turnId)).then((r) => r.json());
  assert.deepEqual(replay, first);
  assert.equal((await handler(turn(session, 'goal-1', clips.greeting))).status, 409);
  assert.equal((await handler(turn({ ...session, cookie: '' }, 'goal-2', clips.name))).status, 404);
  const fresh = await enter(handler, 'basic', randomUUID(), session.cookie);
  assert.notEqual(fresh.sessionId, session.sessionId);
  assert.equal(fresh.view.completed.length, 0);
  assert.equal(fresh.view.activeGoal, 'goal-1');
});

test('switching levels gets a new agenda, while retries preserve the original agenda', async () => {
  const planRequests: LevelId[] = [];
  const handler = createLessonHandler(fixtureProvider(() => ({
    async plan(level) {
      planRequests.push(level);
      return lessonRoom.plan(level);
    },
  })), fixtureVoice);
  const entryId = randomUUID();
  const [comfortable, duplicate] = await Promise.all([
    enter(handler, 'comfortable', entryId),
    enter(handler, 'comfortable', entryId),
  ]);
  assert.equal(duplicate.sessionId, comfortable.sessionId);
  const beginner = await enter(handler, 'beginner', randomUUID(), comfortable.cookie);
  assert.notEqual(beginner.sessionId, comfortable.sessionId);
  assert.deepEqual(planRequests, ['comfortable', 'beginner']);
  assert.equal(comfortable.view.agenda.goals.length, 4);
  assert.equal(beginner.view.agenda.goals.length, 2);
  assert.notEqual(beginner.view.agenda.goals[0].title, comfortable.view.agenda.goals[0].title);
  assert.equal(beginner.view.reply.prompt, beginner.view.agenda.goals[0].practice);
  assert.deepEqual(Object.keys(beginner.view.agenda.goals[0]), ['id', 'title', 'practice']);
  const hint = await handler(turn(beginner, 'goal-1')).then((response) => response.json()) as SessionView;
  assert.equal(hint.reply.english, modelAgenda('beginner').goals[0].hint);
  assert.deepEqual(hint.agenda, beginner.view.agenda);
  assert.equal(hint.completed.length, 0);
});

test('rejects invalid generated agendas and lets the learner retry lesson setup', async () => {
  let attempts = 0;
  const handler = createLessonHandler(fixtureProvider(() => ({
    async plan(level) {
      if (++attempts === 1) return readLessonPlan(JSON.stringify(modelAgenda('comfortable')), level);
      return lessonRoom.plan(level);
    },
  })), fixtureVoice);
  const entryId = randomUUID();
  const invalid = await handler(entryRequest('beginner', entryId));
  assert.equal(invalid.status, 502);
  assert.equal(invalid.headers.get('set-cookie'), null);
  assert.equal((await enter(handler, 'beginner', entryId)).view.agenda.goals.length, 2);
});

test('restricted lesson planning reports the specific invalid field without exposing model text', async () => {
  const privateText = 'private learner note must not appear in diagnostics';
  const valid = modelAgenda('beginner');
  const cases = [
    { output: `{"title":"${privateText}",`, error: /Invalid JSON \(starts with object: true, ends with object: false\)/ },
    { output: JSON.stringify({ ...valid, title: privateText, goals: valid.goals.slice(0, 1) }), error: /Expected 2 speaking goals for beginner; received 1/ },
    { output: JSON.stringify({ ...valid, title: privateText, goals: [{ ...valid.goals[0], hint: undefined }, valid.goals[1]] }), error: /goals\[0\]\.hint must be a string/ },
    { output: JSON.stringify({ ...valid, opening: privateText.repeat(10) }), error: /opening has \d+ characters; maximum 250/ },
    { output: JSON.stringify({ ...valid, title: privateText, goals: [{ ...valid.goals[0], example: 'Hello' }, valid.goals[1]] }), error: /goals\[0\]\.example must include Hangul/ },
  ];
  for (const { output, error } of cases) {
    const controller = new AbortController();
    const provider = createRealtimeProvider({ INWORLD_API_KEY: 'fake' }, () => new FakeInworldSocket((socket, event) => {
      if (event.type === 'session.update') socket.emit({ type: 'session.updated' });
      if (event.type !== 'response.create' || !event.response) return;
      if (event.response.tools) {
        socket.emit({ type: 'error', error: { message: 'Tool calling is currently restricted on your plan.' } });
        return;
      }
      const response = { id: 'lesson-plan', metadata: event.response.metadata };
      socket.emit({ type: 'response.created', response });
      socket.emit({ type: 'response.output_text.done', response_id: response.id, text: output });
      socket.emit({ type: 'response.done', response: { ...response, status: 'completed' } });
    }) as unknown as WebSocket);
    assert.ok(provider);
    try {
      await assert.rejects(provider.room(controller.signal).plan('beginner'), (reason: Error) => {
        assert.match(reason.message, /plan_speaking_lesson.*structured text/);
        assert.match(reason.message, error);
        assert.ok(!reason.message.includes(privateText));
        return true;
      });
    } finally { controller.abort(); }
  }
});

test('closing an active room aborts assessment and does not allow a late result to advance', async () => {
  const handler = createLessonHandler(fixtureProvider((signal) => ({
    async evaluate() {
      markStarted();
      await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }));
      return { transcript: clips.greeting, result: demonstrated(clips.greeting) };
    },
  })), fixtureVoice);
  let markStarted: () => void = () => {};
  const started = new Promise<void>((resolve) => { markStarted = resolve; });
  const session = await enter(handler);
  const late = handler(turn(session, 'goal-1', clips.greeting));
  await started;
  assert.equal((await handler(turn(session, 'goal-1', clips.greeting))).status, 409);
  const response = await handler(new Request(`${base}/${session.sessionId}/end`, {
    method: 'POST', headers: { Cookie: session.cookie },
  }));
  const recap = await response.json() as Recap;
  assert.equal(recap.completed.length, 0);
  assert.equal((await late).status, 409);
});

test('voice retry uses the accepted reply and leaves assessment unchanged', async () => {
  let audioCalls = 0;
  const handler = createLessonHandler(fixtureProvider(), async (_reply, emit) => {
    if (++audioCalls === 1) throw new Error('Temporary voice failure');
    emit(new Uint8Array([4, 5, 6, 7]));
  });
  const session = await enter(handler);
  const view = await handler(turn(session, 'goal-1', clips.greeting)).then((r) => r.json()) as SessionView;
  assert.equal(view.completed.length, 1);
  const audio = () => handler(new Request('http://localhost' + view.audioPath, { headers: { Cookie: session.cookie } }));
  await assert.rejects((await audio()).arrayBuffer(), /Temporary voice failure/);
  const replay = await audio();
  assert.equal(replay.headers.get('content-type'), pcmAudioType);
  assert.deepEqual(await replay.bytes(), new Uint8Array([4, 5, 6, 7]));
  assert.deepEqual(await (await audio()).bytes(), new Uint8Array([4, 5, 6, 7]));
  assert.equal(audioCalls, 2);
  const opened = await handler(new Request(`${base}/${session.sessionId}/end`, { method: 'POST', headers: { Cookie: session.cookie } }));
  assert.equal(((await opened.json()) as Recap).completed.length, 1);
});

test('opening a lesson requires an Inworld key', async () => {
  const handler = createLessonHandler(createRealtimeProvider({}), fixtureVoice);
  const response = await handler(entryRequest('beginner'));
  assert.equal(response.status, 503);
  assert.match(await response.text(), /Inworld API key/);
});

test('opening a lesson requires an ElevenLabs key and voice ID', async () => {
  for (const env of [{ ELEVENLABS_API_KEY: 'test' }, { ELEVENLABS_VOICE_ID: 'test' }]) {
    const handler = createLessonHandler(fixtureProvider(), createElevenLabsVoice(env));
    const response = await handler(entryRequest('beginner'));
    assert.equal(response.status, 503);
    assert.match(await response.text(), /ElevenLabs API key.*voice ID/);
  }
});

test('coaching adds delivery cues only to the synthesized speech', async () => {
  const delivered: string[] = [];
  const voice = createElevenLabsVoice({ ELEVENLABS_API_KEY: 'test', ELEVENLABS_VOICE_ID: 'test' }, async (_url, init) => {
    delivered.push(JSON.parse(String(init?.body)).text);
    return new Response(new Uint8Array([1, 2]));
  });
  const handler = createLessonHandler(fixtureProvider(), voice);
  const session = await enter(handler);
  for (const answer of [clips.help, clips.greeting]) {
    const view = await handler(turn(session, 'goal-1', answer)).then((response) => response.json()) as SessionView;
    assert.equal(view.completed.length, 0);
    assert.deepEqual(Object.keys(view.reply), ['english', 'korean', 'prompt']);
    assert.doesNotMatch(JSON.stringify(view.reply), /\[(?:gently|encouraging)\]/);
    const audio = await handler(new Request(new URL(view.audioPath, base), { headers: { Cookie: session.cookie } }));
    assert.deepEqual(await audio.bytes(), new Uint8Array([1, 2]));
  }
  assert.deepEqual(delivered, [
    '[warmly] Here’s a polite greeting. 안녕하세요.',
    `[encouraging] Good practice. Now try it once more from memory. ${modelGoals[0].practice}`,
  ]);
});

test('records opening, trimmed speech, hint, and stripped tutor replies in server history', async () => {
  const handler = createLessonHandler(fixtureProvider(() => ({
    async evaluate(audio, context) {
      const evaluated = await lessonRoom.evaluate(audio, context);
      if (evaluated.transcript === clips.help && evaluated.result) {
        return {
          transcript: `  ${clips.help}  `,
          result: { ...evaluated.result, english: `[gently] ${evaluated.result.english}` },
        };
      }
      return evaluated;
    },
  })), fixtureVoice);

  const session = await enter(handler);
  assert.equal(session.view.messages.length, 1);
  assert.equal(session.view.messages[0].speaker, 'tutor');
  assert.deepEqual(Object.keys(session.view.messages[0].reply), ['english', 'korean', 'prompt']);
  assert.deepEqual(session.view.messages[0].reply, session.view.reply);

  const hintView = await handler(turn(session, 'goal-1')).then((r) => r.json()) as SessionView;
  assert.equal(hintView.messages.length, 3);
  assert.equal(hintView.messages[0].id, session.view.messages[0].id);
  assert.deepEqual(
    hintView.messages.slice(1).map((m) => (m.speaker === 'learner' ? { speaker: m.speaker, text: m.text, kind: m.kind } : m.speaker)),
    [{ speaker: 'learner', text: 'Asked for a hint', kind: 'hint' }, 'tutor'],
  );

  const explanationView = await handler(turn(session, 'goal-1', clips.help)).then((r) => r.json()) as SessionView;
  assert.equal(explanationView.messages.length, 5);
  const learnerSpeech = explanationView.messages[3];
  assert.equal(learnerSpeech.speaker, 'learner');
  assert.equal(learnerSpeech.kind, 'speech');
  assert.equal(learnerSpeech.text, clips.help);
  const tutorReply = explanationView.messages[4];
  assert.equal(tutorReply.speaker, 'tutor');
  assert.equal(tutorReply.reply.korean, '안녕하세요.');
  assert.deepEqual(Object.keys(tutorReply.reply), ['english', 'korean', 'prompt']);
  assert.doesNotMatch(JSON.stringify(explanationView.messages), /\[(?:warmly|gently|encouraging)\]/);

  const ids = explanationView.messages.map((message: ChatMessage) => message.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(ids.slice(0, 3), hintView.messages.map((m) => m.id));
});

test('appends post-lesson challenge opening, learner speech, and tutor replies to the same stream', async () => {
  const handler = createLessonHandler(fixtureProvider(), fixtureVoice);
  const session = await enter(handler);
  const lessonEnd = await finishLesson(handler, session);
  const lessonCount = lessonEnd.messages.length;
  assert.equal(lessonCount, 5);

  const started = await handler(challengeRequest(session, 'start')).then((r) => r.json()) as Extract<ChallengeView, { status: 'active' }>;
  assert.equal(started.status, 'active');
  assert.equal(started.messages.length, lessonCount + 1);
  assert.deepEqual(started.messages.slice(0, lessonCount), lessonEnd.messages);
  const challengeOpening = started.messages[lessonCount];
  assert.equal(challengeOpening.speaker, 'tutor');
  assert.deepEqual(challengeOpening.reply, started.reply);

  const question = await handler(challengeTurn(session, 1, clips.help)).then((r) => r.json()) as Extract<ChallengeView, { status: 'active' }>;
  assert.equal(question.messages.length, lessonCount + 3);
  assert.deepEqual(
    question.messages.slice(lessonCount + 1).map((m) => (m.speaker === 'learner' ? { text: m.text, kind: m.kind } : m.reply)),
    [{ text: clips.help, kind: 'speech' }, question.reply],
  );

  const turn1 = await handler(challengeTurn(session, 1, clips.greeting)).then((r) => r.json()) as Extract<ChallengeView, { status: 'active' }>;
  assert.equal(turn1.turn, 2);
  assert.equal(turn1.messages.length, lessonCount + 5);

  const completed = await handler(challengeTurn(session, 2, clips.name)).then((r) => r.json()) as Extract<ChallengeView, { status: 'complete' }>;
  assert.equal(completed.status, 'complete');
  assert.equal(completed.messages.length, lessonCount + 7);
  const lastMessage = completed.messages.at(-1)!;
  assert.equal(lastMessage.speaker, 'tutor');
  assert.deepEqual(lastMessage.reply, completed.reply);

  const endedChallenge = await handler(challengeRequest(session, 'end')).then((r) => r.json()) as ChallengeView;
  assert.deepEqual(endedChallenge, { status: 'ended' });
});

test('preserves history idempotency, snapshot immutability, blank transcript filtering, and clean end state', async () => {
  const handler = createLessonHandler(fixtureProvider(() => ({
    async evaluate(audio, context) {
      const evaluated = await lessonRoom.evaluate(audio, context);
      if (!evaluated.transcript) return { transcript: '   ', result: null };
      return evaluated;
    },
    async assessChallenge(audio, context) {
      const assessed = await lessonRoom.assessChallenge(audio, context);
      if (!assessed.transcript) return { transcript: '   ', result: null };
      return assessed;
    },
  })), fixtureVoice);

  const entryId = randomUUID();
  const [session, duplicateEntry] = await Promise.all([
    enter(handler, 'beginner', entryId),
    enter(handler, 'beginner', entryId),
  ]);
  assert.deepEqual(duplicateEntry.view.messages, session.view.messages);
  assert.equal(session.view.messages.length, 1);

  const sequentialEntry = await enter(handler, 'beginner', entryId, session.cookie);
  assert.deepEqual(sequentialEntry.view.messages, session.view.messages);

  const blankLessonId = randomUUID();
  const blankLessonView = await handler(turn(session, 'goal-1', '   ', blankLessonId)).then((r) => r.json()) as SessionView;
  assert.equal(blankLessonView.messages.length, 2);
  assert.equal(blankLessonView.messages[1].speaker, 'tutor');
  assert.equal(blankLessonView.messages.some((m) => m.speaker === 'learner'), false);

  const turn1Id = randomUUID();
  const turn1View = await handler(turn(session, 'goal-1', clips.greeting, turn1Id)).then((r) => r.json()) as SessionView;
  const turn1Snapshot = structuredClone(turn1View);
  assert.equal(turn1View.messages.length, 4);

  const turn2View = await handler(turn(session, 'goal-2', clips.name)).then((r) => r.json()) as SessionView;
  assert.equal(turn2View.messages.length, 6);
  assert.deepEqual(turn1View.messages, turn1Snapshot.messages);

  const retriedTurn1 = await handler(turn(session, 'goal-1', clips.greeting, turn1Id)).then((r) => r.json()) as SessionView;
  assert.deepEqual(retriedTurn1, turn1Snapshot);

  const challengeStart = await handler(challengeRequest(session, 'start')).then((r) => r.json()) as Extract<ChallengeView, { status: 'active' }>;
  assert.equal(challengeStart.messages.length, 7);

  const blankChallengeView = await handler(challengeTurn(session, 1, '   ')).then((r) => r.json()) as Extract<ChallengeView, { status: 'active' }>;
  assert.equal(blankChallengeView.messages.length, 8);
  assert.equal(blankChallengeView.messages.at(-1)?.speaker, 'tutor');

  const challengeTurn1Id = randomUUID();
  const challengeTurn1 = await handler(challengeTurn(session, 1, clips.greeting, challengeTurn1Id)).then((r) => r.json()) as Extract<ChallengeView, { status: 'active' }>;
  const challengeTurn1Snapshot = structuredClone(challengeTurn1);
  assert.equal(challengeTurn1.messages.length, 10);

  const challengeTurn2 = await handler(challengeTurn(session, 2, clips.name)).then((r) => r.json()) as Extract<ChallengeView, { status: 'complete' }>;
  assert.equal(challengeTurn2.messages.length, 12);
  assert.deepEqual(challengeTurn1.messages, challengeTurn1Snapshot.messages);

  const retriedChallenge1 = await handler(challengeTurn(session, 1, clips.greeting, challengeTurn1Id)).then((r) => r.json()) as ChallengeView;
  assert.deepEqual(retriedChallenge1, challengeTurn1Snapshot);

  assert.deepEqual(await handler(challengeRequest(session, 'end')).then((r) => r.json()), { status: 'ended' });
  assert.deepEqual(await handler(challengeRequest(session, 'start')).then((r) => r.json()), { status: 'ended' });

  const recap = await handler(new Request(`${base}/${session.sessionId}/end`, {
    method: 'POST', headers: { Cookie: session.cookie },
  })).then((r) => r.json()) as Recap;
  assert.deepEqual(Object.keys(recap), ['completed', 'helpByGoal']);
  assert.equal(recap.completed.length, 2);
  const afterEnd = await handler(challengeRequest(session, 'start'));
  assert.equal(afterEnd.status, 409);
  assert.deepEqual(await afterEnd.json(), { error: 'This lesson has ended.' });
});
