import { readdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { accountConfig } from '../server/accounts/supabase.ts';
import { createSupabaseLearningFiles, supabaseSecret } from '../server/accounts/supabaseStorage.ts';

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const directory = resolve(process.env.VERBA_MEMORY_DIR || '.data/learning');
const apply = process.argv.includes('--apply');
const folders = await readdir(directory, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
  if (error.code === 'ENOENT') return [];
  throw error;
});
const originals = [];
for (const folder of folders) {
  if (!folder.isDirectory() || !uuid.test(folder.name)) continue;
  const markdown = await readFile(resolve(directory, folder.name, 'korean.md'), 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return '';
    throw error;
  });
  if (markdown.trim()) originals.push({ user: folder.name, markdown });
}
console.log(`Found ${originals.length} local learning notebook(s).`);
if (!apply) console.log('Dry run only. Use --apply to copy missing notebooks; originals are never deleted.');
else {
  const config = accountConfig(process.env);
  if (!config) throw new Error('Configure the existing Supabase project first.');
  const storage = createSupabaseLearningFiles(config, supabaseSecret(process.env));
  let copied = 0, identical = 0;
  for (const { user, markdown } of originals) {
    if (await storage.importMissing(user, markdown) === 'copied') copied++;
    else identical++;
    if (await storage.read(user) !== markdown) throw new Error('Cloud notebook verification failed; local original is unchanged.');
  }
  console.log(`Copied ${copied}, already identical ${identical}. Verified ${copied + identical} cloud notebook(s) against the originals. Local notebooks were not changed.`);
}
