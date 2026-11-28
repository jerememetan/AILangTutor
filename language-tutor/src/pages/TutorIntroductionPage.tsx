import { useState } from 'react';
import { Link, Navigate, useOutletContext } from 'react-router';
import { ArrowLeft, Captions, CircleHelp, Mic, MicOff, Pause, PhoneOff, Play, Square, Volume2, VolumeX } from 'lucide-react';
import ChatHistoryPanel from '../components/ChatHistoryPanel';
import TutorAvatar from '../components/TutorAvatar';
import type { ModelStatus } from '../components/VrmAvatar';
import type { Tutor } from '../data/tutors';
import { koreanTutorId } from '../lesson/lesson-contract';
import { tutorIntroduction } from '../lesson/tutor-introduction';
import TutorCaption from '../lesson/TutorCaption';
import { useStreamingTutorAudio } from '../lesson/useStreamingTutorAudio';
import '../components/TutorStage.css';
import './LessonPage.css';
import './TutorIntroductionPage.css';

const messages = [{ id: 'introduction', speaker: 'tutor' as const, reply: tutorIntroduction.reply }];
const previewGoals = ['Choose your ability level', 'Practise through conversation', 'Get focused hints and examples'];

export default function TutorIntroductionPage() {
  const tutor = useOutletContext<Tutor>();
  if (tutor.id !== koreanTutorId) return <Navigate to={`/?tutor=${tutor.id}`} replace />;
  return <IntroductionRoom tutor={tutor} />;
}

function IntroductionRoom({ tutor }: { tutor: Tutor }) {
  const [captions, setCaptions] = useState(true);
  const [sound, setSound] = useState(true);
  const [stopped, setStopped] = useState(false);
  const [modelStatus, setModelStatus] = useState<ModelStatus>('loading');
  const audio = useStreamingTutorAudio(stopped || modelStatus === 'loading' ? undefined : tutorIntroduction.audioPath, sound, 'encoded');
  const speaking = audio.status === 'playing';
  const paused = audio.status === 'paused';
  const loading = audio.status === 'loading';
  const unavailable = audio.status === 'blocked' || audio.status === 'error';
  const state = stopped ? 'Introduction stopped'
    : modelStatus === 'loading' ? 'Loading Jiwon’s 3D model…'
    : !sound ? 'Sound off'
    : speaking ? 'Jiwon is speaking'
    : paused ? 'Introduction paused'
    : loading ? 'Preparing Jiwon’s introduction…'
    : audio.status === 'blocked' ? 'Press play to hear Jiwon'
    : audio.status === 'error' ? 'Introduction audio unavailable'
    : 'Introduction complete';

  function play() {
    setSound(true);
    setStopped(false);
    if (sound && !stopped) audio.play();
  }

  return (
    <main className="lesson-room introduction-room">
      <div className="lesson-heading">
        <Link className="lesson-back" to={`/?tutor=${tutor.id}`}><ArrowLeft aria-hidden="true" size={17} /> Back</Link>
        <h1>Meet Han Jiwon</h1>
        <span>{tutor.language}</span>
      </div>

      <div className="lesson-layout">
        <section className="lesson-call" aria-label="Tutor self introduction">
          <div className="lesson-video">
            <div className="lesson-avatar"><TutorAvatar tutor={tutor} large mouth={audio.mouth} onModelStatus={setModelStatus} /></div>
            <p className="lesson-name">{tutor.name}</p>
            <div className="lesson-media-state" role="status">{state}</div>
          </div>
          {captions && (
            <div className="lesson-captions introduction-captions" aria-label="Tutor captions" tabIndex={0}>
              <TutorCaption reply={tutorIntroduction.reply} />
            </div>
          )}
          <div className="lesson-dock">
            <button type="button" className="lesson-control" disabled title="Microphone is off during the introduction">
              <MicOff size={19} aria-hidden="true" /><span>Mic off</span>
            </button>
            <button type="button" className="lesson-control" aria-pressed={sound}
              onClick={() => { if (sound) audio.stop(); setSound(!sound); }}>
              {sound ? <Volume2 size={19} aria-hidden="true" /> : <VolumeX size={19} aria-hidden="true" />}
              <span>{sound ? 'Sound' : 'Sound off'}</span>
            </button>
            <button type="button" className="lesson-control" aria-pressed={captions} onClick={() => setCaptions(!captions)}>
              <Captions size={19} aria-hidden="true" /><span>Captions</span>
            </button>
            <button type="button" className="lesson-control" disabled={!speaking && !paused}
              onClick={() => { if (paused) audio.play(); else audio.pause(); }}>
              {paused ? <Play size={19} aria-hidden="true" /> : <Pause size={19} aria-hidden="true" />}
              <span>{paused ? 'Resume' : 'Pause'}</span>
            </button>
            <Link className="lesson-control lesson-end" to={`/?tutor=${tutor.id}`}>
              <PhoneOff size={19} aria-hidden="true" /><span>End intro</span>
            </Link>
          </div>
          <div className="lesson-turn">
            <button type="button" className="lesson-push" disabled><Mic size={18} aria-hidden="true" /> Push to speak</button>
            {speaking || loading || paused ? (
              <button type="button" className="lesson-secondary" onClick={() => { audio.stop(); setStopped(true); }}>
                <Square size={15} aria-hidden="true" /> Stop introduction
              </button>
            ) : (
              <button type="button" className="lesson-secondary" onClick={play} disabled={modelStatus === 'loading'}>
                <Play size={15} aria-hidden="true" /> {unavailable ? audio.status === 'error' ? 'Retry introduction' : 'Play introduction' : 'Replay introduction'}
              </button>
            )}
            {audio.status === 'error' && <p className="lesson-error" role="alert">Jiwon’s audio couldn’t play. You can retry or read her introduction in the chat history.</p>}
          </div>
        </section>

        <aside className="lesson-sidebar" aria-label="Lesson preview and introduction transcript">
          <section className="lesson-agenda" aria-label="Lesson preview">
            <h2>A lesson with Jiwon</h2>
            <p className="lesson-count">Preview · self introduction</p>
            <ol className="lesson-goals">
              {previewGoals.map((goal, index) => (
                <li key={goal}>
                  <span className="lesson-goal-marker" aria-hidden="true">{index + 1}</span>
                  <div><strong>{goal}</strong></div>
                </li>
              ))}
            </ol>
            <div className="lesson-next">
              <p>In a lesson, we’ll work through your speaking goals together. For now, let me introduce Verba.</p>
              <button type="button" className="lesson-secondary" disabled><CircleHelp size={16} aria-hidden="true" /> Need a hint?</button>
            </div>
          </section>
          <ChatHistoryPanel tutorName={tutor.name} messages={messages} />
        </aside>
      </div>
    </main>
  );
}
