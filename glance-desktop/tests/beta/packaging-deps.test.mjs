import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const desktop = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));
const root = path.dirname(desktop);
const copiedRootFiles = new Set(
  fs.readdirSync(desktop).filter((name) => /\.(js|cjs)$/.test(name)),
);

function resolveLocalRequire(fromFile, spec) {
  const base = path.resolve(path.dirname(fromFile), spec);
  const candidates = [base, `${base}.js`, `${base}.cjs`, `${base}.json`, path.join(base, 'index.js')];
  return candidates.find((candidate) => fs.existsSync(candidate) && fs.statSync(candidate).isFile()) || null;
}

function collectRequires(filePath) {
  const source = fs.readFileSync(filePath, 'utf8');
  const specs = [];
  const pattern = /\brequire\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/g;
  let match;
  while ((match = pattern.exec(source)) !== null) specs.push(match[1]);
  return specs;
}

test('every local require reachable from main.js is copied by the Windows packager', () => {
  const seen = new Set();
  const missing = [];
  const queue = [path.join(desktop, 'main.js')];
  while (queue.length > 0) {
    const file = queue.shift();
    if (seen.has(file)) continue;
    seen.add(file);
    for (const spec of collectRequires(file)) {
      const resolved = resolveLocalRequire(file, spec);
      if (!resolved) {
        missing.push(`${path.relative(root, file)} -> ${spec} (not found)`);
        continue;
      }
      const relative = path.relative(desktop, resolved);
      if (relative.startsWith('..') || relative.includes(path.sep) || !copiedRootFiles.has(relative)) {
        missing.push(`${path.relative(root, file)} -> ${spec} (${path.relative(root, resolved)} not copied)`);
        continue;
      }
      queue.push(resolved);
    }
  }
  assert.deepEqual(missing, []);
  assert.ok(copiedRootFiles.has('theme-registry.js'));
  assert.ok(seen.size > 10, 'expected main.js to traverse its desktop runtime modules');
});

test('github bridge static runtime imports are all copied into the packaged app', () => {
  const bridgeFile = path.join(root, 'glance-github', 'github-bridge.mjs');
  const source = fs.readFileSync(bridgeFile, 'utf8');
  const pattern = /\bfrom\s+['"]([^'"]+)['"]/g;
  const problems = [];
  let match;
  while ((match = pattern.exec(source)) !== null) {
    const spec = match[1];
    if (spec.startsWith('node:')) continue;
    if (spec.startsWith('../glance-desktop/')) {
      const rel = spec.slice('../glance-desktop/'.length);
      const resolved = path.resolve(desktop, rel);
      const desktopRelative = path.relative(desktop, resolved);
      if (desktopRelative.includes(path.sep) || !copiedRootFiles.has(desktopRelative)) {
        problems.push(`${spec} is not in the packaged root JS set`);
      }
      assert.ok(fs.existsSync(resolved), `${spec} should exist in the source tree`);
    } else if (spec.startsWith('./')) {
      problems.push(`${spec} would require an extra glance-github module not copied by package-win`);
    } else if (spec.startsWith('.')) {
      problems.push(`${spec} is outside the packaged copy set`);
    }
  }
  assert.deepEqual(problems, []);
});

test('packaged desktop root does not depend on renderer source files', () => {
  const main = fs.readFileSync(path.join(desktop, 'main.js'), 'utf8');
  assert.doesNotMatch(main, /require\(['"]\.\/renderer\//);
  assert.doesNotMatch(main, /renderer\/src\/theme-registry/);
  assert.ok(fs.existsSync(path.join(desktop, 'theme-registry.js')));
});
