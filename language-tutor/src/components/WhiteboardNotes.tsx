import { X } from 'lucide-react';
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
      <div className="lesson-board-content">
        <p className="lesson-board-label">Jiwon’s whiteboard</p>
        <div className="lesson-board-markdown" dir="auto" aria-live="polite" aria-atomic="true" tabIndex={0}>
          {notes ? (
            <Markdown remarkPlugins={[remarkGfm]} skipHtml disallowedElements={['a', 'img']} unwrapDisallowed>
              {notes.markdown}
            </Markdown>
          ) : <p>Ready for a new example.</p>}
        </div>
      </div>
      <button type="button" aria-label="Close whiteboard" title="Close whiteboard" onClick={onClose} disabled={disabled}>
        <X size={18} aria-hidden="true" />
      </button>
    </section>
  );
}
