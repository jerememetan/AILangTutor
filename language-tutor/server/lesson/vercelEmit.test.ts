import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import ts from 'typescript';

test('the Vercel TypeScript compiler emits an API that runs as plain JavaScript', async () => {
  const root = resolve(import.meta.dirname, '../..');
  const output = await mkdtemp(join(tmpdir(), 'verba-vercel-emit-'));
  try {
    const config = ts.readConfigFile(join(root, 'tsconfig.json'), ts.sys.readFile);
    assert.equal(config.error, undefined);
    const converted = ts.convertCompilerOptionsFromJson(config.config.compilerOptions ?? {}, root);
    assert.deepEqual(converted.errors, []);
    // Exercise production emit independently of Node type dependency installation.
    // Vercel loads the emitted .js rather than Node's local TS strip-types path.
    const program = ts.createProgram([join(root, 'api/verba.ts')], {
      ...converted.options, rootDir: root, outDir: output, noEmit: false, noCheck: true,
    });
    const emitted = program.emit();
    assert.equal(emitted.emitSkipped, false);
    assert.deepEqual(emitted.diagnostics, []);
    await writeFile(join(output, 'package.json'), '{"type":"module"}\n');
    const { createVercelApi } = await import(pathToFileURL(join(output, 'api/verba.js')).href);
    const api = createVercelApi({ SUPABASE_URL: 'https://project.supabase.co', SUPABASE_PUBLISHABLE_KEY: 'public-test' });
    const response = await api(new Request('https://app.example/api/verba?route=account/config'));
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { enabled: true, url: 'https://project.supabase.co', publishableKey: 'public-test' });
    const closed = await api(new Request('https://app.example/api/lesson/sessions', { method: 'POST' }));
    assert.equal(closed.status, 503);
  } finally {
    await rm(output, { recursive: true, force: true });
  }
});
