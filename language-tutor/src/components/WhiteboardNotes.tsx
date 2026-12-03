import { X } from 'lucide-react';
import type { BoardNotes } from '../lesson/room-state';

export default function WhiteboardNotes({ notes, onClose, disabled }: {
  notes: BoardNotes | null;
  onClose: () => void;
  disabled: boolean;
}) {
  return (
    <section className="lesson-board-notes" aria-label="Whiteboard notes">
      <div aria-live="polite" aria-atomic="true">
        <p className="lesson-board-label">Jiwon’s whiteboard</p>
        {notes ? <>
          <strong dir="auto">{notes.text}</strong>
          {notes.translation && <span dir="auto">{notes.translation}</span>}
          {notes.example && <span dir="auto">{notes.example}</span>}
        </> : <span>Ready for a new example.</span>}
      </div>
      <button type="button" aria-label="Close whiteboard" title="Close whiteboard" onClick={onClose} disabled={disabled}>
        <X size={18} aria-hidden="true" />
      </button>
    </section>
  );
}
