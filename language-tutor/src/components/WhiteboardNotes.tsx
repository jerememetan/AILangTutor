import { Presentation, X } from 'lucide-react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { BoardNotes } from '../lesson/room-state';

export default function WhiteboardNotes({ notes, onClose, disabled }: {
  notes: BoardNotes | null;
  onClose: () => void;
  disabled: boolean;
}) {
  return (
    <section className="lesson-board-notes" aria-label="Whiteboard notes">
      <header className="lesson-board-header">
        <div className="lesson-board-title">
          <Presentation size={18} aria-hidden="true" />
          <h2>Whiteboard</h2>
        </div>
        <button type="button" aria-label="Close whiteboard" title="Close whiteboard" onClick={onClose} disabled={disabled}>
          <X size={18} aria-hidden="true" />
        </button>
      </header>
      <div className="lesson-board-markdown" dir="auto" aria-live="polite" aria-atomic="true" tabIndex={0}>
        {notes ? (
          <Markdown remarkPlugins={[remarkGfm]} skipHtml disallowedElements={['a', 'img']} unwrapDisallowed>
            {notes.markdown}
          </Markdown>
        ) : <p className="lesson-board-empty">Ask Jiwon to write an example.</p>}
      </div>
    </section>
  );
}
