import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

export type LearningFiles = {
  read(userId: string): Promise<string>;
  update(userId: string, edit: (previous: string) => Promise<string>): Promise<string>;
};
const queues = new Map<string, Promise<string>>();
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

export function createLearningFiles(directory: string): LearningFiles {
  const root = resolve(directory);
  function path(userId: string) {
    if (!uuid.test(userId)) throw new Error('Invalid learner identity.');
    return join(root, userId, 'korean.md');
  }
  async function read(userId: string) {
    try {
      const markdown = await readFile(path(userId), 'utf8');
      if (markdown.length > 16_000) throw new Error('Learning notes exceed the 16000 character limit.');
      return markdown;
    }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return ''; throw error; }
  }
  return {
    read,
    async update(userId, edit) {
      const file = path(userId);
      const previous = queues.get(file);
      const work = (previous ?? Promise.resolve('')).catch(() => '').then(async () => {
        const current = await read(userId);
        const next = await edit(current);
        if (typeof next !== 'string' || !next.trim() || next.length > 16_000) throw new Error('Learning notes must contain 1–16000 characters.');
        if (next === current) return current;
        await mkdir(join(root, userId), { recursive: true, mode: 0o700 });
        const temporary = file + '.' + randomUUID() + '.tmp';
        try {
          await writeFile(temporary, next, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
          await rename(temporary, file);
        } finally { await unlink(temporary).catch(() => {}); }
        return next;
      });
      queues.set(file, work);
      try { return await work; }
      finally { if (queues.get(file) === work) queues.delete(file); }
    },
  };
}
