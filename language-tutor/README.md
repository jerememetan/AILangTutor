# Verba

Verba is a speaking-first language tutor. The hackathon lesson pairs the learner with Han Jiwon for a Korean introduction in a waist-up avatar call. The roster includes four other tutor previews.

## Run the lesson locally

Use Node.js 22.20 or newer. Run these commands from `language-tutor/`.

```powershell
npm ci
if (-not (Test-Path .env.lesson.local)) { Copy-Item .env.example .env.lesson.local }
```

Fill in the three values in `.env.lesson.local`.

| Setting | Value |
| --- | --- |
| `INWORLD_API_KEY` | Your Inworld Base64 API key with Realtime access |
| `ELEVENLABS_API_KEY` | Your ElevenLabs API key with Text to Speech access |
| `ELEVENLABS_VOICE_ID` | The ID for **Anna Kim · Tender, Calm and Clear** |

Find Anna Kim in [ElevenLabs Voice Library](https://elevenlabs.io/app/voice-library) and add her to **My Voices**. Open the three-dot menu beside her and choose **Copy voice ID**.

Start both processes in separate terminals from `language-tutor/`.

```powershell
npm run dev:lesson
npm run dev
```

Open the Vite URL. Choose **Han Jiwon**, select **New to it**, and start the lesson. Turn on the mic, hold **Push to speak**, and release to review the transcript. You can also hold Space or Enter while the button has focus. Edit, add, or remove words in the message box, then select **Send** when ready. Jiwon waits for Send before responding. You can type a whole message, discard the draft, or select **Record again** and hold Push to speak for a new take. If the browser blocks the first reply, select **Play tutor audio**.

Typed or edited answers receive coaching but do not complete speaking goals or challenge prompts. Send an unchanged recorded transcript to demonstrate speaking. A failed send preserves and locks the draft while **Retry turn** checks the same submission, so an uncertain network result cannot submit the answer twice. Transcription failures let you retry the recording or type instead.

Each new room generates a speaking agenda about meeting someone in Korean. **New to it** gets two short speaking goals, **Know a little** gets three familiar conversational goals, and **Comfortable speaking** gets four more challenging goals. The model also writes the grading criteria and hints for each goal. The agenda is stable for the call so the progress and recap refer to the same goals.

Select **Try a speaking challenge** after completing the lesson. The two-turn exchange orientation roleplay reuses the lesson's speaking goals and prioritizes one where you needed help. Jiwon gives feedback and shows example answers after both turns.

For a local production build, run `npm run build` and open [http://127.0.0.1:8787](http://127.0.0.1:8787) with the lesson server running.

## Google sign-in and learning notes

Supabase handles **Google authentication**. By default the local server stores one ordinary Markdown file per account, at `language-tutor/.data/learning/<verified-user-id>/korean.md`. The Vercel backend stores the same Markdown at `<verified-user-id>/korean.md` in the private Supabase Storage bucket `verba-learning`. Jiwon reads it when planning a lesson and updates it during practice using the app's validated evidence. **My learning** displays this same document. Written practice, helped attempts, independent spoken demonstrations, and next steps stay distinct. Each visit opens a fresh call informed by the notes; it does not restore an old voice room.

If a notebook update fails, the already accepted tutor reply and in-session progress remain available. Verba shows a warning, preserves the previously saved file, and retries unsaved messages in order after the next accepted turn or when the lesson ends. A failed final save means the latest unsaved practice may not carry into the next lesson. Run `npm run check:memory` in a separate terminal to test the configured Inworld notebook generation with synthetic learner data, without changing saved learner notes.

To connect Google sign-in:

1. Create a Supabase project. In its Google authentication provider settings, enable Google and follow the linked Google Cloud setup to supply an OAuth client ID and secret. Register Supabase's displayed callback URL with the Google OAuth client. Google credentials stay in Supabase, not in this app.
2. Set `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` in `.env.lesson.local` using the project's URL and publishable API key. Local-only storage does not require the cloud migrations or secret key.
3. Configure Supabase Auth's site URL and redirect allowlist for the app. For Vite development allow `http://localhost:5173/auth/callback**`; for the locally built app allow `http://127.0.0.1:8787/auth/callback**`. In production use your exact HTTPS origin with the same callback path. The app validates its internal return destination separately.
4. Restart `npm run dev:lesson`, open **My learning**, and select **Continue with Google**. If the Google consent screen is in testing mode, add your account as a test user in Google Cloud.

See [Supabase's Google setup guide](https://supabase.com/docs/guides/auth/social-sign-in/auth-google) for the provider console steps.

For local files or a traditional single-process server, set `VERBA_MEMORY_DIR` to a persistent private directory and back it up. The default local `.data/` directory is ignored by Git; it must not be hosted as public static files. An ephemeral deployment filesystem will lose the files when replaced. No raw microphone or tutor audio is stored in the notebook.

The lesson tests include real filesystem persistence and the actual Supabase client PKCE exchange against a local simulated authentication service. They do not prove that your live Google OAuth configuration or the model's real-world memory summaries work correctly. Rehearse a lesson, inspect its Markdown, sign out, sign back in, and verify Jiwon's next lesson uses the notes before presenting.

## Vercel + Supabase (invite-only beta)

The Vite frontend and request-based Node function are deployed together. `api/verba.ts` handles the existing same-origin API routes. Supabase Auth verifies identity, Supabase Storage preserves a single private notebook per account, and `verba_active_rooms` holds only an active room snapshot (agenda, verified progress, recent dialogue, recording receipts, whiteboard and avatar state). It is not a lesson-history database. A short database lease serializes mutations for the same learner across function instances. The function restores a fresh Inworld room for each request, retaining the negotiated tool mode and explicit lesson context; the socket closes when the invocation completes. Audio replies stream from ElevenLabs and are regenerated on replay in the cloud path; audio bytes are not stored in the database. Only one active lesson is retained per account in the cloud beta.

### 1. Prepare the existing Supabase project

1. In **SQL Editor**, run the two SQL migrations in `supabase/migrations/`, in filename order. The first creates the private Markdown bucket and blocks browser access to it even if another broad Storage policy exists. The second creates the temporary active-room table and server-only RPCs. Do not enable public access or add permissive RLS policies.
2. In **Project Settings → API Keys**, create a server-side secret key (`sb_secret_…`). Set `SUPABASE_SECRET_KEY` in `.env.lesson.local` without putting it in Git, the browser bundle, or a `VITE_` variable. Retain the existing URL and publishable key.
3. In **Authentication → Users**, copy the UUID of each invited test account into the comma-separated `VERBA_BETA_USER_IDS` environment variable. The cloud API fails closed without an allowlist; unlimited public paid-provider access is deliberately not enabled.
4. Set up a periodic [Supabase Cron](https://supabase.com/docs/guides/cron) cleanup job (e.g. every 15 minutes) before inviting learners. The RPC already prunes expired rooms on incoming mutations, but a scheduled job also removes abandoned rooms when nobody is using the app. Run this as a privileged scheduled SQL job, not a browser-accessible operation:

   ```sql
   delete from public.verba_active_rooms
   where (state_expires_at is null or state_expires_at <= now())
     and (lease_until is null or lease_until <= now());
   ```

### 2. Copy existing local notebooks and rehearse locally

Stop any running local lesson first. In `language-tutor/`, run `npm run migrate:memory` for a dry run, then `npm run migrate:memory -- --apply` to copy local notebooks to the private cloud bucket. Existing identical notebooks are skipped, differing cloud notebooks are never overwritten, and no local files are deleted. Use the **same Supabase project** as the notebooks' account IDs. After a successful copy, set `VERBA_BACKEND=supabase` in `.env.lesson.local` and restart `npm run dev:lesson`. This exercises the same request-scoped code path as Vercel instead of the in-memory local backend. Do not practise in the old local-only backend and cloud backend at the same time, because they maintain separate notebooks.

Verify sign-in, My learning, a fresh lesson, typed practice, unchanged spoken transcript, whiteboard, avatar feedback, audio replay and challenge. Restart the local API mid-lesson and verify the next turn keeps its agenda. Check the Storage bucket through the dashboard (not through any public URL). Tests cover simulated cold starts and Storage/RPC responses but cannot validate a live Supabase project or Inworld's reconnection behavior on Vercel.

### 3. Deploy a Vercel preview

Import the GitHub repository in Vercel, select `language-tutor` as the Root Directory, Vite as the framework, and Node.js 22.x (matching the local runtime). The tracked `vercel.json` configures the output, API rewrites, SPA routes, and a 120-second function duration. Functions use Dublin (`dub1`) to be close to the existing Supabase project in Ireland; change this if the database region changes. Set `INWORLD_API_KEY`, `ELEVENLABS_API_KEY`, `ELEVENLABS_VOICE_ID`, `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`, and `VERBA_BETA_USER_IDS` in Vercel's server environment, including the Preview environment. Vercel always uses the Supabase backend; `VERBA_BACKEND` is only the local rehearsal switch. Nothing is read from local `.env.lesson.local` by the hosted function.

In Supabase Auth URL Configuration, add the exact Vercel preview HTTPS origin with `/auth/callback` and its allowed query parameters, and later set the production Site URL and callback allowlist. Rehearse with an invited account and a second account without leaking notebooks across users. Confirm the microphone, stream, avatar actions, saved notes, session restart, and provider costs on the actual Vercel preview before advertising the URL.

### Public launch gate

Keep the invite list until live-provider tests pass, per-account and global AI usage caps/rate limits are implemented, account/notebook deletion and a privacy policy are available, and rights to distribute the avatar models publicly are verified. Expired or ended rooms are removed from the active-state store; the notebook remains. The cloud path does not recover an ended or expired session, and an unsaved final notebook batch may be lost if the provider is unavailable. A failed state commit after a notebook write can result in a repeated summary on retry; session-state and Storage writes are not a single transaction.

## Voice providers

Verba uses Inworld Realtime for speech transcription, lesson planning, and assessment. The default lesson model is `openai/gpt-6-luna`, routed through Inworld. ElevenLabs uses Eleven v4 to stream Jiwon’s speech. The server keeps both API keys out of the browser and Git.

Verba asks the model to generate and validate a speaking agenda at the start of the call. When you release the button, Verba uploads one clip for transcription only. The server caches a recording receipt bound to the current prompt; draft audio is removed from Inworld’s conversation context. Send submits the confirmed text for assessment and coaching. Verba checks that evidence used for progress appears in an unchanged recorded transcript. The server adds cues such as `[warmly]`, `[gently]`, and `[encouraging]` to the text it sends to ElevenLabs. Captions show the plain reply. Jiwon’s mouth follows the streamed audio as the browser plays it.

The server caches accepted turns so a retry leaves progress consistent. Local in-memory sessions last for one server run; the cloud path stores the data needed for a cold start, and refresh deliberately starts a new lesson.

## Jiwon’s prompts and tools

| To change | Start here |
| --- | --- |
| Lesson planning, coaching, challenge instructions, or how room state is shown to the model | [Agent prompts](server/lesson/agent/prompts.ts) |
| Which tools Inworld receives during planning, coaching, or the challenge | [Tool registry](server/lesson/agent/tools.ts) |
| What opening, writing on, reading, or closing the whiteboard does | [Whiteboard tools](server/lesson/agent/whiteboardTools.ts) |
| Which actions Jiwon can play and how stage position is updated | [Avatar tools](server/lesson/agent/avatarTools.ts) and [VRM animations](src/components/createVrmActions.ts) |
| How the app executes tool calls and returns results before the final reply | [Agent turn runner](server/lesson/agent/runTurn.ts) |

Start at [the Inworld provider](server/lesson/inworldRealtime.ts) to trace a recorded turn. It transcribes the audio, selects the coaching prompt and tools, and runs the turn. The whiteboard tools return the updated state to Jiwon, and the [lesson handler](server/lesson/handler.ts) saves it once the turn succeeds.

Ask Jiwon to put a phrase breakdown on the whiteboard. She can write a Markdown document with headings, paragraphs, lists, and tables. The document stays in the lesson room when the board closes and can be shown again.

Jiwon can choose a gesture from the conversation, such as clapping after a good answer. You can also ask her to wave, clap, strike a pose, move around the stage, or do a backflip. The browser reports the result when the animation finishes. Jiwon can read the confirmed position and last action with `get_room_state`.

## Judge walkthrough

1. Open **Comfortable speaking** to see its four goals, then go back and start **New to it** to see the simpler two-goal agenda.
2. Ask “How do I say hello politely?” Jiwon should explain in English and say 안녕하세요. The goal stays at **0 of 2**.
3. Try the phrase. If Jiwon just modelled it, she asks you to recall it on the next prompt.
4. Follow the generated introduction prompt. For example, say 제 이름은 제레미예요 if she asks for your name.
5. Show the **2 of 2** recap and the goal where you asked for help.
6. Select **Try a speaking challenge**, complete the two roleplay turns, and show the evidence and examples in the results. Return to the original lesson recap.

`npm run test:lesson` exercises the lesson flow with simulated Inworld and ElevenLabs responses. `npm run build` checks TypeScript and the bundle. Before presenting, try the walkthrough in a browser with the real microphone and both providers configured.

## GitHub regression checks

The **Lesson regression tests** workflow runs on every push and pull request, including pushes to `main` after a merge. The **Lesson tests** job installs the lockfile dependencies with `npm ci` in `language-tutor/`, then runs `npm run test:lesson` on Node.js 24. Provider responses are simulated; no API keys or repository secrets are needed. You can also run the workflow manually from GitHub Actions once it is on the default branch.

To make a passing result mandatory before merging, add **Lesson tests** as a required status check in the protection rule or ruleset for `main`. The workflow itself reports results without changing merge permissions.
