import { lazy, Suspense, useState } from 'react';
import { Link, useOutletContext, useSearchParams } from 'react-router';
import { ArrowLeft, Captions, Check, CircleHelp, Mic, MicOff, PhoneOff, Play, Volume2, VolumeX } from 'lucide-react';
import ChatHistoryPanel from '../components/ChatHistoryPanel';
import TutorAvatar from '../components/TutorAvatar';
import { getLevel } from '../data/levels';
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
  const mic = useLearnerAudio(session.submit);
  const [captions, setCaptions] = useState(true);
  const [sound, setSound] = useState(true);
  const [lessonAudioBeforeChallenge, setLessonAudioBeforeChallenge] = useState<string>();
  const { view, recap, pending } = session;
  const challenge = session.challengeVisible && session.challenge?.status !== 'ended' ? session.challenge : null;
  const whiteboard = !challenge && !recap ? view?.roomState?.whiteboard : null;
  const activeChallenge = challenge?.status === 'active' ? challenge : null;
  const agenda = view?.agenda;
  const lessonMedia = recap || (session.challenge && view?.audioPath === lessonAudioBeforeChallenge) ? undefined : view;
  const audioPath = challenge?.audioPath ?? lessonMedia?.audioPath;
  const tutorAudio = useStreamingTutorAudio(audioPath, sound);
  const speaking = tutorAudio.status === 'playing';
  const loadingAudio = tutorAudio.status === 'loading';
  const activeGoal = view?.activeGoal;
  const canCapture = Boolean(activeChallenge || (!challenge && view && !recap));
  const activePrompt = agenda?.goals.find((goal) => goal.id === activeGoal)?.practice;
  const holding = mic.status === 'starting' || mic.status === 'recording';
  const capturing = holding || mic.status === 'finishing';
  const ready = canCapture && !recap && !pending && !session.failedAction && !session.roomExpired && !speaking && !loadingAudio;
  const progress: Recap = recap ?? view ?? { completed: [], helpByGoal: {} };
  const finished = Boolean(view && !activeGoal);
  const reply = challenge?.reply ?? lessonMedia?.reply;
  const transcript = challenge ? challenge.transcript : lessonMedia?.transcript;
  const message = session.error || mic.error;
  const textFallback = !captions && (!sound || tutorAudio.status === 'blocked' || tutorAudio.status === 'error');
  const retryLabel = session.failedAction === 'challenge-start' ? 'Retry challenge setup'
    : session.failedAction === 'challenge-end' ? 'Retry closing challenge'
    : session.failedAction === 'whiteboard-close' ? 'Retry closing whiteboard'
    : session.failedAction ? 'Retry turn' : 'Retry lesson setup';
  const state = recap ? 'Lesson ended'
    : session.roomExpired ? 'Lesson unavailable'
    : speaking ? 'Jiwon is speaking'
    : holding ? mic.status === 'starting' ? 'Opening microphone…' : 'Recording · release to send'
    : pending && session.challenge?.status === 'ended' ? 'Closing the challenge…'
    : pending || mic.status === 'finishing' ? 'Processing your turn…'
    : loadingAudio ? 'Preparing Jiwon’s audio…'
    : activeChallenge ? 'Your turn'
    : challenge?.status === 'complete' ? 'Challenge results'
    : view?.discussing || finished ? 'Ask Jiwon about Korean'
    : view ? 'Your turn' : session.error ? 'Lesson unavailable' : 'Planning your lesson…';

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
    <main className="lesson-room">
      <div className="lesson-heading">
        <Link className="lesson-back" to={back} onClick={(event) => {
          if (!recap && (capturing || pending || progress.completed.length > 0) &&
            !window.confirm('Leave this call and return to level selection?')) event.preventDefault();
        }}><ArrowLeft aria-hidden="true" size={17} /> Back</Link>
        <h1>{challenge ? 'Meet your Korean exchange buddy' : agenda?.title ?? 'Korean practice'}</h1>
        <span>{tutor.language}</span>
      </div>

      <div className="lesson-layout">
        <section className="lesson-call" aria-label="Tutor call">
          <div className="lesson-video">
            <div className="lesson-avatar"><TutorAvatar tutor={tutor} large mouth={tutorAudio.mouth} /></div>
            <p className="lesson-name">{tutor.name}</p>
            <div className="lesson-media-state" role="status">{state}</div>
          </div>
          {whiteboard?.open && (
            <Suspense fallback={<p className="lesson-board-notes" role="status">Loading whiteboard…</p>}>
              <WhiteboardNotes notes={whiteboard.notes} onClose={session.closeWhiteboard}
                disabled={pending || capturing || Boolean(session.failedAction) || session.roomExpired} />
            </Suspense>
          )}
          {captions && reply && !recap && (
            <div className="lesson-captions" aria-label="Tutor captions">
              <TutorCaption reply={reply} />
            </div>
          )}
          {!pending && !capturing && !session.error && transcript !== undefined && (
            <p className="lesson-transcript" aria-live="polite">
              <strong>I heard</strong> {transcript
                ? <q dir="auto"><KoreanReading text={transcript} /></q>
                : <span>Couldn’t transcribe that clearly</span>}
            </p>
          )}
          <div className="lesson-dock">
            <button type="button" className="lesson-control" aria-pressed={mic.armed}
              disabled={(!canCapture && !mic.armed) || Boolean(recap)} onClick={() => void mic.toggle()}>
              {mic.armed ? <Mic size={19} /> : <MicOff size={19} />}
              <span>{mic.armed ? 'Mic on' : mic.status === 'permission' ? 'Opening…' : 'Mic off'}</span>
            </button>
            <button type="button" className="lesson-control" aria-pressed={sound}
              disabled={Boolean(recap) || (!sound && capturing)}
              onClick={() => { if (sound) tutorAudio.stop(); setSound(!sound); }}>
              {sound ? <Volume2 size={19} /> : <VolumeX size={19} />}
              <span>{sound ? 'Sound' : 'Sound off'}</span>
            </button>
            <button type="button" className="lesson-control" aria-pressed={captions}
              onClick={() => setCaptions(!captions)}>
              <Captions size={19} /><span>Captions</span>
            </button>
            <button type="button" className="lesson-control lesson-end" disabled={Boolean(recap)} onClick={end}>
              <PhoneOff size={19} /><span>{activeChallenge ? 'End challenge' : 'End lesson'}</span>
            </button>
          </div>
          {!recap && (
            <div className="lesson-turn">
              {canCapture && (
                <button
                  type="button"
                  className={`lesson-push${holding ? ' is-recording' : ''}`}
                  disabled={!holding && (!mic.armed || !ready || mic.status === 'finishing')}
                  onContextMenu={(event) => event.preventDefault()}
                  onPointerDown={(event) => {
                    if (!event.isPrimary || event.button !== 0 || !ready) return;
                    event.currentTarget.setPointerCapture(event.pointerId);
                    void mic.start();
                  }}
                  onPointerUp={() => mic.finish()}
                  onPointerCancel={mic.cancelHold}
                  onLostPointerCapture={() => { if (holding) mic.finish(); }}
                  onKeyDown={(event) => {
                    if (event.key !== ' ' && event.key !== 'Enter') return;
                    event.preventDefault();
                    if (!event.repeat && ready) void mic.start();
                  }}
                  onKeyUp={(event) => {
                    if (event.key !== ' ' && event.key !== 'Enter') return;
                    event.preventDefault();
                    mic.finish();
                  }}
                  onBlur={mic.cancelHold}
                ><Mic size={18} aria-hidden="true" />{mic.status === 'starting' ? 'Opening microphone…' : holding ? 'Release to send' : 'Push to speak'}</button>
              )}
              {mic.status === 'recording' && (
                <meter className="lesson-input-level" min={0} max={1} value={Math.min(mic.inputLevel * 6, 1)}
                  aria-label="Microphone input level" />
              )}
              {(tutorAudio.status === 'blocked' || tutorAudio.status === 'error') && (
                <button type="button" className="lesson-secondary" disabled={capturing || pending} onClick={tutorAudio.play}>
                  <Play size={15} aria-hidden="true" /> {tutorAudio.status === 'blocked' ? 'Play tutor audio' : 'Retry tutor audio'}
                </button>
              )}
              {canCapture && !mic.armed && !message && <small>Turn on your mic to speak.</small>}
              {canCapture && mic.armed && (speaking || loadingAudio) && !message && <small>Speak when Jiwon finishes.</small>}
              {message && <p className="lesson-error" role="alert">{message}</p>}
              {session.error && (!view || session.failedAction) && (
                <button type="button" className="lesson-secondary" onClick={session.retry}>
                  {retryLabel}
                </button>
              )}
              {session.canRecordAgain && (
                <button type="button" className="lesson-secondary" onClick={session.recordAgain}>Record again</button>
              )}
              {session.roomExpired && (
                <button type="button" className="lesson-secondary" onClick={session.restartLesson}>Start a new lesson</button>
              )}
            </div>
          )}
        </section>

        <aside className="lesson-sidebar" aria-label="Lesson goals and chat history">
          {challenge ? <ChallengePanel challenge={challenge} textFallback={textFallback} tutorId={tutor.id}
            canSkip={ready && !capturing} onSkip={session.skipChallengeTurn} onBack={() => {
            tutorAudio.stop();
            session.backToLessonRecap();
          }} /> : <section className="lesson-agenda" aria-label={recap || finished ? 'Lesson recap' : 'Lesson goals'}>
          <h2>{recap || finished ? 'Lesson recap' : 'Speaking goals'}</h2>
          {agenda && <>
            <p className="lesson-count" aria-live="polite">{progress.completed.length} of {agenda.goals.length} completed</p>
            <progress value={progress.completed.length} max={agenda.goals.length} aria-label="Speaking goals completed" />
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
              {finished && !recap && textFallback && reply && (
                <div className="lesson-text-fallback"><TutorCaption reply={reply} /></div>
              )}
              <div className="lesson-recap-actions">
                {finished && !recap && !session.challenge && (
                  <button type="button" className="lesson-secondary" disabled={capturing || !ready}
                    onClick={() => {
                      setLessonAudioBeforeChallenge(view?.audioPath);
                      session.startChallenge();
                    }}>Try a speaking challenge</button>
                )}
                {finished && !recap && session.challenge?.status === 'complete' && (
                  <button type="button" className="lesson-secondary" disabled={capturing || pending}
                    onClick={session.showChallengeResults}>View challenge results</button>
                )}
                <Link className="lesson-link" to={`/?tutor=${tutor.id}`}>Back to tutors</Link>
              </div>
            </div>
          ) : activeGoal && (
            <div className="lesson-next">
              {!view?.discussing && <p><KoreanReading text={reply?.prompt || activePrompt || ''} /></p>}
              {textFallback && reply && (
                <div className="lesson-text-fallback">
                  <TutorCaption reply={reply} />
                </div>
              )}
              {view?.discussing ? (
                <button type="button" className="lesson-secondary" disabled={!ready || capturing}
                  onClick={session.resumeLesson}>Resume speaking goal</button>
              ) : (
                <>
                  <small>You can also ask Jiwon how to say something or where to start with Hangul.</small>
                  <button type="button" className="lesson-secondary" disabled={!ready || capturing}
                    onClick={() => session.submit()}><CircleHelp size={16} aria-hidden="true" /> Need a hint?</button>
                </>
              )}
            </div>
          )}
          </section>}
          <ChatHistoryPanel tutorName={tutor.name} messages={session.messages} />
        </aside>
      </div>
    </main>
  );
}

function ChallengePanel({ challenge, textFallback, tutorId, canSkip, onSkip, onBack }: {
  challenge: Exclude<ChallengeView, { status: 'ended' }>;
  textFallback: boolean;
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
      {textFallback && (
        <div className="lesson-text-fallback">
          <TutorCaption reply={challenge.reply} />
        </div>
      )}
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
