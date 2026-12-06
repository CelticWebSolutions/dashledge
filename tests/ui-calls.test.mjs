import test from 'node:test';
import assert from 'node:assert/strict';
import {readdir, readFile} from 'node:fs/promises';

// A statement that only calls a name, `name();`, must call something the file defines or
// imports. A leftover call to a removed helper throws only when its code runs, as
// `restoreUpdate()` did at the end of Updates & about.
test('bare calls in ui/ name a function the file defines', async () => {
  const dir = new URL('../ui/', import.meta.url);
  for (const file of (await readdir(dir)).filter(name => name.endsWith('.js'))) {
    const source = await readFile(new URL(file, dir), 'utf8');
    const calls = new Set([...source.matchAll(/(?:^|[;{}]\s*)([a-zA-Z_$][\w$]*)\(\);/gm)].map(m => m[1]));
    for (const name of calls) {
      const defined = new RegExp(`(function\\s*\\*?\\s*${name}\\b|(const|let|var)\\s+${name}\\b|[,{(]\\s*${name}\\s*[,})=]|\\b${name}\\s*=|import[^;]*\\b${name}\\b|window\\.${name}\\b)`);
      assert.match(source, defined, `ui/${file} calls ${name}() but never defines it`);
    }
  }
});
