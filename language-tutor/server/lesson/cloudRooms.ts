import { randomUUID } from 'node:crypto';
import type { LearningFiles } from '../accounts/learningFiles.ts';
import type { AccountConfig } from '../accounts/supabase.ts';
import { supabaseAdminFetch } from '../accounts/supabaseStorage.ts';
import { createLessonHandler, maxRequestBytes } from './handler.ts';
import type { LessonSnapshot } from './handler.ts';
import type { RealtimeProvider } from './inworldRealtime.ts';
import type { TutorVoice } from './elevenLabsVoice.ts';

export type CloudRoomStore = {
  acquire(owner: string, lease: string): Promise<{ acquired: boolean; state?: LessonSnapshot | null }>;
  read(owner: string): Promise<LessonSnapshot | null>;
  finish(owner: string, lease: string, state: LessonSnapshot | null): Promise<boolean>;
  release(owner: string, lease: string): Promise<void>;
};

export function createSupabaseRoomStore(config: AccountConfig, secret: string, fetcher = fetch): CloudRoomStore {
  const request = supabaseAdminFetch(config, secret, fetcher);
  async function rpc<T>(name: string, parameters: object): Promise<T> {
    const response = await request(`/rest/v1/rpc/${name}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(parameters),
    });
    if (!response.ok) throw new Error(`Cloud lesson state ${name} failed (${response.status}).`);
    const body = await response.text();
    return (body ? JSON.parse(body) : undefined) as T;
  }
  return {
    acquire: (owner, lease) => rpc('verba_acquire_room', { p_owner: owner, p_lease: lease }),
    read: (owner) => rpc('verba_read_room', { p_owner: owner }),
    finish: (owner, lease, state) => rpc('verba_finish_room', { p_owner: owner, p_lease: lease, p_state: state }),
    release: (owner, lease) => rpc('verba_release_room', { p_owner: owner, p_lease: lease }),
  };
}

const error = (status: number, message: string) => Response.json({ error: message }, { status, headers: { 'Cache-Control': 'no-store' } });

// Preserve the original HTTP streaming response while cleaning up the request-scoped room on completion.
function finishStream(response: Response, dispose: () => void) {
  if (!response.body) { dispose(); return response; }
  const reader = response.body.getReader();
  return new Response(new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const part = await reader.read();
        if (part.done) { controller.close(); dispose(); }
        else controller.enqueue(part.value);
      } catch (reason) { controller.error(reason); dispose(); }
    },
    async cancel(reason) { dispose(); await reader.cancel(reason).catch(() => {}); },
  }), { status: response.status, headers: response.headers });
}

export function createCloudLessonHandler(provider: RealtimeProvider | null, voice: TutorVoice | null, options: {
  authenticate(request: Request): Promise<string | null>;
  allowUser(userId: string): boolean;
  files: LearningFiles;
  rooms: CloudRoomStore;
}) {
  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    if (request.headers.get('sec-fetch-site') === 'cross-site' ||
      (request.headers.has('origin') && request.headers.get('origin') !== url.origin)) return error(403, 'Open the lesson from Verba.');
    if (Number(request.headers.get('content-length')) > maxRequestBytes) return error(413, 'That recording is too long.');
    let owner: string | null;
    try { owner = await options.authenticate(request); }
    catch { return error(503, 'Your account could not be verified right now. Try again.'); }
    if (!owner) return error(401, 'Sign in with Google to continue.');
    if (!options.allowUser(owner)) return error(403, 'This account is not invited to the Verba beta yet.');
    const identity = owner;
    // Every invocation builds its own room, with the previously committed snapshot and restricted-tool mode.
    const handler = createLessonHandler(provider, voice, { accounts: { authenticate: async () => identity, files: options.files } });
    if (url.pathname === '/api/account/learning' && request.method === 'GET') return handler(request);
    const audio = request.method === 'GET' && /^\/api\/lesson\/sessions\/[a-f0-9-]{36}\/audio\/[a-f0-9-]{36}$/i.test(url.pathname);
    if (audio) {
      // Audio playback is read-only; it must not hold the learner's mutation lease while streaming.
      try {
        const state = await options.rooms.read(identity);
        if (state) handler.restore(state, identity);
        const response = await handler(request);
        return finishStream(response, handler.dispose);
      } catch { handler.dispose(); return error(503, 'The tutor audio could not be opened. Try again.'); }
    }
    if (request.method !== 'POST' || !url.pathname.startsWith('/api/lesson/sessions')) return error(404, 'Lesson action unavailable.');

    const lease = randomUUID();
    let acquired = false;
    try {
      const room = await options.rooms.acquire(identity, lease);
      if (!room.acquired) return error(409, 'The previous lesson request is still processing. Try again shortly.');
      acquired = true;
      if (room.state) handler.restore(room.state, identity);
      const response = await handler(request);
      // Commit state before the client sees the accepted turn, so retries can be deduplicated on another instance.
      if (!await options.rooms.finish(identity, lease, handler.snapshot(identity))) throw new Error('Lesson lease expired before commit.');
      acquired = false;
      return response;
    } catch {
      console.warn('[Verba] Cloud lesson state unavailable.');
      return error(503, 'Your lesson could not be saved right now. Retry the request.');
    } finally {
      handler.dispose();
      if (acquired) await options.rooms.release(identity, lease).catch(() => {});
    }
  };
}
