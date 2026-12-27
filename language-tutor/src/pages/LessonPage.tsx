import { lazy, Suspense, useEffect, useState } from 'react';
import { Link, useOutletContext, useSearchParams } from 'react-router';
import { ArrowLeft, ArrowUp, Captions, Check, CircleHelp, ListChecks, LoaderCircle, MessageSquare, Mic, MicOff, PhoneOff, Play, Presentation, RotateCcw, Volume2, VolumeX, X } from 'lucide-react';
import ChatHistoryPanel from '../components/ChatHistoryPanel';
import LessonDock, { LessonDockButton } from '../components/LessonDock';
import TutorAvatar from '../components/TutorAvatar';
import type { ModelStatus } from '../components/VrmAvatar';
import { getLevel } from '../data/levels';
import { tutorBackdrops } from '../data/tutorBackdrops';
import type { Tutor } from '../data/tutors';
import { koreanTutorId } from '../lesson/lesson-contract';
import type { ChallengeView, LevelId, Recap } from '../lesson/lesson-contract';
import { useLearnerAudio } from '../lesson/useLearnerAudio';
import { useLessonSession } from '../lesson/useLessonSession';
import { useStreamingTutorAudio } from '../lesson/useStreamingTutorAudio';
import TutorCaption from '../lesson/TutorCaption';
import KoreanReading from '../lesson/KoreanReading';
import '../components/TutorStage.css';
import './LessonPage.css';
import './LessonRoom.css';

const WhiteboardNotes = lazy(() => import('../components/WhiteboardNotes'));

export default function LessonPage() {
  const tutor = useOutletContext<Tutor>();
  const [search] = useSearchParams();
  const level = getLevel(search.get('level')).id;
  const back = `/tutors/${tutor.id}/level?level=${level}`;
  if (tutor.id !== koreanTutorId) {
    return (
      <main className="lesson-room lesson-preview">
        <Link className="lesson-back" to={back}><ArrowLeft aria-hidden="true" size={17} /> Back</Link>
        <h1>{tutor.name} — {tutor.language}</h1>
        <p>Try the live Korean lesson with Han Jiwon.</p>
        <Link className="lesson-link" to={`/tutors/${koreanTutorId}/level`}>Choose a Korean level</Link>
      </main>
    );
  }
  return <LessonRoom key={level} tutor={tutor} level={level} back={back} />;
}

function LessonRoom({ tutor, level, back }: { tutor: Tutor; level: LevelId; back: string }) {
  const session = useLessonSession(level);
  const mic = useLearnerAudio(session.transcribeRecording);
  const [captions, setCaptions] = useState(true);
  const [sound, setSound] = useState(true);
  const [modelStatus, setModelStatus] = useState<ModelStatus>('loading');
  const [playingActionId, setPlayingActionId] = useState<string>();
  const [visiblePanel, setVisiblePanel] = useState<'goals' | 'chat' | null>(null);
  const [lessonAudioBeforeChallenge, setLessonAudioBeforeChallenge] = useState<string>();
  const { view, recap, pending } = session;
  const avatarState = !recap ? view?.roomState?.avatar : undefined;
  const action = avatarState?.action;
  const challenge = session.challengeVisible && session.challenge?.status !== 'ended' ? session.challenge : null;
  const whiteboard = !challenge && !recap ? view?.roomState?.whiteboard : null;
  const boardOpen = Boolean(whiteboard?.open);
  const challengeStatus = challenge?.status;
  const showingRecap = Boolean(recap);
  const activeChallenge = challenge?.status === 'active' ? challenge : null;
  const agenda = view?.agenda;
  const lessonMedia = recap || (session.challenge && view?.audioPath === lessonAudioBeforeChallenge) ? undefined : view;
  const audioPath = challenge?.audioPath ?? lessonMedia?.audioPath;
  const backdrop = tutorBackdrops[tutor.id];
  const replyHasGesture = Boolean(action && !challenge && lessonMedia && (
    view?.replyActionId === action.id || !view?.toolMode
  ));
  const waitingForGesture = replyHasGesture && action?.status === 'queued';
  const waitingForModel = waitingForGesture && modelStatus === 'loading';
  const tutorAudio = useStreamingTutorAudio(waitingForModel ? undefined : audioPath, sound);
  const actionReady = replyHasGesture && (!sound || tutorAudio.playbackStarted);
  const receipt = session.failedReceipt?.id === action?.id ? session.failedReceipt : null;
  const gestureStatus = receipt?.outcome ?? (waitingForGesture && playingActionId === action?.id ? 'playing' : action?.status);
  const speaking = tutorAudio.status === 'playing';
  const loadingAudio = tutorAudio.status === 'loading';
  const activeGoal = view?.activeGoal;
  const canCapture = Boolean(activeChallenge || (!challenge && view && !recap));
  const enablingMic = mic.status === 'permission';
  const holding = mic.status === 'starting' || mic.status === 'recording';
  const capturing = holding || mic.status === 'finishing';
  const hasDraft = Boolean(session.draft.text || session.draft.draftId || session.transcribing || session.transcriptionFailed);
  const boardControlDisabled = pending || capturing || hasDraft || Boolean(session.failedAction) || session.roomExpired;
  const ready = canCapture && !recap && !pending && !session.transcribing && !session.failedAction && !session.roomExpired && !speaking && !loadingAudio && !waitingForGesture;
  const draftLocked = pending || capturing || session.transcribing || Boolean(session.failedAction) || session.roomExpired;
  const progress: Recap = recap ?? view ?? { completed: [], helpByGoal: {} };
  const finished = Boolean(view && !activeGoal);
  const reply = challenge?.reply ?? lessonMedia?.reply;
  const transcript = challenge ? challenge.transcript : lessonMedia?.transcript;
  const message = session.error || mic.error;
  const showTutorText = (captions || !sound || tutorAudio.status === 'blocked' || tutorAudio.status === 'error') && reply && !recap;
  const showTranscript = !pending && !capturing && !session.error && transcript !== undefined;
  const retryLabel = session.failedAction === 'challenge-start' ? 'Retry challenge setup'
    : session.failedAction === 'challenge-end' ? 'Retry closing challenge'
    : session.failedAction === 'whiteboard' ? 'Retry whiteboard'
    : session.failedAction ? 'Retry turn' : 'Retry lesson setup';
  useEffect(() => {
    if (challengeStatus || showingRecap) setVisiblePanel('goals');
    else if (boardOpen) setVisiblePanel(null);
  }, [boardOpen, challengeStatus, showingRecap]);

  function end() {
    tutorAudio.stop();
    if (activeChallenge) {
      mic.finish(true);
      session.endChallenge();
    } else {
      mic.cancel();
      session.end();
    }
  }

  return (
    <main className="lesson-room lesson-immersive">
      <div className="lesson-video">
        {backdrop && <img className="lesson-backdrop" src={backdrop} alt="" />}
        <div className="lesson-avatar" aria-busy={action?.status === 'queued'}>
          <TutorAvatar tutor={tutor} large framing="stage" mouth={tutorAudio.mouth} avatarState={avatarState}
            actionReady={actionReady} onModelStatus={setModelStatus} onAvatarActionStart={setPlayingActionId} onAvatarActionEnd={session.reportAvatarAction} />
        </div>
      </div>
      <div className="lesson-heading">
        <Link className="lesson-back" to={back} onClick={(event) => {
          if (!recap && (capturing || pending || hasDraft || progress.completed.length > 0) &&
            !window.confirm('Leave this call and return to level selection?')) event.preventDefault();
        }}><ArrowLeft aria-hidden="true" size={17} /> Back</Link>
        <h1>{challenge ? 'Meet your Korean exchange buddy' : agenda?.title ?? 'Korean practice'}</h1>
        {view && <details className="lesson-tool-status" data-mode={view.toolMode}>
          <summary>{view.toolMode === 'native' ? 'Native tools' : view.toolMode === 'restricted' ? 'Tool fallback active' : 'Tool mode unknown'}</summary>
          <section aria-label="Lesson diagnostics">
            {view.toolMode === 'restricted' && <p>Inworld restricted native tool calls for this lesson. Verba is using text actions and server fallbacks.</p>}
            {!view.toolMode && <p>The backend did not report its tool mode. Restart the lesson server to load diagnostics.</p>}
            <strong>Latest lesson reply</strong>
            {view.roomCalls?.length ? <ul>{view.roomCalls.map((call, index) => <li key={index}>
              <code>{call.name}</code> · {call.source === 'server' ? 'server fallback' : call.source === 'structured' ? 'model text action' : 'native call'} · {call.error ?? 'accepted'}
            </li>)}</ul> : <p>{view.roomCalls ? 'No room tools called.' : 'Room calls unavailable.'}</p>}
            {action && replyHasGesture && <p>Gesture · {action.name} · {gestureStatus}</p>}
            <p>Voice · {sound ? waitingForModel ? 'waiting for avatar' : tutorAudio.status : 'muted'}</p>
          </section>
        </details>}
      </div>

      <div className="lesson-panel-switch" role="group" aria-label="Lesson panels">
        <button type="button" aria-expanded={visiblePanel === 'goals'} aria-controls="lesson-goals-card"
          onClick={() => setVisiblePanel((panel) => panel === 'goals' ? null : 'goals')}>
          <ListChecks size={16} aria-hidden="true" /> {challenge ? 'Challenge' : recap ? 'Recap' : 'Goals'}
        </button>
        <button type="button" aria-expanded={visiblePanel === 'chat'} aria-controls="lesson-chat-card"
          onClick={() => setVisiblePanel((panel) => panel === 'chat' ? null : 'chat')}>
          <MessageSquare size={16} aria-hidden="true" /> Chat
        </button>
      </div>

      <div className="lesson-layout">
        <section className="lesson-call" aria-label="Tutor call">
          {(showTutorText || showTranscript) && (
            <section className="lesson-live-exchange" aria-label="Current exchange">
              {showTranscript && (
                <p className="lesson-transcript" aria-live="polite">
                  <strong>You sent</strong>
                  {transcript ? <q dir="auto"><KoreanReading text={transcript} /></q> : <span>Couldn't transcribe that clearly</span>}
                </p>
              )}
              {showTutorText && (
                <div className="lesson-live-reply" aria-label="Tutor captions">
                  <strong className="lesson-stage-status">{tutor.name}</strong>
                  <TutorCaption reply={reply} />
                </div>
              )}
            </section>
          )}
          <LessonDock>
            <LessonDockButton icon={mic.armed ? Mic : MicOff}
              label={mic.armed ? 'Mic on' : enablingMic ? 'Enabling mic' : 'Mic off'}
              aria-pressed={mic.armed} disabled={enablingMic || (!canCapture && !mic.armed) || Boolean(recap)}
              onClick={() => void mic.toggle()} />
            <LessonDockButton icon={sound ? Volume2 : VolumeX} label={sound ? 'Sound' : 'Sound off'} aria-pressed={sound}
              disabled={Boolean(recap) || (!sound && capturing)}
              onClick={() => { if (sound) tutorAudio.stop(); setSound(!sound); }} />
            <LessonDockButton icon={Captions} label="Captions" aria-pressed={captions} onClick={() => setCaptions(!captions)} />
            {whiteboard && (
              <LessonDockButton icon={Presentation} label="Whiteboard" aria-expanded={boardOpen}
                disabled={boardControlDisabled} onClick={() => session.setWhiteboardOpen(!boardOpen)} />
            )}
            <LessonDockButton icon={PhoneOff} label={activeChallenge ? 'End challenge' : 'End lesson'}
              disabled={Boolean(recap)} onClick={end} danger />
          </LessonDock>
          {session.learningNotesPending && (
            <p className="lesson-error" role="status">
              {recap ? 'Some learning notes could not be saved. Your previous notes have not been overwritten.'
                : 'Learning notes could not be saved yet. Keep practising; Verba will try again on your next turn.'}
            </p>
          )}
          {!recap && (
            <div className="lesson-turn">
              {canCapture && (
                <form className={`lesson-composer${holding ? ' is-recording' : ''}${session.transcribing ? ' is-transcribing' : ''}`}
                  aria-label="Your message" onSubmit={(event) => {
                    event.preventDefault();
                    if (ready && !capturing && session.draft.text.trim()) session.submitDraft();
                  }}>
                  <div className="lesson-composer-bar">
                <button
                  type="button"
                  className={`lesson-push lesson-record${holding ? ' is-recording' : ''}`}
                  disabled={enablingMic || session.roomExpired || (mic.armed && !holding && (!ready || mic.status === 'finishing'))}
                  onClick={() => { if (!mic.armed && !enablingMic) void mic.toggle(); }}
                  onContextMenu={(event) => event.preventDefault()}
                  onPointerDown={(event) => {
                    if (!mic.armed || !event.isPrimary || event.button !== 0 || !ready) return;
                    event.currentTarget.setPointerCapture(event.pointerId);
                    session.discardDraft();
                    void mic.start();
                  }}
                  onPointerUp={() => mic.finish()}
                  onPointerCancel={mic.cancelHold}
                  onLostPointerCapture={() => { if (holding) mic.finish(); }}
                  onKeyDown={(event) => {
                    if (!mic.armed || (event.key !== ' ' && event.key !== 'Enter')) return;
                    event.preventDefault();
                    if (!event.repeat && ready) { session.discardDraft(); void mic.start(); }
                  }}
                  onKeyUp={(event) => {
                    if (!mic.armed || (event.key !== ' ' && event.key !== 'Enter')) return;
                    event.preventDefault();
                    mic.finish();
                  }}
                  onBlur={mic.cancelHold}
                >
                  <Mic size={18} aria-hidden="true" />
                  <span>{enablingMic ? 'Enabling mic…' : !mic.armed ? 'Enable mic'
                    : mic.status === 'starting' ? 'Opening mic…' : holding ? 'Release to review' : 'Hold to speak'}</span>
                </button>
                  <label className="lesson-composer-label" htmlFor="learner-message">{session.draft.draftId ? 'You said' : 'Your message'}</label>
                  <textarea id="learner-message" dir="auto" rows={1} maxLength={1500}
                    value={session.draft.text} disabled={draftLocked}
                    placeholder={holding ? 'Listening…' : session.transcribing ? 'Transcribing…' : 'Or type a message…'}
                    aria-describedby="learner-message-help"
                    onChange={(event) => session.setDraftText(event.target.value)} />
                    <button type="submit" className="lesson-send" aria-label={pending ? 'Sending message' : 'Send message'}
                      title="Send message" disabled={!ready || capturing || !session.draft.text.trim()}>
                      {pending ? <LoaderCircle size={19} aria-hidden="true" /> : <ArrowUp size={20} aria-hidden="true" />}
                    </button>
                  </div>
                  <div className="lesson-composer-footer">
                    <small id="learner-message-help" role="status">
                      {holding ? 'Release to review before sending.'
                        : session.transcribing ? 'Turning your speech into text…'
                        : session.draft.draftId && session.draft.text.trim() === session.draft.original
                          ? 'You said · Review, edit, then send.'
                          : session.draft.text ? 'Written practice · Speak to complete a goal.'
                          : 'Korean or English. Take your time.'}
                    </small>
                    <div className="lesson-composer-actions">
                    {hasDraft && !pending && !session.failedAction && <>
                      <button type="button" title="Record again" aria-label="Record again" disabled={capturing || session.roomExpired}
                        onClick={() => { session.discardDraft(); if (!mic.armed) void mic.toggle(); }}>
                        <RotateCcw size={13} aria-hidden="true" /><span>Redo</span>
                      </button>
                      <button type="button" title="Discard message" disabled={capturing}
                        onClick={session.discardDraft}><X size={14} aria-hidden="true" /><span>Discard</span></button>
                    </>}
                    {session.transcriptionFailed && !session.draft.text && !session.roomExpired && (
                      <button type="button" onClick={session.retryTranscription}>Retry transcription</button>
                    )}
                    </div>
                  </div>
                  {mic.status === 'recording' && (
                    <meter className="lesson-input-level" min={0} max={1} value={Math.min(mic.inputLevel * 6, 1)}
                      aria-label="Microphone input level" />
                  )}
                </form>
              )}
              {(tutorAudio.status === 'blocked' || tutorAudio.status === 'error') && (
                <button type="button" className="lesson-secondary" disabled={capturing || pending} onClick={tutorAudio.play}>
                  <Play size={15} aria-hidden="true" /> {tutorAudio.status === 'blocked' ? 'Play tutor audio' : 'Retry tutor audio'}
                </button>
              )}
              {canCapture && mic.armed && (speaking || loadingAudio) && !message && <small>Speak when Jiwon finishes.</small>}
              {waitingForGesture && sound && (tutorAudio.status === 'blocked' || tutorAudio.status === 'error') &&
                <small>Play the voice to start the gesture, or turn sound off to see it now.</small>}
              {receipt && <p className="lesson-error" role="alert">Gesture playback was {receipt.outcome}. The server did not confirm it.{' '}
                <button type="button" className="lesson-secondary" onClick={() => void session.reportAvatarAction(receipt.id, receipt.outcome)}>Retry confirmation</button>
              </p>}
              {message && <p className="lesson-error" role="alert">{message}</p>}
              {session.error && (!view || session.failedAction) && (
                <button type="button" className="lesson-secondary" onClick={session.retry}>
                  {retryLabel}
                </button>
              )}
              {session.roomExpired && (
                <button type="button" className="lesson-secondary" onClick={session.restartLesson}>Start a new lesson</button>
              )}
            </div>
          )}
        </section>

        <aside id="lesson-goals-card" className={`lesson-goals-rail${visiblePanel === 'goals' ? ' is-expanded' : ''}`} aria-label="Lesson progress">
          {challenge ? <ChallengePanel challenge={challenge} tutorId={tutor.id}
            canSkip={ready && !capturing && !hasDraft} onSkip={session.skipChallengeTurn} onBack={() => {
            tutorAudio.stop();
              session.discardDraft();
            session.backToLessonRecap();
          }} /> : <section className="lesson-agenda" aria-label={recap || finished ? 'Lesson recap' : 'Lesson goals'}>
          <h2>{recap || finished ? 'Lesson recap' : 'Speaking goals'}</h2>
          {agenda && <>
            <p className="lesson-count" aria-live="polite">{progress.completed.length} of {agenda.goals.length} completed</p>
            <ol className="lesson-goals">
              {agenda.goals.map((goal, index) => {
                const complete = progress.completed.some((item) => item.goal === goal.id);
                const current = !recap && activeGoal === goal.id;
                return (
                  <li key={goal.id} aria-current={current ? 'step' : undefined} className={complete ? 'lesson-goal-complete' : undefined}>
                    <span className="lesson-goal-marker" aria-hidden="true">{complete ? <Check size={14} /> : index + 1}</span>
                    <div>
                      <strong>{goal.title}</strong>
                      {(recap || finished) && <small>{[complete ? 'Demonstrated' : 'Still to practise', progress.helpByGoal[goal.id]].filter(Boolean).join(' · ')}</small>}
                    </div>
                  </li>
                );
              })}
            </ol>
          </>}
          {(recap || finished) ? (
            <div className="lesson-next">
              {finished && !recap && <p>Keep talking with Jiwon about Korean.</p>}
              <div className="lesson-recap-actions">
                {finished && !recap && !session.challenge && (
                  <button type="button" className="lesson-secondary" disabled={capturing || !ready || hasDraft}
                    onClick={() => {
                      setLessonAudioBeforeChallenge(view?.audioPath);
                      session.startChallenge();
                    }}>Try a speaking challenge</button>
                )}
                {finished && !recap && session.challenge?.status === 'complete' && (
                  <button type="button" className="lesson-secondary" disabled={capturing || pending || hasDraft}
                    onClick={session.showChallengeResults}>View challenge results</button>
                )}
                <Link className="lesson-link" to={`/?tutor=${tutor.id}`}>Back to tutors</Link>
              </div>
            </div>
          ) : activeGoal && (
            <div className="lesson-next">
              {view?.discussing ? (
                <button type="button" className="lesson-secondary" disabled={!ready || capturing || hasDraft}
                  onClick={session.resumeLesson}>Resume speaking goal</button>
              ) : (
                <button type="button" className="lesson-secondary" disabled={!ready || capturing || hasDraft}
                  onClick={() => session.submit()}><CircleHelp size={16} aria-hidden="true" /> Need a hint?</button>
              )}
            </div>
          )}
          </section>}
        </aside>

        <aside className={`lesson-notes-rail${visiblePanel === 'chat' ? ' is-expanded' : ''}`} aria-label="Whiteboard and conversation">
          {whiteboard?.open && (
            <Suspense fallback={<p className="lesson-board-notes" role="status">Loading whiteboard…</p>}>
              <WhiteboardNotes notes={whiteboard.notes} onClose={() => session.setWhiteboardOpen(false)}
                disabled={boardControlDisabled} />
            </Suspense>
          )}
          <div id="lesson-chat-card" className="lesson-chat-card">
            <ChatHistoryPanel tutorName={tutor.name} messages={session.messages} />
          </div>
        </aside>
      </div>
    </main>
  );
}

function ChallengePanel({ challenge, tutorId, canSkip, onSkip, onBack }: {
  challenge: Exclude<ChallengeView, { status: 'ended' }>;
  tutorId: string;
  canSkip: boolean;
  onSkip: () => void;
  onBack: () => void;
}) {
  const complete = challenge.status === 'complete';
  return (
    <section className="lesson-agenda" aria-label={complete ? 'Challenge results' : 'Speaking challenge'}>
      <h2>{complete ? 'Challenge results' : 'Speaking challenge'}</h2>
      {!complete && <p className="lesson-count" aria-live="polite">Turn {challenge.turn} of 2</p>}
      {!complete && challenge.canSkip && (
        <div className="lesson-next">
          <p>Try this prompt again, or move on and review it afterwards.</p>
          <button type="button" className="lesson-secondary" disabled={!canSkip} onClick={onSkip}>
            {challenge.turn === 1 ? 'Skip to next prompt' : 'See results'}
          </button>
        </div>
      )}
      {complete && (
        <>
          <p className="lesson-count">{challenge.results.filter(({ outcome }) => outcome === 'independent').length} of {challenge.results.length} skills demonstrated</p>
          <ol className="lesson-goals lesson-challenge-results">
            {challenge.results.map(({ title, outcome, quote, example }, index) => (
              <li key={title}>
                <span className="lesson-goal-marker" aria-hidden="true">{index + 1}</span>
                <div>
                  <strong>{title}</strong>
                  <small>{outcome === 'independent' ? 'Did it independently' : 'Still to practise'}</small>
                  {quote && <p>You said <span lang="ko">{quote}</span></p>}
                  <p>Example <span lang="ko">{example}</span></p>
                </div>
              </li>
            ))}
          </ol>
          <div className="lesson-recap-actions">
            <button type="button" className="lesson-secondary" onClick={onBack}>Back to lesson recap</button>
            <Link className="lesson-link" to={`/?tutor=${tutorId}`}>Back to tutors</Link>
          </div>
        </>
      )}
    </section>
  );
}
