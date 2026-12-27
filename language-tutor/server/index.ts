import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { createElevenLabsVoice } from './lesson/elevenLabsVoice.ts';
import { createLessonHandler, maxRequestBytes } from './lesson/handler.ts';
import { createRealtimeProvider } from './lesson/inworldRealtime.ts';
import { accountConfig, accountIdentity } from './accounts/supabase.ts';
import { createLearningFiles } from './accounts/learningFiles.ts';
import { createVercelApi } from '../api/verba.ts';

const port = 8787;
const clientRoot = fileURLToPath(new URL('../dist', import.meta.url));
const provider = createRealtimeProvider(process.env);
const voice = createElevenLabsVoice(process.env);
const config = accountConfig(process.env);
const memoryDirectory = process.env.VERBA_MEMORY_DIR || fileURLToPath(new URL('../.data/learning', import.meta.url));
const cloudBackend = process.env.VERBA_BACKEND === 'supabase';
const lesson = cloudBackend ? createVercelApi(process.env) : createLessonHandler(provider, voice, { accounts: config ? {
  authenticate: accountIdentity(config), files: createLearningFiles(memoryDirectory),
} : null });
const contentTypes: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.webp': 'image/webp',
  '.vrm': 'model/gltf-binary', '.svg': 'image/svg+xml',
  '.mp3': 'audio/mpeg',
};

const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url ?? '/', `http://${request.headers.host ?? `localhost:${port}`}`);
    const method = request.method ?? 'GET';
    if (url.pathname === '/api/account/config' && method === 'GET') {
      response.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      response.end(JSON.stringify(config ? { enabled: true, url: config.url, publishableKey: config.publishableKey } : { enabled: false }));
      return;
    }
    if (url.pathname.startsWith('/api/lesson/') || url.pathname.startsWith('/api/account/')) {
      const headers = new Headers();
      for (const [key, value] of Object.entries(request.headers)) {
        if (Array.isArray(value)) value.forEach((item) => headers.append(key, item));
        else if (value) headers.set(key, value);
      }
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of request.iterator({ destroyOnReturn: false })) {
        size += chunk.length;
        if (size > maxRequestBytes) {
          response.writeHead(413, { 'Content-Type': 'application/json', Connection: 'close' });
          response.end(JSON.stringify({ error: 'That recording is too long. Try a shorter turn.' }));
          return;
        }
        chunks.push(chunk);
      }
      const result = await lesson(new Request(url, {
        method, headers, body: size && method !== 'GET' && method !== 'HEAD' ? Buffer.concat(chunks) : undefined,
      }));
      response.writeHead(result.status, Object.fromEntries(result.headers));
      if (result.body) await pipeline(Readable.fromWeb(result.body), response);
      else response.end();
      return;
    }

    if (method !== 'GET' && method !== 'HEAD') {
      response.writeHead(405).end();
      return;
    }
    const path = decodeURIComponent(url.pathname);
    const extension = extname(path);
    const file = resolve(clientRoot, extension ? '.' + path : 'index.html');
    if (!file.startsWith(clientRoot + sep)) {
      response.writeHead(404).end();
      return;
    }
    const bytes = await readFile(file).catch(() => null);
    if (!bytes) {
      response.writeHead(404).end(extension ? 'Asset unavailable' : 'Run npm run build to serve the app here.');
      return;
    }
    response.writeHead(200, {
      'Content-Type': contentTypes[extname(file)] ?? 'application/octet-stream',
      'Cache-Control': path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
    });
    response.end(method === 'HEAD' ? undefined : bytes);
  } catch {
    if (response.destroyed) return;
    if (response.headersSent) response.destroy();
    else {
      response.writeHead(500, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ error: 'The lesson server could not complete the request.' }));
    }
  }
});

server.listen(port, '127.0.0.1', () => {
  console.log(`Verba lesson API and built app at http://127.0.0.1:${port}`);
  if (!provider) console.log('Set INWORLD_API_KEY in .env.lesson.local to start live lessons.');
  if (!voice) console.log('Set ELEVENLABS_API_KEY and ELEVENLABS_VOICE_ID in .env.lesson.local for Jiwon’s voice.');
  if (!config) console.log('Configure Supabase accounts in .env.lesson.local to enable Google sign-in and saved lessons.');
  if (config) console.log(`Lesson and notebook storage: ${cloudBackend ? 'Supabase (Vercel-compatible beta mode)' : 'local'}.`);
});
