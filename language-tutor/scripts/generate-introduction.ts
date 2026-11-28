import { mkdir, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createElevenLabsVoice } from '../server/lesson/elevenLabsVoice.ts';
import { pcmSampleRate } from '../src/lesson/lesson-contract.ts';
import { tutorIntroduction } from '../src/lesson/tutor-introduction.ts';

const voice = createElevenLabsVoice(process.env);
if (!voice) throw new Error('Configure ELEVENLABS_API_KEY and ELEVENLABS_VOICE_ID in .env.lesson.local.');
const encoder = spawnSync('ffmpeg', ['-version'], { windowsHide: true });
if (encoder.error || encoder.status !== 0) throw new Error('Install ffmpeg to encode the introduction as MP3.');

const chunks: Uint8Array[] = [];
await voice({ ...tutorIntroduction.reply, delivery: 'warmly' }, (chunk) => chunks.push(chunk), new AbortController().signal);
const directory = new URL('../public/audio/', import.meta.url);
const file = new URL(`../public${tutorIntroduction.audioPath}`, import.meta.url);
await mkdir(directory, { recursive: true });
const encoded = spawnSync('ffmpeg', [
  '-hide_banner', '-loglevel', 'error', '-f', 's16le', '-ar', String(pcmSampleRate), '-ac', '1',
  '-i', 'pipe:0', '-f', 'mp3', '-b:a', '128k', 'pipe:1',
], { input: Buffer.concat(chunks), windowsHide: true, maxBuffer: 10 * 1024 * 1024 });
if (encoded.error || encoded.status !== 0 || !encoded.stdout.length) throw new Error('Could not encode the introduction audio.');
await writeFile(file, encoded.stdout);
console.log(`Saved Jiwon’s introduction to ${fileURLToPath(file)}`);
