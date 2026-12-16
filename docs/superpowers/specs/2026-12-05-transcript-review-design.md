# Review a learner message before sending

Approved flow: record, release to transcribe, review an editable text box, then explicitly Send. The learner can add, replace, or remove any text, type a complete message, discard the draft, or record again. Jiwon remains visible and does not assess, speak, use room tools, or advance progress while a draft is being transcribed or edited.

Use the existing lesson styling and a labelled textarea beside the turn controls. Show transcription, sending, and error states. Preserve the draft after request failure; lock editing during a submission that may already have reached the server. Use the same experience for lesson and challenge turns. Clear drafts when the context changes or the call ends. Live partial transcription is outside this change.

Separate server transcription from assessment. Bind a bounded, cached recording receipt to the session and current lesson goal or challenge prompt. Submission uses the learner's confirmed text. Unchanged recorded text can demonstrate speaking; typed or edited text receives coaching and a request for a spoken attempt without completing a speaking goal or challenge. Keep normal turn idempotency and ownership checks.

Verify transcription has no lesson side effects, unchanged speech advances only after Send, edits reach assessment, writing does not demonstrate speaking, invalid/stale receipts are rejected, retries are idempotent, and challenge behavior follows the same rules. Run lesson tests and the production build, then inspect the message composer visually.
