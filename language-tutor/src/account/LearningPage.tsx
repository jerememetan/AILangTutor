import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { ArrowRight, NotebookPen } from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { accountFetch } from './client';
import { useAccount } from './AccountProvider';
import { getLevel, levels } from '../data/levels';

export default function LearningPage() {
  const { user } = useAccount();
  const [markdown, setMarkdown] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError('');
    void accountFetch('/api/account/learning', { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]) }).then(async (response) => {
      if (!response.ok) throw new Error('Your learning notes could not be loaded. Please try again.');
      const data = await response.json();
      if (!controller.signal.aborted) setMarkdown(data.markdown);
    }).catch((reason) => { if (!controller.signal.aborted) setError(reason.message); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [user?.id, attempt]);
  const name = typeof user?.user_metadata.given_name === 'string' ? user.user_metadata.given_name : '';
  const level = levels.find((option) => markdown.split('\n').includes(`Current level: ${option.title}`)) ?? getLevel(null);
  return <main className="account-page learning-page">
    <span className="account-eyebrow">MY LEARNING · KOREAN WITH HAN JIWON</span>
    <h1>{name ? `${name}, let’s keep going.` : 'A little more Korean, every conversation.'}</h1>
    <p className="learning-intro">Your notes help Jiwon remember where you are and what to practise next.</p>
    {loading ? <p role="status">Opening your learning notes…</p> : error ? <p role="alert">{error} <button className="account-text-button" onClick={() => setAttempt((value) => value + 1)}>Try again</button></p> : <>
      <section className="learning-next" aria-label="Learn with Jiwon">
        <div className="learning-next-icon" aria-hidden="true"><NotebookPen size={30} /></div>
        <div><span className="account-eyebrow">HAN JIWON · {level.title.toUpperCase()}</span>
          <h2>{markdown ? 'Pick up the conversation.' : 'Start with a simple hello.'}</h2>
          <p>{markdown ? 'Jiwon will read your notes before planning your next lesson.' : 'Your learning notes will grow as you practise.'}</p>
        </div>
        <Link className="account-primary" to={`/tutors/vita/lesson?level=${level.id}`}>{markdown ? 'Continue with Jiwon' : 'Start learning'}<ArrowRight size={17} aria-hidden="true" /></Link>
      </section>
      <div className="learning-section-heading"><h2>Your Korean notebook</h2><Link to={`/tutors/vita/level?level=${level.id}`}>Change level <ArrowRight size={14} aria-hidden="true" /></Link></div>
      {markdown ? <article className="learning-notebook" aria-label="Korean learning notes"><ReactMarkdown remarkPlugins={[remarkGfm]}>{markdown}</ReactMarkdown></article>
        : <p className="learning-intro">Nothing here yet. After you practise with Jiwon, she’ll note what you worked on and suggest a next step.</p>}
    </>}
  </main>;
}
