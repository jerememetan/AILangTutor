# Han Jiwon’s self introduction

`han-jiwon-introduction.mp3` is a prerecorded narration of `src/lesson/tutor-introduction.ts`, generated using the lesson server’s configured ElevenLabs voice and delivery settings. The introduction plays locally, without microphone access, Inworld, or a lesson session. Mouth movement follows the audio through the same analyser used in the lesson.

After changing the script, regenerate the audio from `language-tutor/` with `npm run generate:introduction`. This uses `ELEVENLABS_API_KEY` and `ELEVENLABS_VOICE_ID` from the environment or `.env.lesson.local`, and requires ffmpeg on PATH. These credentials are only needed to regenerate the recording; playing the introduction does not require them.
