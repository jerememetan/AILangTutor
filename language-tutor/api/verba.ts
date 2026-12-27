import { accountConfig, accountIdentity } from '../server/accounts/supabase.ts';
import { createSupabaseLearningFiles, supabaseSecret } from '../server/accounts/supabaseStorage.ts';
import { createCloudLessonHandler, createSupabaseRoomStore } from '../server/lesson/cloudRooms.ts';
import { createRealtimeProvider } from '../server/lesson/inworldRealtime.ts';
import { createElevenLabsVoice } from '../server/lesson/elevenLabsVoice.ts';

export function createVercelApi(env: NodeJS.ProcessEnv) {
  const config = accountConfig(env);
  const allowed = new Set((env.VERBA_BETA_USER_IDS || '').split(',').map((value) => value.trim()).filter(Boolean));
  const json = (value: unknown, status = 200) => Response.json(value, { status, headers: { 'Cache-Control': 'no-store' } });
  let cloud: ReturnType<typeof createCloudLessonHandler> | undefined;
  return async (request: Request) => {
    const target = new URL(request.url);
    // Vercel may present the original URL or the internal rewrite destination.
    if (target.pathname === '/api/verba') {
      const route = target.searchParams.get('route');
      if (!route || !/^(?:lesson|account)\/[a-z0-9/-]+$/i.test(route)) return json({ error: 'Unsupported API route.' }, 404);
      target.pathname = '/api/' + route;
      target.search = '';
      request = new Request(target, request);
    }
    if (target.pathname === '/api/account/config' && request.method === 'GET') {
      return json(config ? { enabled: true, url: config.url, publishableKey: config.publishableKey } : { enabled: false });
    }
    if (!config || !env.SUPABASE_SECRET_KEY || !allowed.size) {
      // Fail closed: local files and unlimited paid provider calls are not production defaults.
      return json({ error: 'The Verba beta server is not configured yet.' }, 503);
    }
    try {
      if (!cloud) {
        const secret = supabaseSecret(env);
        cloud = createCloudLessonHandler(createRealtimeProvider(env), createElevenLabsVoice(env), {
          authenticate: accountIdentity(config), allowUser: (id) => allowed.has(id),
          files: createSupabaseLearningFiles(config, secret), rooms: createSupabaseRoomStore(config, secret),
        });
      }
      return await cloud(request);
    } catch {
      return json({ error: 'The Verba beta server could not complete the request.' }, 503);
    }
  };
}

export default { fetch: createVercelApi(process.env) };
