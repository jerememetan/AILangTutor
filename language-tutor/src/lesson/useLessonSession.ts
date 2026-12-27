import { useEffect, useRef, useState } from 'react';
import { emptyChatHistory, updateChatHistory } from './chatHistory';
import { koreanTutorId } from './lesson-contract';
import type { ChallengeTurn, ChallengeView, GoalId, LevelId, OpenLesson, Recap, SessionView } from './lesson-contract';
import type { AvatarActionOutcome, AvatarState } from './room-state';
import { accountFetch } from '../account/client';

const endpoint = '/api/lesson/sessions';
const turnTimeoutMs = 100_000;
const setupTimeoutMs = 90_000;
type PendingTurn = { id: string; goal: GoalId | null } & (
  | { kind: 'speech'; transcript: string; draftId?: string }
  | { kind: 'hint' | 'resume' }
);
type MessageDraft = { text: string; draftId?: string; original?: string };
type LessonAction =
  | { type: 'lesson-turn'; turn: PendingTurn }
  | { type: 'whiteboard'; open: boolean }
  | { type: 'challenge-start' }
  | { type: 'challenge-end' }
  | { type: 'challenge-turn'; id: string; turn: ChallengeTurn; message?: MessageDraft };

function actionRequest(action: LessonAction): { path: string; body?: FormData } {
  if (action.type === 'whiteboard') return { path: action.open ? 'whiteboard/open' : 'whiteboard/close' };
  if (action.type === 'challenge-start') return { path: 'challenge/start' };
  if (action.type === 'challenge-end') return { path: 'challenge/end' };

  const body = new FormData();
  if (action.type === 'challenge-turn') {
    body.set('turnId', action.id);
    body.set('turn', String(action.turn));
    if (action.message) {
      body.set('transcript', action.message.text);
      if (action.message.draftId) body.set('draftId', action.message.draftId);
    }
    else body.set('kind', 'skip');
    return { path: 'challenge/turns', body };
  }
  const { id, goal, kind } = action.turn;
  body.set('turnId', id);
  if (goal) body.set('goalId', goal);
  body.set('kind', kind);
  if (kind === 'speech') {
    body.set('transcript', action.turn.transcript);
    if (action.turn.draftId) body.set('draftId', action.turn.draftId);
  }
  return { path: 'turns', body };
}

class LessonRequestError extends Error {
  readonly status: number;
  readonly currentView?: SessionView | ChallengeView;

  constructor(status: number, message: string, currentView?: SessionView | ChallengeView) {
    super(message);
    this.status = status;
    this.currentView = currentView;
  }
}

async function readJson<T>(response: Response): Promise<T> {
  if (response.ok) return response.json();
  const body = await response.json().catch(() => null);
  throw new LessonRequestError(response.status, body?.error ?? 'The lesson connection was interrupted. Try again.', body?.view);
}

export function useLessonSession(level: LevelId) {
  const [entryId, setEntryId] = useState(() => crypto.randomUUID());
  const [view, setView] = useState<SessionView | null>(null);
  const [recap, setRecap] = useState<Recap | null>(null);
  const [history, setHistory] = useState(emptyChatHistory);
  const [challenge, setChallenge] = useState<ChallengeView | null>(null);
  const [challengeVisible, setChallengeVisible] = useState(false);
  const [pending, setPending] = useState(false);
  const [roomExpired, setRoomExpired] = useState(false);
  const [error, setError] = useState('');
  const [learningNotesPending, setLearningNotesPending] = useState(false);
  const [failedReceipt, setFailedReceipt] = useState<{ id: string; outcome: AvatarActionOutcome } | null>(null);
  const [failedAction, setFailedAction] = useState<LessonAction['type'] | null>(null);
  const [draft, setDraft] = useState<MessageDraft>({ text: '' });
  const [transcribing, setTranscribing] = useState(false);
  const [transcriptionFailed, setTranscriptionFailed] = useState(false);
  const transcription = useRef<AbortController | null>(null);
  const recordingRetry = useRef<{ audio: Blob; draftId: string } | null>(null);
  const id = useRef<string | null>(null);
  const request = useRef<AbortController | null>(null);
  const retryAction = useRef<LessonAction | null>(null);
  const ended = useRef(false);

  function updateMessages(view: SessionView | Exclude<ChallengeView, { status: 'ended' }>, askedForHint = false) {
    setHistory((previous) => updateChatHistory(previous, view, askedForHint));
  }

  useEffect(() => {
    const controller = new AbortController();
    const close = () => {
      controller.abort();
      request.current?.abort();
      transcription.current?.abort();
      request.current = null;
      retryAction.current = null;
      if (!id.current) return;
      void accountFetch(`${endpoint}/${id.current}/end`, { method: 'POST', keepalive: true }).catch(() => {});
      id.current = null;
    };
    // Strict Mode cleans up the first mount before the browser needs to open a room.
    void Promise.resolve().then(async () => {
      if (controller.signal.aborted) return;
      const timeout = AbortSignal.timeout(setupTimeoutMs);
      try {
        const opened = await accountFetch(endpoint, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ tutorId: koreanTutorId, level, entryId }),
          signal: AbortSignal.any([controller.signal, timeout]),
        }).then(readJson<OpenLesson>);
        if (controller.signal.aborted || ended.current) {
          void accountFetch(`${endpoint}/${opened.sessionId}/end`, { method: 'POST', keepalive: true }).catch(() => {});
          return;
        }
        id.current = opened.sessionId;
        setView(opened.view);
        updateMessages(opened.view);
      } catch (reason) {
        if (!controller.signal.aborted && !ended.current) {
          setError(timeout.aborted ? 'Lesson setup took too long. Try again.'
            : reason instanceof Error ? reason.message : 'The lesson could not start.');
        }
      }
    });
    return close;
  }, [entryId, level]);

  async function send(action: LessonAction) {
    if (!id.current || request.current || transcription.current || ended.current) return;
    const controller = new AbortController();
    const timeout = AbortSignal.timeout(turnTimeoutMs);
    request.current = controller;
    setPending(true);
    setError('');
    setFailedAction(null);
    const messageTurn = action.type === 'challenge-turn' && Boolean(action.message) ||
      action.type === 'lesson-turn' && action.turn.kind === 'speech';
    retryAction.current = null;
    try {
      const { path, body } = actionRequest(action);
      const response = await accountFetch(`${endpoint}/${id.current}/${path}`, {
        method: 'POST', body, signal: AbortSignal.any([controller.signal, timeout]),
      });
      const learningNotes = response.headers.get('X-Verba-Learning-Notes');
      if (action.type === 'lesson-turn' || action.type === 'whiteboard') {
        const next = await readJson<SessionView>(response);
        if (!controller.signal.aborted && !ended.current) {
          setView(next);
          if (action.type === 'lesson-turn') updateMessages(next, action.turn.kind === 'hint');
        }
      } else {
        const next = await readJson<ChallengeView>(response);
        if (!controller.signal.aborted && !ended.current) {
          setChallenge(next);
          setChallengeVisible(next.status !== 'ended');
          if (next.status !== 'ended') updateMessages(next);
        }
      }
      if (!controller.signal.aborted && !ended.current) {
        if (learningNotes) setLearningNotesPending(learningNotes === 'pending');
        if (messageTurn) setDraft({ text: '' });
      }
    } catch (reason) {
      if (controller.signal.aborted || ended.current) return;
      if (reason instanceof LessonRequestError && reason.status === 409 && reason.currentView) {
        const current = reason.currentView;
        if (action.type === 'lesson-turn' && 'agenda' in current) {
          setView(current);
          updateMessages(current);
        } else if (action.type === 'challenge-turn' && 'status' in current) {
          setChallenge(current);
          setChallengeVisible(current.status !== 'ended');
          if (current.status !== 'ended') updateMessages(current);
        }
        setDraft((current) => ({ text: current.text }));
        setError(reason.message);
        return;
      }
      const expired = reason instanceof LessonRequestError && reason.status === 404;
      const canRetry = !(reason instanceof LessonRequestError && [400, 404, 409, 413, 415, 429].includes(reason.status));
      setRoomExpired(expired);
      retryAction.current = canRetry ? action : null;
      setFailedAction(canRetry ? action.type : null);
      if (reason instanceof LessonRequestError && reason.status === 409) setDraft((current) => ({ text: current.text }));
      setError(timeout.aborted ? (messageTurn ? 'Sending took too long. Retry this turn to check whether it was received.' : 'That request took too long. Try again.')
        : reason instanceof Error ? reason.message : 'The turn could not be sent.');
    } finally {
      if (request.current === controller) {
        request.current = null;
        setPending(false);
      }
    }
  }

  function submit() {
    if (view?.activeGoal) lessonControl('hint');
  }

  function submitDraft() {
    // An unacknowledged result may have advanced the server. Resolve it before starting another turn.
    if (retryAction.current || roomExpired || transcribing || !draft.text.trim()) return;
    if (challengeVisible) {
      if (challenge?.status === 'active') {
        void send({ type: 'challenge-turn', id: crypto.randomUUID(), turn: challenge.turn, message: { ...draft } });
      }
    } else if (view) {
      void send({ type: 'lesson-turn', turn: { id: crypto.randomUUID(), goal: view.activeGoal, kind: 'speech', transcript: draft.text, draftId: draft.draftId } });
    }
  }

  function discardDraft() {
    transcription.current?.abort();
    transcription.current = null;
    recordingRetry.current = null;
    setTranscribing(false);
    setTranscriptionFailed(false);
    setDraft({ text: '' });
    setError('');
  }

  async function transcribeRecording(audio: Blob, draftId: string = crypto.randomUUID()) {
    if (!id.current || request.current || ended.current || roomExpired || retryAction.current) return;
    transcription.current?.abort();
    const controller = new AbortController();
    const timeout = AbortSignal.timeout(turnTimeoutMs);
    transcription.current = controller;
    recordingRetry.current = { audio, draftId };
    setTranscribing(true);
    setTranscriptionFailed(false);
    setDraft({ text: '' });
    setError('');
    const body = new FormData();
    body.set('draftId', draftId);
    body.set('audio', audio, 'learner-audio');
    if (challengeVisible && challenge?.status === 'active') body.set('turn', String(challenge.turn));
    else body.set('goalId', view?.activeGoal ?? '');
    try {
      const result = await accountFetch(`${endpoint}/${id.current}/transcriptions`, {
        method: 'POST', body, signal: AbortSignal.any([controller.signal, timeout]),
      }).then(readJson<{ draftId: string; transcript: string }>);
      if (transcription.current !== controller || controller.signal.aborted || ended.current) return;
      setDraft({ text: result.transcript, original: result.transcript, draftId: result.draftId });
      recordingRetry.current = null;
      if (!result.transcript) setError('Couldn’t hear that clearly. Record again, or type your message.');
    } catch (reason) {
      if (controller.signal.aborted || transcription.current !== controller || ended.current) return;
      setTranscriptionFailed(true);
      if (reason instanceof LessonRequestError && reason.status === 404) setRoomExpired(true);
      setError(timeout.aborted ? 'Transcription took too long. Retry it, record again, or type your message.'
        : reason instanceof Error ? reason.message : 'Couldn’t transcribe that recording.');
    } finally {
      if (transcription.current === controller) {
        transcription.current = null;
        setTranscribing(false);
      }
    }
  }

  function lessonControl(kind: 'hint' | 'resume') {
    if (view?.activeGoal && !challengeVisible && !retryAction.current && !roomExpired) {
      void send({ type: 'lesson-turn', turn: { id: crypto.randomUUID(), goal: view.activeGoal, kind } });
    }
  }

  function setWhiteboardOpen(open: boolean) {
    if (view?.roomState && view.roomState.whiteboard.open !== open && !challengeVisible && !retryAction.current && !roomExpired) {
      void send({ type: 'whiteboard', open });
    }
  }

  async function reportAvatarAction(actionId: string, outcome: AvatarActionOutcome) {
    const session = id.current;
    setFailedReceipt(null);
    const body = JSON.stringify({ id: actionId, outcome });
    for (let attempt = 0; attempt < 3 && session && id.current === session && !ended.current; attempt++) {
      try {
        const response = await accountFetch(`${endpoint}/${session}/avatar/action`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body, signal: AbortSignal.timeout(4000),
        });
        if (response.status >= 400 && response.status < 500) break;
        const avatar = await readJson<AvatarState>(response);
        if (id.current !== session || ended.current) return;
        setView((current) => current?.roomState.avatar?.action.id === actionId
          ? { ...current, roomState: { ...current.roomState, avatar } } : current);
        return;
      } catch {
        // The acknowledgement is idempotent on the server.
      }
    }
    if (session && id.current === session && !ended.current) setFailedReceipt({ id: actionId, outcome });
  }

  function skipChallengeTurn() {
    if (challengeVisible && challenge?.status === 'active' && challenge.canSkip && !retryAction.current && !roomExpired) {
      void send({ type: 'challenge-turn', id: crypto.randomUUID(), turn: challenge.turn });
    }
  }

  function startChallenge() {
    if (view && !view.activeGoal && !recap && !challenge && !retryAction.current && !roomExpired) {
      discardDraft();
      void send({ type: 'challenge-start' });
    }
  }

  function restartLesson() {
    if (!roomExpired) return;
    discardDraft();
    setView(null);
    setHistory(emptyChatHistory);
    setChallenge(null);
    setChallengeVisible(false);
    setRoomExpired(false);
    setError('');
    setLearningNotesPending(false);
    setEntryId(crypto.randomUUID());
  }

  function endChallenge() {
    if (challenge?.status !== 'active') return;
    discardDraft();
    request.current?.abort();
    request.current = null;
    setChallenge({ status: 'ended' });
    setChallengeVisible(false);
    void send({ type: 'challenge-end' });
  }

  function end() {
    if (ended.current) return;
    ended.current = true;
    discardDraft();
    request.current?.abort();
    request.current = null;
    retryAction.current = null;
    setPending(false);
    setError('');
    setFailedAction(null);
    setRoomExpired(false);
    setChallengeVisible(false);
    setChallenge(null);
    setRecap({ completed: view?.completed ?? [], helpByGoal: view?.helpByGoal ?? {} });
    const session = id.current;
    id.current = null;
    if (!session) return;
    void accountFetch(`${endpoint}/${session}/end`, { method: 'POST', keepalive: true })
      .then(async (response) => {
        const result = await readJson<Recap>(response);
        const learningNotes = response.headers.get('X-Verba-Learning-Notes');
        if (learningNotes) setLearningNotesPending(learningNotes === 'pending');
        setRecap(result);
      }).catch(() => {});
  }

  return {
    draft, transcribing, transcriptionFailed, transcribeRecording, submitDraft, discardDraft,
    setDraftText: (text: string) => {
      if (request.current || transcription.current || retryAction.current || ended.current) return;
      recordingRetry.current = null;
      setTranscriptionFailed(false);
      setDraft((current) => ({ ...current, text }));
      setError('');
    },
    retryTranscription: () => {
      const clip = recordingRetry.current;
      if (clip) void transcribeRecording(clip.audio, clip.draftId);
    },
    view, recap, messages: history.messages, pending, error, learningNotesPending, failedAction, submit, end, challenge, challengeVisible,
    failedReceipt, startChallenge, endChallenge, skipChallengeTurn, setWhiteboardOpen, reportAvatarAction, resumeLesson: () => lessonControl('resume'),
    roomExpired, restartLesson,
    showChallengeResults: () => { if (challenge?.status === 'complete') setChallengeVisible(true); },
    backToLessonRecap: () => setChallengeVisible(false),
    retry: () => {
      if (retryAction.current) void send(retryAction.current);
      else if (!id.current && !ended.current) {
        setError('');
        setHistory(emptyChatHistory);
        setEntryId(crypto.randomUUID());
      }
    },
  };
}
