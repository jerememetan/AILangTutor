# Editable transcript implementation plan

**Goal:** Let learners inspect, edit, or type a message before Jiwon responds.

**Architecture:** Separate transcription from assessment and cache a recording receipt in the server session. Assess confirmed text; only an unchanged recorded transcript counts as speaking evidence. Retain the existing audio API for compatibility.

**Tech stack:** React, TypeScript, CSS, Node test runner, Inworld Realtime.

## 1. Server behavior

- [x] Add handler regressions for transcription without assessment, confirmed speech, edited/typed practice, stale receipts, ownership, and challenge submission.
- [x] Run `npm run test:lesson` and confirm the new tests fail because the review endpoint is missing.
- [x] Add `RealtimeRoom.transcribe` and support confirmed string input in evaluation and challenge assessment.
- [x] Add a session-scoped transcription endpoint and receipt validation in `server/lesson/handler.ts`. Preserve turn caching and validate message length and goal context.
- [x] Run the tests and resolve failures.

## 2. Learner composer

- [x] Add draft and transcription lifecycle to `src/lesson/useLessonSession.ts`; retain drafts on failure and cancel stale results on discard/end.
- [x] Add an accessible editable textarea, Send, Record again, and Discard controls to `src/pages/LessonPage.tsx`, using `LessonRoom.css` styles.
- [x] Disable conflicting goal/challenge controls while drafting or transcribing, and update recording copy to say release to review.

## 3. Verification

- [x] Run `npm run test:lesson` and `npm run build` in `language-tutor/`.
- [x] Inspect the final diff and preview the composer in the browser if available.
- [x] Update repository usage documentation with transcript review and the distinction between written practice and speaking evidence.

Validation: 53 lesson tests passed. Production build passed with the existing large-chunk warning. Browser inspection verified editing, discard, and explicit Send against a temporary preview with live Inworld: a typed Korean greeting received an aloud retry and left progress at zero. Microphone capture and real spoken transcription were not rehearsed. The extra standalone server TypeScript check could not run cleanly because the repository does not include Node type declarations; the configured build checks frontend TypeScript.
