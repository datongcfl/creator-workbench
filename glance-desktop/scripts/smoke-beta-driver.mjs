import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { identityGate, identityHeld, legacyAuditFile, legacyAuditContents, alphaRepo, betaRepo, damagedModelContents, damagedModelFile, damagedModelMarker, legacyNoteContents, legacyNoteBackup, legacyNoteFile, legacyNoteMarker, unselectedLegacyMarker, secondaryRepo, s05Repo, s05RepoKey, stateFile, damagedScopedMeta, scopedMetaFile, scopedMetaRow, smokeMetaKey, starOnlyRepo, syntheticPartName } from './smoke-beta-fixture.mjs';

const expectedVersion = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const require = createRequire(import.meta.url);
const crossWriterPart = {
  fullName: 'synthetic/followup-cross-writer',
  url: 'https://github.com/synthetic/followup-cross-writer', stance: 'watch',
};

function catalogFixtureActions(dir, waitFor, defaultPart = crossWriterPart) {
  const { runMcpSession } = require('../mcp-client');
  const catalogFile = join(dir, 'workbench-memory-accounts', '101', 'parts-catalog.json');
  const readPart = (fullName = defaultPart.fullName) =>
    JSON.parse(readFileSync(catalogFile, 'utf8')).items.find(entry => entry.fullName === fullName);
  const mcpCall = command => runMcpSession({
    command: process.env.WORKBENCH_BETA_SMOKE_NODE,
    args: [fileURLToPath(new URL('../workbench-mcp.mjs', import.meta.url))],
    env: { WORKBENCH_USER_DATA: dir },
  }, async session => {
    const result = await session.sendRequest('tools/call', {
      name: 'workbench_save_part_catalog_item', arguments: { ...defaultPart, ...command },
    });
    return JSON.parse(result.content[0].text);
  });
  const card = name =>
    `[...document.querySelectorAll('[data-testid="parts-catalog-card"]')].find(row => row.querySelector('.wb-repo-title')?.textContent.trim() === ${JSON.stringify(name)})`;
  const button = (name, label) => `(() => {
    const row = ${card(name)};
    const button = [...(row?.querySelectorAll('button') || [])].find(el => el.textContent.trim() === ${JSON.stringify(label)});
    if (!button || button.disabled) return false;
    button.click(); return true;
  })()`;
  const field = (name, selector) => `(${card(name)})?.querySelector(${JSON.stringify(selector)})`;
  const noteInput = 'textarea[placeholder="记录适用场景、坑点或接入注意事项..."], input[placeholder="记录适用场景、坑点或接入注意事项..."]';
  const tagsInput = 'textarea[placeholder="如：dark mode"], input[placeholder="如：markdown, editor, 暗色主题"]';
  const edit = async (name, selector, value) => waitFor(`(() => {
    const node = ${field(name, selector)};
    if (!node) return false;
    const prototype = node instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, 'value').set.call(node, ${JSON.stringify(value)});
    node.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`, 'type into the real catalog editor');
  const openCatalog = async () => {
    await waitFor(activate('配件'), 'open parts view for catalog crossover');
    await waitFor(`(() => {
      const tab = document.querySelector('[data-testid="parts-tab-catalog"]');
      if (!tab) return false;
      tab.click(); return true;
    })()`, 'open the real catalog tab');
  };

  return { catalogFile, readPart, mcpCall, card, button, field, noteInput, tagsInput, edit, openCatalog };
}

async function smokeCatalogCrossWrite(webContents, dir, waitFor, waitForDisk) {
  const { catalogFile, readPart, mcpCall, card, button, field, noteInput, tagsInput, edit, openCatalog } =
    catalogFixtureActions(dir, waitFor);
  // Reproduce the actual UI mutation, not a direct fabricated IPC payload.
  await mcpCall({ note: 'synthetic original note' });
  await openCatalog();
  await waitFor(button(crossWriterPart.fullName, '编辑'), 'open a desktop draft before MCP appends');
  const appended = await mcpCall({ note: 'MCP concurrent note' });
  assert.equal(appended.noteStatus, 'appended');
  await edit(crossWriterPart.fullName, tagsInput, 'desktop-tag');
  await waitFor(button(crossWriterPart.fullName, '保存配件'), 'click save after changing only tags');
  await waitForDisk(() => readPart()?.tags.includes('desktop-tag'), 'desktop tag saved through the real form');
  assert.equal(readPart().note, 'synthetic original note\nMCP concurrent note',
    'saving only tags in the open desktop form must not overwrite a later MCP append');
  await waitFor(`!(${field(crossWriterPart.fullName, noteInput)})`, 'tag-only save closed its editor');
  const third = await mcpCall({ note: 'MCP follow-up note' });
  assert.equal(third.item.note, 'synthetic original note\nMCP concurrent note\nMCP follow-up note');
  assert.equal(readPart().note, third.item.note);
  assert.deepEqual(readPart().tags, ['desktop-tag']);

  const replacement = {
    fullName: 'synthetic/followup-desktop-replace',
    url: 'https://github.com/synthetic/followup-desktop-replace',
  };
  await mcpCall({ ...replacement, note: 'synthetic seed' });
  await waitFor(activate('仓库'), 'leave the catalog to reload the new fixture row');
  await openCatalog();
  await waitFor(button(replacement.fullName, '编辑'), 'open the explicit note edit before a concurrent append');
  await edit(replacement.fullName, noteInput, 'desktop stale note draft');
  await edit(replacement.fullName, tagsInput, 'stale-tag');
  await mcpCall({ ...replacement, note: 'MCP while draft open' });
  const beforeConflict = readFileSync(catalogFile);
  const backupBefore = readFileSync(catalogFile + '.bak');
  await waitFor(button(replacement.fullName, '保存配件'), 'attempt to replace an explicitly edited stale note');
  await waitFor(`document.querySelector('[data-testid="page-feedback"]')?.textContent.includes('配件备注已被其他操作更新')`,
    'the actual UI reports a note conflict');
  assert.deepEqual(readFileSync(catalogFile), beforeConflict, 'a conflict writes neither stale note nor sibling changes');
  assert.deepEqual(readFileSync(catalogFile + '.bak'), backupBefore);
  await waitFor(`(${field(replacement.fullName, noteInput)})?.value === 'desktop stale note draft'`,
    'the unsaved draft is not cleared on conflict');
  await waitFor(`(${card(replacement.fullName)})?.querySelector('.wb-repo-memo')?.textContent.includes('MCP while draft open')`,
    'the unchanged form now shows the latest stored note separately');
  await waitFor(button(replacement.fullName, '取消编辑'), 'cancel and reopen against the latest note');
  await waitFor(button(replacement.fullName, '编辑'), 'open on the current note');
  await edit(replacement.fullName, noteInput, 'desktop explicit full replacement');
  await waitFor(button(replacement.fullName, '保存配件'), 'save current explicit replacement');
  await waitForDisk(() => readPart(replacement.fullName)?.note === 'desktop explicit full replacement',
    'non-conflicting full replacement via desktop form');
  await waitFor(`!(${field(replacement.fullName, noteInput)})`, 'replacement closed its editor');
  await waitFor(button(replacement.fullName, '编辑'), 'open the editor for a deliberate clear');
  await edit(replacement.fullName, noteInput, '');
  await waitFor(button(replacement.fullName, '保存配件'), 'explicitly clear the current note');
  await waitForDisk(() => readPart(replacement.fullName)?.note === '', 'explicit clear via desktop form');
  const afterClear = await mcpCall({ ...replacement, note: 'MCP after explicit clear' });
  assert.equal(afterClear.item.note, 'MCP after explicit clear');
}

const s01Part = {
  fullName: 'synthetic/s01-field-merge',
  url: 'https://github.com/synthetic/s01-field-merge',
  stance: 'watch',
};
const s01Reverse = {
  ...s01Part, fullName: 'synthetic/s01-reversed',
  url: 'https://github.com/synthetic/s01-reversed',
};
const s01Conflict = {
  ...s01Part, fullName: 'synthetic/s01-field-conflict',
  url: 'https://github.com/synthetic/s01-field-conflict',
};
const s01Metadata = {
  description: 'S01 fixture preserved description', language: 'TypeScript', licenseName: 'MIT', safeLicense: true,
};
const sameS01Metadata = (actual, seed) => {
  for (const key of ['fullName', 'url', 'description', 'language', 'licenseName', 'safeLicense', 'adoptedInRepos', 'createdAt'])
    assert.deepEqual(actual[key], seed[key], 'S01 untouched ' + key);
};

async function smokeCatalogFieldMerges(webContents, dir, waitFor, waitForDisk) {
  const { catalogFile, readPart, mcpCall, card, button, field, noteInput, tagsInput, edit, openCatalog } =
    catalogFixtureActions(dir, waitFor, s01Part);
  const capture = async (part, filename) => {
    const target = process.env.WORKBENCH_BETA_SMOKE_CAPTURE_DIR;
    if (!target) return;
    await webContents.executeJavaScript(`(${card(part.fullName)})?.scrollIntoView({block:'center'})`);
    writeFileSync(join(target, filename), (await webContents.capturePage()).toPNG());
  };
  const save = part => waitFor(button(part.fullName, '保存配件'), 'S01 click actual desktop save for ' + part.fullName);
  const openEdit = part => waitFor(button(part.fullName, '编辑'), 'S01 open actual form for ' + part.fullName);
  const checkClosed = part => waitFor(`!(${field(part.fullName, noteInput)})`, 'S01 the successful editor closes');
  const setStance = (part, value) => waitFor(`(() => {
    const input = ${field(part.fullName, 'select[aria-label="配件库定位"]')};
    if (!input) return false;
    input.value = ${JSON.stringify(value)};
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`, 'S01 select a new stance in the desktop form');
  const seed = async (part) => {
    const initial = await mcpCall({ ...part, ...s01Metadata, note: 'S01 original single-line note',
      tags: ['original-tag'] });
    assert.equal(initial.saved, true);
    // Seed ordinary synthetic adoption metadata through the real desktop IPC;
    // all later editor actions go through the rendered form.
    const rows = await webContents.executeJavaScript(`window.workbenchAPI.savePartCatalogItem(${JSON.stringify({
      fullName: part.fullName, adoptedInRepos: ['repo:1010'],
    })})`);
    const seeded = rows.find(row => row.fullName === part.fullName);
    assert.deepEqual(seeded.adoptedInRepos, ['repo:1010']);
    return seeded;
  };
  const original = await seed(s01Part);
  const reverseOriginal = await seed(s01Reverse);
  const conflictOriginal = await seed(s01Conflict);
  await waitFor(activate('仓库'), 'S01 reload newly seeded isolated rows');
  await openCatalog();

  await openEdit(s01Part);
  const cross = await mcpCall({ ...s01Part, stance: 'avoid', tags: ['changed-by-mcp'] });
  assert.equal(cross.saved, true);
  assert.equal(cross.item.stance, 'avoid');
  assert.deepEqual(cross.item.tags, ['changed-by-mcp']);
  assert.deepEqual(readPart(), cross.item, 'S01 first successful MCP receipt matches the disk');
  await edit(s01Part.fullName, noteInput, 'note only');
  await save(s01Part);
  await waitForDisk(() => readPart()?.note === 'note only', 'S01 desktop note committed');
  const merged = readPart();
  assert.equal(merged.stance, 'avoid', 'S01 note-only desktop save must not roll back the authorized MCP stance');
  assert.deepEqual(merged.tags, ['changed-by-mcp'], 'S01 note-only desktop save must not roll back MCP tags');
  sameS01Metadata(merged, original);
  await checkClosed(s01Part);
  await waitFor(`document.querySelector('[data-testid="page-feedback"]')?.textContent.includes('已更新 synthetic/s01-field-merge')`,
    'S01 the desktop save acknowledges the merged update');
  await waitFor(`(${card(s01Part.fullName)})?.textContent.includes('changed-by-mcp') &&
    (${card(s01Part.fullName)})?.textContent.includes('已标淘汰 · 避坑') && (${card(s01Part.fullName)})?.textContent.includes('note only')`,
  'S01 merged display agrees with the disk');
  await capture(s01Part, 's01-fields-merged.png');

  await openEdit(s01Reverse);
  await edit(s01Reverse.fullName, noteInput, 'desktop first note');
  await save(s01Reverse);
  await waitForDisk(() => readPart(s01Reverse.fullName)?.note === 'desktop first note', 'S01 reversed: desktop saves first');
  await checkClosed(s01Reverse);
  const reversed = await mcpCall({ ...s01Reverse, stance: 'avoid', tags: ['mcp-after-desktop'] });
  assert.equal(reversed.saved, true);
  assert.equal(reversed.item.note, 'desktop first note');
  assert.equal(reversed.item.stance, 'avoid');
  assert.deepEqual(reversed.item.tags, ['mcp-after-desktop']);
  assert.deepEqual(readPart(s01Reverse.fullName), reversed.item);
  sameS01Metadata(reversed.item, reverseOriginal);

  await waitFor(activate('备选观察'), 'S01 filter to the open version’s stance before the conflict');
  await openEdit(s01Conflict);
  await setStance(s01Conflict, 'preferred');
  await edit(s01Conflict.fullName, tagsInput, 'desktop draft tag');
  await edit(s01Conflict.fullName, noteInput, 'desktop sibling draft');
  const concurrent = await mcpCall({ ...s01Conflict, stance: 'avoid', tags: ['mcp-wins-tag'] });
  assert.equal(concurrent.saved, true);
  const bytes = readFileSync(catalogFile);
  const backup = readFileSync(catalogFile + '.bak');
  await save(s01Conflict);
  await waitFor(`(() => {
    const feedback = document.querySelector('[data-testid="page-feedback"]')?.textContent || '';
    return feedback.includes('配件定位、标签已被其他操作更新') && feedback.includes('草稿仍保留');
  })()`, 'S01 same edited fields report a conflict');
  assert.deepEqual(readFileSync(catalogFile), bytes, 'S01 sibling note does not partially write on field conflict');
  assert.deepEqual(readFileSync(catalogFile + '.bak'), backup);
  await waitFor(`(${field(s01Conflict.fullName, noteInput)})?.value === 'desktop sibling draft' &&
    (${field(s01Conflict.fullName, tagsInput)})?.value === 'desktop draft tag' &&
    (${field(s01Conflict.fullName, 'select[aria-label="配件库定位"]')})?.value === 'preferred'`,
  'S01 the conflicting fields and sibling edit all remain in the actual open editor');
  await waitFor(`(${card(s01Conflict.fullName)})?.querySelector('.wb-repo-badges')?.textContent.includes('已标淘汰 · 避坑') &&
    (${field(s01Conflict.fullName, tagsInput)})?.value === 'desktop draft tag'`,
    'S01 refresh shows the actual new stance without losing the still-open filtered draft');
  assert.deepEqual(readPart(s01Conflict.fullName), concurrent.item);
  assert.equal(concurrent.item.note, 'S01 original single-line note');
  sameS01Metadata(concurrent.item, conflictOriginal);
  await capture(s01Conflict, 's01-conflict-draft.png');
  assert.equal(await webContents.executeJavaScript(`(${card(s01Conflict.fullName)})?.querySelector('.wb-repo-title')?.textContent`), s01Conflict.fullName);
}

const s02Part = {
  fullName: 'synthetic/s02-multiline-note',
  url: 'https://github.com/synthetic/s02-multiline-note', stance: 'watch',
};
const s02Original = 'line one\nline two';
const s02Edited = 'line one\nline two!';
const s02Legacy = {
  ...s02Part, fullName: 'synthetic/s02-legacy-cr-note',
  url: 'https://github.com/synthetic/s02-legacy-cr-note',
};
const s02LegacyEdited = 'legacy first\rlegacy second!';

async function smokeCatalogMultilineNote(webContents, dir, waitFor, waitForDisk) {
  const { catalogFile, readPart, mcpCall, card, button, field, noteInput, edit, openCatalog } =
    catalogFixtureActions(dir, waitFor, s02Part);
  const first = await mcpCall({ note: 'line one', tags: ['s02-fixture'] });
  assert.equal(first.noteStatus, 'appended');
  const second = await mcpCall({ note: 'line two' });
  assert.equal(second.noteStatus, 'appended');
  assert.deepEqual(readPart(), second.item);
  assert.equal(second.item.note, s02Original);
  const legacy = await mcpCall({ ...s02Legacy, note: 'legacy first\rlegacy second', appendNote: false });
  assert.equal(legacy.item.note, 'legacy first\rlegacy second', 'import a legitimate synthetic legacy bare-CR note');

  await waitFor(activate('仓库'), 'S02 reload its fresh note fixtures');
  await openCatalog();
  const open = () => waitFor(button(s02Part.fullName, '编辑'), 'S02 open the note editor');
  const save = () => waitFor(button(s02Part.fullName, '保存配件'), 'S02 save the actual form');
  const value = () => webContents.executeJavaScript(`(${field(s02Part.fullName, noteInput)})?.value`);
  const capture = async file => {
    const destination = process.env.WORKBENCH_BETA_SMOKE_CAPTURE_DIR;
    if (!destination) return;
    await webContents.executeJavaScript(`(${card(s02Part.fullName)})?.scrollIntoView({block:'center'})`);
    writeFileSync(join(destination, file), (await webContents.capturePage()).toPNG());
  };
  await open();
  await waitFor(`Boolean(${field(s02Part.fullName, noteInput)})`, 'S02 actual note input mounted');
  const rendered = await value();
  assert.equal(rendered, s02Original, 'S02 note must already show both lines before any user edit');
  assert.equal(await webContents.executeJavaScript(`(${field(s02Part.fullName, noteInput)})?.tagName`), 'TEXTAREA');
  await capture('s02-note-open.png');
  await edit(s02Part.fullName, noteInput, rendered + '!');
  await save();
  await waitForDisk(() => readPart()?.note.endsWith('!'), 'S02 desktop edit persisted');
  assert.equal(readPart().note, s02Edited, 'changing only the last character must preserve the original line boundary');
  assert.deepEqual(readPart().tags, ['s02-fixture']);
  await waitFor(`!(${field(s02Part.fullName, noteInput)})`, 'S02 completed save closes its editor');
  await waitFor(`(() => {
    const memo = (${card(s02Part.fullName)})?.querySelector('.wb-repo-memo');
    return memo?.textContent.includes(${JSON.stringify(s02Edited)}) && getComputedStyle(memo).whiteSpace === 'pre-wrap';
  })()`, 'S02 saved note displays its line break outside editable mode');
  await capture('s02-note-saved.png');

  const bytes = readFileSync(catalogFile);
  const backup = readFileSync(catalogFile + '.bak');
  const duplicate = await mcpCall({ note: 'line one' });
  assert.equal(duplicate.saved, false, 'S02 first line remains a whole existing line after desktop editing');
  assert.equal(duplicate.noteStatus, 'unchanged');
  assert.equal(duplicate.item.note, s02Edited);
  assert.deepEqual(readFileSync(catalogFile), bytes);
  assert.deepEqual(readFileSync(catalogFile + '.bak'), backup);

  await open();
  assert.equal(await value(), s02Edited, 'S02 reopen presents both exact text lines');
  await edit(s02Part.fullName, noteInput, s02Edited + 'a'.repeat(1001 - s02Edited.length));
  await save();
  await waitFor(`document.querySelector('[data-testid="page-feedback"]')?.textContent.includes('配件备注无效')`,
    'S02 over-cap editor save is still refused rather than shortened');
  assert.equal((await value()).length, 1001, 'S02 the refused draft stays complete in the real form');
  assert.deepEqual(readFileSync(catalogFile), bytes);
  assert.deepEqual(readFileSync(catalogFile + '.bak'), backup);
  await waitFor(button(s02Part.fullName, '取消编辑'), 'discard only the synthetic over-cap draft');

  await waitFor(button(s02Legacy.fullName, '编辑'), 'S02 open the fresh legacy bare-CR note');
  const oldNote = field(s02Legacy.fullName, noteInput);
  await waitFor(`Boolean(${oldNote})`, 'S02 legacy text input mounted');
  const shown = await webContents.executeJavaScript(`(${oldNote})?.value`);
  assert.equal(shown, 'legacy first\nlegacy second', 'S02 the textarea displays bare CR as a line break');
  await edit(s02Legacy.fullName, noteInput, shown + '!');
  await waitFor(button(s02Legacy.fullName, '保存配件'), 'S02 save only a punctuation edit on the legacy note');
  await waitForDisk(() => readPart(s02Legacy.fullName)?.note === s02LegacyEdited, 'S02 legacy bare CR remains byte-exact on disk');
  const legacyBytes = readFileSync(catalogFile);
  const legacyBackup = readFileSync(catalogFile + '.bak');
  const legacyDuplicate = await mcpCall({ ...s02Legacy, note: 'legacy first' });
  assert.equal(legacyDuplicate.saved, false, 'S02 legacy first line also remains a whole existing line');
  assert.equal(legacyDuplicate.noteStatus, 'unchanged');
  assert.equal(legacyDuplicate.item.note, s02LegacyEdited);
  assert.deepEqual(readFileSync(catalogFile), legacyBytes);
  assert.deepEqual(readFileSync(catalogFile + '.bak'), legacyBackup);
  console.log('BETA_S02_BARE_CR_DEDUPE_PASSED');
}

const s03Part = {
  fullName: 'synthetic/s03-literal-tags',
  url: 'https://github.com/synthetic/s03-literal-tags', stance: 'watch',
};
const s03EditPart = {
  ...s03Part, fullName: 'synthetic/s03-tag-operations',
  url: 'https://github.com/synthetic/s03-tag-operations',
};
const s03OriginalTags = ['dark mode', 'client,server'];
const s03AddedTags = [...s03OriginalTags, 'quiet-ui'];

async function smokeCatalogLiteralTags(webContents, dir, waitFor, waitForDisk) {
  const { catalogFile, readPart, mcpCall, card, button, noteInput, tagsInput, edit, openCatalog } =
    catalogFixtureActions(dir, waitFor, s03Part);
  const js = code => webContents.executeJavaScript(code);
  const open = part => waitFor(button(part.fullName, '编辑'), 'S03 open real catalog form');
  const save = part => waitFor(button(part.fullName, '保存配件'), 'S03 submit only through the real catalog form');
  const closed = part => waitFor(`!(${card(part.fullName)})?.querySelector(${JSON.stringify(noteInput)})`,
    'S03 completed form closes');
  const inputValue = part => js(`(${card(part.fullName)})?.querySelector(${JSON.stringify(tagsInput)})?.value`);
  const action = (part, label) => waitFor(`(() => {
    const row = ${card(part.fullName)};
    const element = [...(row?.querySelectorAll('button') || [])].find(
      btn => btn.getAttribute('aria-label') === ${JSON.stringify(label)} && !btn.disabled);
    if (!element) return false;
    element.click();
    return true;
  })()`, 'S03 ' + label);
  const capture = async (part, name) => {
    const target = process.env.WORKBENCH_BETA_SMOKE_CAPTURE_DIR;
    if (!target) return;
    await js(`(${card(part.fullName)})?.scrollIntoView({block:'center'})`);
    writeFileSync(join(target, name), (await webContents.capturePage()).toPNG());
  };
  const first = await mcpCall({ note: 'original note', tags: s03OriginalTags });
  assert.equal(first.saved, true);
  assert.deepEqual(first.item.tags, s03OriginalTags);
  const second = await mcpCall({ ...s03EditPart, note: 'only tags should change', tags: s03OriginalTags });
  assert.deepEqual(second.item.tags, s03OriginalTags);
  await waitFor(activate('仓库'), 'S03 reload separately seeded temporary records');
  await openCatalog();

  // S01 already fixed unchanged fields. These are green controls on master,
  // not proof of an existing failure when the current editor is left untouched.
  const oldBytes = readFileSync(catalogFile);
  const oldBackup = readFileSync(catalogFile + '.bak');
  await open(s03Part); await save(s03Part); await closed(s03Part);
  assert.deepEqual(readFileSync(catalogFile), oldBytes);
  assert.deepEqual(readFileSync(catalogFile + '.bak'), oldBackup);
  assert.deepEqual(readPart().tags, s03OriginalTags);
  await open(s03Part); await edit(s03Part.fullName, noteInput, 'note only!');
  await save(s03Part); await closed(s03Part);
  await waitForDisk(() => readPart()?.note === 'note only!', 'S03 sole note update persists');
  assert.deepEqual(readPart().tags, s03OriginalTags, 'S01 should already protect complex tags on an untouched tag field');

  await open(s03Part);
  const usesSeparateTags = await js(`Boolean((${card(s03Part.fullName)})?.querySelector('[data-testid="catalog-tag-editor"]'))`);
  if (usesSeparateTags) {
    await edit(s03Part.fullName, tagsInput, 'quiet-ui');
    await waitFor(button(s03Part.fullName, '添加标签'), 'S03 append just one literal tag to the draft');
    await capture(s03Part, 's03-one-new-tag.png');
  } else {
    await edit(s03Part.fullName, tagsInput, (await inputValue(s03Part)) + ', quiet-ui');
  }
  await save(s03Part); await closed(s03Part);
  await waitForDisk(() => readPart()?.tags.includes('quiet-ui'), 'S03 only new explicit tag is present');
  assert.deepEqual(readPart().tags, s03AddedTags, 'S03 adding one tag must not split earlier spaces or commas');
  assert.equal(readPart().note, 'note only!');
  await waitFor(`(() => {
    const row = ${card(s03Part.fullName)};
    const visible = [...(row?.querySelectorAll('.wb-part-tag') || [])].map(el => el.textContent);
    return JSON.stringify(visible) === JSON.stringify(${JSON.stringify(s03AddedTags)});
  })()`, 'S03 final catalog displays the identical tag array');
  await capture(s03Part, 's03-literal-tags-saved.png');

  await open(s03EditPart);
  await action(s03EditPart, '编辑标签 client,server');
  await waitFor(`(${card(s03EditPart.fullName)})?.querySelector(${JSON.stringify(tagsInput)})?.value === 'client,server'`,
    'S03 edit shows the exact existing single tag');
  await edit(s03EditPart.fullName, tagsInput, 'client,server v2');
  await waitFor(button(s03EditPart.fullName, '确认修改'), 'S03 confirm the targeted literal tag edit');
  await save(s03EditPart); await closed(s03EditPart);
  assert.deepEqual(readPart(s03EditPart.fullName).tags, ['dark mode', 'client,server v2']);
  await open(s03EditPart); await action(s03EditPart, '移除标签 dark mode');
  await save(s03EditPart); await closed(s03EditPart);
  assert.deepEqual(readPart(s03EditPart.fullName).tags, ['client,server v2']);
  await open(s03EditPart); await action(s03EditPart, '移除标签 client,server v2');
  await save(s03EditPart); await closed(s03EditPart);
  assert.deepEqual(readPart(s03EditPart.fullName).tags, []);
  assert.equal(readPart(s03EditPart.fullName).note, 'only tags should change');
}

const condition = (state, text) => `(() => {
  const pane = document.querySelector('[data-testid="beta-first-sync"]');
  return pane?.dataset.state === ${JSON.stringify(state)} && (!${JSON.stringify(text)} || pane.textContent.includes(${JSON.stringify(text)}));
})()`;
const activate = label => `(() => {
  const item = [...document.querySelectorAll('button,[role="radio"]')]
    .find(el => (el.textContent.trim() === ${JSON.stringify(label)} || el.getAttribute('aria-label') === ${JSON.stringify(label)} || el.querySelector('.wb-kpi-label')?.textContent === ${JSON.stringify(label)}) && !el.disabled && el.getAttribute('aria-disabled') !== 'true' && el.getClientRects().length > 0);
  if (!item) return false;
  item.click();
  return true;
})()`;

export async function runBetaSmoke(mainWindow, dir, runSyntheticAiTask, tickSyntheticPatrol) {
  const { webContents } = mainWindow;
  async function waitFor(script, label) {
    const deadline = Date.now() + 14_000;
    while (Date.now() < deadline) {
      if (webContents.isDestroyed()) break;
      if (!webContents.isLoadingMainFrame() && await webContents.executeJavaScript(script)) return;
      await sleep(100);
    }
    throw new Error(`Beta smoke: ${label} not observed`);
  }

  const memoryDir = join(dir, 'workbench-memory-accounts', '101');
  const policiesFile = join(memoryDir, 'patrol-policies.json');
  const rulesFile = join(memoryDir, 'patrol-rules.json');
  const guardrailsFile = join(memoryDir, 'repo-guardrails.json');
  const jobsFile = join(memoryDir, 'maintenance-jobs.json');
  const partsCatalogFile = join(memoryDir, 'parts-catalog.json');
  const diagnosticsFile = join(dir, 'runtime-diagnostics.json');
  const holdNextIdentity = () => {
    rmSync(identityHeld(dir), { force: true });
    writeFileSync(identityGate(dir), 'hold one normal verification while the desktop changes');
  };
  const releaseIdentity = () => rmSync(identityGate(dir), { force: true });
  const changeSelect = (selector, value) => `(() => {
    const input = (${selector});
    if (!input || input.disabled || !Array.from(input.options).some(option => option.value === ${JSON.stringify(value)})) return false;
    input.value = ${JSON.stringify(value)};
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`;

  const readJsonFile = (file) => JSON.parse(readFileSync(file, 'utf8'));
  async function waitForDisk(check, label) {
    const deadline = Date.now() + 14_000;
    while (Date.now() < deadline) {
      try {
        if (check()) return;
      } catch {
        // File may not exist yet while the IPC write is in flight.
      }
      await sleep(100);
    }
    throw new Error(`Beta smoke: ${label} not observed on disk`);
  }

  await waitFor(condition('unavailable', 'GitHub 数据暂不可用'), 'first-use offline status and actionable message');
  assert.equal(await webContents.executeJavaScript(condition('empty', 'CLI 账号个人名下没有仓库')), false);
  await waitFor(activate('接入'), 'open access while CLI account is still unconfirmed');
  await waitFor(activate('边界与数据'), 'open boundary while CLI account is still unconfirmed');
  await waitFor(`(() => {
    const box = document.querySelector('[data-testid="mcp-local-actions-toggle"]');
    return box?.disabled && document.querySelector('[data-testid="mcp-local-actions-panel"]')?.textContent.includes('正在确认');
  })()`, 'unconfirmed authorization is pending and cannot be toggled');
  await waitFor(activate('仓库'), 'return to offline repositories');
  writeFileSync(stateFile(dir), 'not-logged-in');
  await waitFor(activate('重试同步'), 'retry control');
  await waitFor(condition('unavailable', 'gh auth login --hostname github.com'), 'CLI login command after an explicit unauthenticated response');
  await waitFor(condition('unavailable', '网页登录与 CLI 登录分开'), 'separate website and CLI sessions');
  writeFileSync(stateFile(dir), 'empty');
  await waitFor(activate('重试同步'), 'retry after synthetic CLI login');
  await waitFor(condition('empty', 'CLI 账号个人名下没有仓库'), 'successful empty state after reconnect');
  await waitFor(activate('接入'), 'access center control');
  await waitFor(activate('边界与数据'), 'boundary and data tab');
  await waitFor(`(() => {
    const pane = document.querySelector('.wb-models-pane');
    const panel = document.querySelector('[data-testid="mcp-local-actions-panel"]');
    return Boolean(pane && panel
      && panel.textContent.includes('当前模式：纯只读')
      && pane.textContent.includes('纯只读 · 12 工具'));
  })()`, 'M4 read-only Beta boundary policy');
  const integration = '[data-testid="outbound-mcp-details"]';
  await waitFor(`Boolean(document.querySelector('${integration}:not([open]) summary')?.getClientRects().length)`,
    'optional MCP integration detail starts collapsed with a visible control');
  await webContents.executeJavaScript(`document.querySelector('${integration} summary').click()`);
  await waitFor(`(() => {
    const details = document.querySelector('${integration}[open]');
    const config = details?.querySelector('[data-testid="outbound-mcp-config"]');
    if (!config?.textContent.includes('mcpServers')) return false;
    config.scrollIntoView({ block: 'center' });
    const box = config.getBoundingClientRect();
    return box.width > 0 && box.height > 0 && config.contains(document.elementFromPoint(
      box.left + box.width / 2, Math.max(80, Math.min(innerHeight - 20, box.top + box.height / 2))));
  })()`, 'opening the disclosure exposes the MCP integration configuration on screen');
  await waitFor(`(() => {
    const pane = document.querySelector('.wb-models-pane');
    const config = document.querySelector('[data-testid="outbound-mcp-config"]');
    const tools = [...document.querySelectorAll('.wb-ai-mcp-tool-row code')].map(el => el.textContent.trim());
    return Boolean(pane && config
      && config.textContent.includes('mcpServers')
      && config.textContent.includes('workbench-mcp.mjs')
      && config.textContent.includes('WORKBENCH_USER_DATA')
      && !config.textContent.includes('WORKBENCH_SESSION_TOKEN')
      && tools.length === 12
      && tools.includes('workbench_get_diagnostics')
      && tools.includes('workbench_get_ai_trace_detail')
      && tools.includes('workbench_search_parts')
      && tools.includes('workbench_save_part_catalog_item')
      && tools.includes('workbench_create_work_order')
      && tools.includes('workbench_add_guardrail')
      && pane.textContent.includes('对外诊断与受控本地协作 MCP')
      && pane.textContent.includes('纯只读 · 12 工具'));
  })()`, 'outbound MCP config with 12 tools');
  assert.equal(await webContents.executeJavaScript(`(() => {
    const config = document.querySelector('[data-testid="outbound-mcp-config"]');
    return Boolean(config && (config.textContent.includes('WORKBENCH_SESSION_TOKEN') || /ghp_|github_pat_|Bearer[ ]/.test(config.textContent)));
  })()`), false, 'outbound MCP config must not contain bridge tokens or credentials');
  await waitFor(`(() => {
    const toggle = document.querySelector('[data-testid="mcp-local-actions-toggle"]');
    const panel = document.querySelector('[data-testid="mcp-local-actions-panel"]');
    return Boolean(toggle && !toggle.checked && !toggle.disabled && panel
      && panel.textContent.includes('当前模式：纯只读'));
  })()`, 'outbound MCP local actions toggle defaults off in read-only mode');
  await waitFor(activate('自检 MCP（12 工具）'), 'outbound MCP self-check button');
  await waitFor(`(() => {
    const result = document.querySelector('[data-testid="outbound-mcp-probe-result"]');
    return Boolean(result && result.textContent.includes('自检通过')
      && result.textContent.includes('工具 12 个')
      && result.textContent.includes('诊断快照正常')
      && result.textContent.includes('workbench_get_diagnostics')
      && result.textContent.includes('workbench_list_ai_traces')
      && result.textContent.includes('workbench_search_parts')
      && result.textContent.includes('workbench_save_part_catalog_item')
      && result.textContent.includes('workbench_create_work_order')
      && result.textContent.includes('workbench_add_guardrail'));
  })()`, 'outbound MCP self-check passes with 12 tools and diagnostics');
  await waitForDisk(() => {
    const diagnostics = readJsonFile(diagnosticsFile);
    return diagnostics.version === 1
      && diagnostics.appVersion === expectedVersion
      && diagnostics.appRunning === true
      && diagnostics.policy?.readOnly === true
      && diagnostics.policy?.allowOutboundReadOnlyMcp === true
      && diagnostics.policy?.allowMcp === false
      && diagnostics.policy?.allowGitHubWrites === false
      && diagnostics.mcpLocalActionsEnabled === false
      && diagnostics.account?.stopped === false;
  }, 'M4 runtime diagnostics snapshot');
  const diagnosticsRaw = readFileSync(diagnosticsFile, 'utf8');
  assert.equal(diagnosticsRaw.includes('apiKeyEncrypted'), false, 'diagnostics must not contain encrypted key material');
  assert.equal(diagnosticsRaw.includes('WORKBENCH_SESSION_TOKEN'), false, 'diagnostics must not contain session token names');
  assert.equal(existsSync(join(dir, '.bridge-session-token')), false, 'outbound MCP must never write a bridge session token file');
  await waitFor(`(() => {
    const toggle = document.querySelector('[data-testid="mcp-local-actions-toggle"]');
    if (!toggle || toggle.disabled || toggle.checked) return false;
    toggle.click();
    return true;
  })()`, 'enable MCP local actions toggle');
  await waitForDisk(() => readJsonFile(diagnosticsFile).mcpLocalActionsEnabled === true, 'mcpLocalActionsEnabled true on disk');
  await waitFor(`(() => {
    const toggle = document.querySelector('[data-testid="mcp-local-actions-toggle"]');
    const pane = document.querySelector('.wb-models-pane');
    return Boolean(toggle?.checked && pane
      && pane.textContent.includes('本地动作已授权 · 12 工具')
      && pane.textContent.includes('当前模式：已授权受控本地动作（可一键撤销）')
      && pane.textContent.includes('本地动作授权已开启'));
  })()`, 'MCP local actions enabled UI');
  await waitFor(`(() => {
    const toggle = document.querySelector('[data-testid="mcp-local-actions-toggle"]');
    if (!toggle || toggle.disabled || !toggle.checked) return false;
    toggle.click();
    return true;
  })()`, 'disable MCP local actions toggle');
  await waitForDisk(() => readJsonFile(diagnosticsFile).mcpLocalActionsEnabled === false, 'mcpLocalActionsEnabled false on disk');
  await waitFor(`(() => {
    const pane = document.querySelector('.wb-models-pane');
    return Boolean(pane && pane.textContent.includes('纯只读 · 12 工具')
      && pane.textContent.includes('当前模式：纯只读')
      && !pane.textContent.includes('本地动作授权已开启'));
  })()`, 'MCP local actions disabled UI restored');
  await waitFor(`(() => {
    const pane = document.querySelector('.wb-models-pane');
    return Boolean(pane && pane.textContent.includes('ai-models.json.bak'));
  })()`, 'damaged model settings recovery notice');
  assert.equal(await webContents.executeJavaScript(`document.body.textContent.includes(${JSON.stringify(damagedModelMarker)})`), false, 'synthetic file content must not reach the screen');
  assert.equal(readFileSync(damagedModelFile(dir), 'utf8'), damagedModelContents);
  await waitFor(activate('仓库'), 'repository view');
  const noCreate = `!Array.from(document.querySelectorAll('a,button')).some(el => el.textContent.includes('新建仓库') || el.textContent.includes('新建 GitHub 仓库') || (el.getAttribute('aria-label') || '').includes('新建仓库'))`;
  assert.equal(await webContents.executeJavaScript(noCreate), true, 'split has no repository creation action');
  await waitFor(activate('概览'), 'overview control');
  await waitFor(`document.querySelector('[data-testid="beta-first-sync"]')?.closest('.wb-overview') != null`, 'overview layout');
  assert.equal(await webContents.executeJavaScript(noCreate), true, 'overview has no repository creation action');
  writeFileSync(stateFile(dir), 'star-only');
  await waitFor(activate('星标'), 'stars filter');
  await waitFor(activate('同步 GitHub 数据'), 'sync only usable stars source');
  const metaStatus = (phase, controlsDisabled) => `(() => {
    const heading = document.querySelector('[data-testid="beta-repo-meta"]');
    const card = [...document.querySelectorAll('.wb-repo-card-inner')].find(el => el.textContent.includes(${JSON.stringify(starOnlyRepo)}));
    const controls = card && [...card.querySelectorAll('button')].filter(el => ['备注与目录','置顶仓库','取消置顶'].includes(el.getAttribute('aria-label')));
    return Boolean(heading?.dataset.metaState === ${JSON.stringify(phase)} && controls?.length === 2 &&
      controls.every(el => (el.disabled || el.getAttribute('aria-disabled') === 'true') === ${JSON.stringify(controlsDisabled)}));
  })()`;
  await waitFor(metaStatus('loading', true), 'star card visible, metadata pending, edit and pin disabled');
  await waitFor(metaStatus('failed', true), 'star card still visible, failed metadata keeps edit and pin disabled');
  assert.equal(readFileSync(scopedMetaFile(dir), 'utf8'), damagedScopedMeta);
  writeFileSync(scopedMetaFile(dir), JSON.stringify({ [smokeMetaKey]: scopedMetaRow }));
  await waitFor(activate('重试加载仓库备注'), 'retry scoped metadata without requiring repository source');
  await waitFor(metaStatus('ready', false), 'successful metadata recovery enables actions');
  await waitForDisk(() => {
    const diagnostics = readJsonFile(diagnosticsFile);
    return diagnostics.account?.bound === true
      && diagnostics.account?.accountId === '101'
      && diagnostics.account?.stopped === false;
  }, 'M4 runtime diagnostics bound account after account-scoped read');
  await waitFor(activate('置顶仓库'), 'pin through UI');
  await waitFor(`document.querySelector('button[aria-label="取消置顶"]') != null`, 'pin result returned');
  assert.deepEqual(JSON.parse(readFileSync(scopedMetaFile(dir), 'utf8'))[smokeMetaKey], { ...scopedMetaRow, pinned: true });

  writeFileSync(scopedMetaFile(dir), damagedScopedMeta);
  await waitFor(activate('取消置顶'), 'unpin triggers save during simulated mid-session config corruption');
  await waitFor(metaStatus('failed', true), 'save config read failure switches metadata UI to failed and disables controls');
  assert.equal(readFileSync(scopedMetaFile(dir), 'utf8'), damagedScopedMeta);
  writeFileSync(scopedMetaFile(dir), JSON.stringify({ [smokeMetaKey]: { ...scopedMetaRow, pinned: true } }));
  await waitFor(activate('重试加载仓库备注'), 'retry metadata after mid-session read failure');
  await waitFor(metaStatus('ready', false), 'mid-session retry returns metadata UI to ready');
  assert.equal(JSON.parse(readFileSync(scopedMetaFile(dir), 'utf8'))[smokeMetaKey].pinned, true);

  writeFileSync(stateFile(dir), 'empty');
  await waitFor(activate('全部'), 'owned repositories filter');
  await waitFor(activate('同步 GitHub 数据'), 'establish a verified empty snapshot before testing delayed refresh');
  await waitFor(condition('empty', 'CLI 账号个人名下没有仓库'), 'verified empty baseline in the existing workflow');
  writeFileSync(stateFile(dir), 'lagging-repositories');
  await waitFor(activate('同步 GitHub 数据'), 'begin a delayed reload of the verified-empty repository list');
  await waitFor(condition('loading', '上次快照没有可显示结果，本次数量尚未确认'), 'pending empty repository data is not new');
  assert.equal(await webContents.executeJavaScript(condition('empty', 'CLI 账号个人名下没有仓库')), false);
  await waitFor(`(() => {
    const pane = document.querySelector('[data-testid="beta-first-sync"]');
    return Boolean(pane && ['stale', 'unavailable'].includes(pane.dataset.state) &&
      !pane.textContent.includes('本次已成功读取') && !pane.textContent.includes('CLI 账号个人名下没有仓库'));
  })()`, 'failed delayed reload also does not state that the account has no repositories');
  writeFileSync(stateFile(dir), 'populated');
  await waitFor(activate('同步 GitHub 数据'), 'retry from the failure to verify live data');
  await waitFor(condition('ready', alphaRepo), 'fresh recovery confirms the actual nonempty repository list');
  assert.equal(await webContents.executeJavaScript(`document.body.textContent.includes(${JSON.stringify(legacyNoteMarker)})`), false);
  // Exercise the same renderer, preload, main and bridge as the desktop UI.
  const inboxSnapshot = (badge, titles, text) => `(() => {
    const nav = [...document.querySelectorAll('[data-badge]')].find(el => el.textContent.trim() === '审片');
    const rows = [...document.querySelectorAll('.wb-inbox-title-btn')].map(el => el.textContent.trim()).sort();
    return nav?.dataset.badge === ${JSON.stringify(badge)} &&
      JSON.stringify(rows) === JSON.stringify(${JSON.stringify(titles)}) &&
      document.body.textContent.includes(${JSON.stringify(text)});
  })()`;
  const firstRow = ['synthetic queue item 21'];
  const nextRows = ['synthetic queue item 31', 'synthetic queue item 32'];
  writeFileSync(stateFile(dir), 'queue-one');
  await waitFor(activate('同步 GitHub 数据'), 'synchronize one inbox item from the desktop bar');
  await waitFor(activate('审片'), 'inspect one-row inbox from the authoritative batch');
  await waitFor(inboxSnapshot('1', firstRow, '全部 (1)'), 'badge, list and count agree after global sync');
  await waitFor(activate('synthetic queue item 21'), 'read the first synthetic inbox detail');
  await waitFor(`document.querySelector('.wb-review-card')?.textContent.includes('提交 1234abc') === true`, 'details correspond to the first list row');
  writeFileSync(stateFile(dir), 'queue-one-updated');
  await waitFor(activate('synthetic queue item 21'), 'open the old row after the remote PR version has changed');
  await waitFor(`document.querySelector('.wb-review-card')?.textContent.includes('请刷新审片队列后重试') === true`, 'newer detail never decorates the old list row');
  assert.equal(await webContents.executeJavaScript(`document.querySelector('.wb-review-card')?.textContent.includes('提交 987abcd') === true`), false);
  await waitFor(activate('刷新审片队列'), 'load the updated PR list row');
  await waitFor(inboxSnapshot('1', ['synthetic queue item 21 updated'], '全部 (1)'), 'updated version appears after list refresh');
  await waitFor(activate('synthetic queue item 21 updated'), 'open the matched updated row');
  await waitFor(`document.querySelector('.wb-review-card')?.textContent.includes('提交 987abcd') === true`, 'matching new revision loads successfully');
  writeFileSync(stateFile(dir), 'queue-two');
  await waitFor(activate('刷新审片队列'), 'refresh from the inbox itself');
  await waitFor(inboxSnapshot('2', nextRows, '全部 (2)'), 'refresh updates global badge with both new rows');
  assert.equal(await webContents.executeJavaScript(`document.querySelector('.wb-review-card')?.textContent.includes('提交 1234abc') === true`), false);
  const captureDir = process.env.WORKBENCH_BETA_SMOKE_CAPTURE_DIR;
  if (captureDir) {
    await waitFor(activate('概览'), 'overview mode for the sync screenshot');
    await waitFor(`document.querySelector('.wb-overview-shell') != null`, 'overview renderer for the sync screenshot');
    writeFileSync(join(captureDir, 'pr03-overview.png'), (await webContents.capturePage()).toPNG());
  }
  writeFileSync(stateFile(dir), 'inbox-offline');
  await waitFor(activate('刷新审片队列'), 'retry during isolated inbox source outage');
  await waitFor(inboxSnapshot('!', nextRows, '展示为历史缓存'), 'stale inbox rows cannot appear as current queue count');
  writeFileSync(stateFile(dir), 'populated');
  await waitFor(activate('刷新审片队列'), 'confirm recovery to truly empty inbox');
  await waitFor(`document.body.textContent.includes('当前没有待审 PR 或 Issue')`, 'fresh empty state after recovery');
  console.log('BETA_SYNC_SNAPSHOT_PASSED');
  await waitFor(activate('巡检'), 'M2 patrol view');
  await waitFor(`(() => {
    const bar = document.querySelector('[data-testid="ai-engine-bar"]');
    const log = document.querySelector('[data-testid="ai-process-log-button"]');
    const banner = document.querySelector('[data-testid="patrol-no-managed-banner"]');
    return Boolean(bar
      && (bar.querySelector('[data-testid="ai-engine-select"][aria-label="当前 AI 引擎"]') || bar.textContent.includes('尚未接入 AI 引擎'))
      && log && log.textContent.includes('过程记录')
      && banner
      && banner.textContent.includes('尚未开启托管')
      && banner.textContent.includes('规则发现仍可查看')
      && banner.textContent.includes('AI 工单只针对已托管、未归档的仓库')
      && banner.textContent.includes('前往开启托管契约'));
  })()`, 'M4 patrol AiEngineBar and zero-managed-repo guidance');
  await waitFor(`(() => {
    const text = document.body.textContent;
    const labels = [...document.querySelectorAll('.wb-pane-head button')].map(button => button.textContent.trim());
    return text.includes('维护工单') && text.includes('托管契约') && text.includes('红线与降噪')
      && labels.includes('立即扫描（规则）') && labels.includes('配置 AI') && !labels.includes('AI 生成维护单') && text.includes('新增变化')
      && !text.includes('本次巡检失败') && !text.includes('本地维护记忆读取失败')
      && (text.includes('上次扫描：') || text.includes('缓存时间'));
  })()`, 'M2 patrol workspace loaded without errors');
  const oldPatrolTime = await webContents.executeJavaScript(`document.querySelector('[data-testid="patrol-snapshot-time"]')?.dataset.checkedAt`);
  assert.ok(oldPatrolTime, 'there is a prior patrol snapshot before the failed action');
  writeFileSync(stateFile(dir), 'offline');
  await waitFor(activate('立即扫描（规则）'), 'attempt rule scan with the CLI source offline');
  await waitFor(`document.querySelector('[data-testid="patrol-operation-error"]')?.textContent.includes('手动规则扫描未完成') === true`, 'explicit failed scan is attributable to the rejected action');
  writeFileSync(stateFile(dir), 'populated');
  await waitFor(activate('同步 GitHub 数据'), 'recover from the top bar without leaving patrol');
  await waitFor(`(() => {
    const time = document.querySelector('[data-testid="patrol-snapshot-time"]')?.dataset.checkedAt;
    return Boolean(time && time !== ${JSON.stringify(oldPatrolTime)} &&
      document.body.textContent.includes('上次扫描：') &&
      !document.querySelector('[data-testid="patrol-operation-error"]') &&
      ![...document.querySelectorAll('.wb-pane [role="alert"]')].some(x => x.textContent.includes('本次巡检失败')));
  })()`, 'new successful sync does not inherit the rejected patrol action');
  console.log('BETA_SYNC_REVIEW_REGRESSIONS_PASSED');


  // The drawer check must run in the default split layout, not the overview layout
  // used above for repository metadata assertions.
  await waitFor(activate('分屏'), 'M4 split-mode control before trace drawer check');
  await waitFor(`(() => {
    const body = document.querySelector('.wb-body');
    const splitter = document.querySelector('.wb-splitter');
    return Boolean(body && splitter && !splitter.classList.contains('is-hidden')
      && body.getBoundingClientRect().width < window.innerWidth * 0.6);
  })()`, 'M4 split layout active before trace drawer check');
  if (captureDir) {
    writeFileSync(join(captureDir, 'pr03-split.png'), (await webContents.capturePage()).toPNG());
  }

  // Blocker 1 regression: in default split mode the native githubView covers the right
  // side of the window, so the trace drawer must stay inside the left .wb-pane.
  await waitFor(`(() => {
    const btn = document.querySelector('[data-testid="ai-process-log-button"]');
    if (!btn || btn.getClientRects().length === 0) return false;
    btn.click();
    return true;
  })()`, 'M4 split-mode process log button');
  await waitFor(`(() => {
    const drawer = document.querySelector('[data-testid="ai-trace-drawer"]');
    const overlay = drawer?.closest('.wb-ai-trace-overlay');
    const body = document.querySelector('.wb-body');
    const pane = drawer?.closest('.wb-pane');
    if (!drawer || !overlay || !body || !pane) return false;
    const d = drawer.getBoundingClientRect();
    const b = body.getBoundingClientRect();
    const p = pane.getBoundingClientRect();
    const style = getComputedStyle(overlay);
    return style.position === 'absolute'
      && d.width > 0 && d.height > 0
      && d.left >= b.left - 1 && d.right <= b.right + 1
      && d.top >= b.top - 1 && d.bottom <= b.bottom + 1
      && d.left >= p.left - 1 && d.right <= p.right + 1
      && d.top >= p.top - 1 && d.bottom <= p.bottom + 1;
  })()`, 'M4 split-mode trace drawer stays inside visible .wb-body');
  await waitFor(`(() => {
    const drawer = document.querySelector('[data-testid="ai-trace-drawer"]');
    const btn = drawer && [...drawer.querySelectorAll('button')].find(el => el.textContent.trim() === '关闭');
    if (!btn) return false;
    btn.click();
    return true;
  })()`, 'M4 split-mode trace drawer close clicked');
  await waitFor(`(() => !document.querySelector('[data-testid="ai-trace-drawer"]'))()`, 'M4 split-mode trace drawer closes');

  // Major 5 regression: live AI activity is owned by App and must survive the tab
  // unmounting its pane. Events use the same workbench:ai-activity channel as main.
  const activityStartedAt = new Date().toISOString();
  webContents.send('workbench:ai-activity', {
    activeRun: {
      id: 'smoke-cli-run',
      taskType: 'patrol_summary',
      taskLabel: 'AI 巡检总结',
      stepLabel: '步骤 1/2：整理巡检重点',
      providerId: 'smoke-cli',
      providerName: 'Codex CLI',
      providerKind: 'cli',
      accountId: '101',
      repoKey: null,
      repoName: '',
      startedAt: activityStartedAt,
    },
    latestTrace: null,
  });
  await waitFor(`(() => {
    const banner = document.querySelector('[data-testid="ai-activity-banner"]');
    return Boolean(banner
      && banner.textContent.includes('AI 执行中：Codex CLI（本机 CLI）')
      && banner.textContent.includes('步骤 1/2：整理巡检重点')
      && banner.textContent.includes('已耗时'));
  })()`, 'M4 split-mode CLI live activity banner');
  await waitFor(activate('仓库'), 'M4 leave patrol tab while CLI AI run is active');
  await waitFor(`!document.querySelector('[data-testid="ai-activity-banner"]')`, 'M4 patrol live banner unmounts with tab');
  await waitFor(activate('巡检'), 'M4 return to patrol tab while CLI AI run is active');
  await waitFor(`(() => {
    const banner = document.querySelector('[data-testid="ai-activity-banner"]');
    return Boolean(banner
      && banner.textContent.includes('AI 执行中：Codex CLI（本机 CLI）')
      && banner.textContent.includes('步骤 1/2：整理巡检重点'));
  })()`, 'M4 CLI live activity survives patrol tab unmount');

  webContents.send('workbench:ai-activity', {
    activeRun: {
      id: 'smoke-api-run',
      taskType: 'inbox_review',
      taskLabel: 'AI 审片复核',
      stepLabel: '步骤 2/2：生成复核结论',
      providerId: 'smoke-api',
      providerName: '云端模型',
      providerKind: 'api',
      accountId: '101',
      repoKey: null,
      repoName: '',
      startedAt: new Date().toISOString(),
    },
    latestTrace: null,
  });
  await waitFor(`(() => {
    const banner = document.querySelector('[data-testid="ai-activity-banner"]');
    return Boolean(banner
      && banner.textContent.includes('AI 执行中：云端模型（云端 API）')
      && banner.textContent.includes('步骤 2/2：生成复核结论'));
  })()`, 'M4 split-mode cloud live activity banner');

  const activityFinishedAt = new Date().toISOString();
  webContents.send('workbench:ai-activity', {
    activeRun: null,
    latestTrace: {
      id: 'tr_smoke_cli_latest',
      taskType: 'patrol_summary',
      taskLabel: 'AI 巡检总结',
      accountId: '101',
      repoKey: null,
      repoName: '',
      providerId: 'smoke-cli',
      providerName: 'Codex CLI',
      providerKind: 'cli',
      providerTarget: 'codex exec',
      status: 'ok',
      startedAt: activityStartedAt,
      finishedAt: activityFinishedAt,
      durationMs: 1234,
      parsedSummary: 'synthetic live board trace',
      error: null,
    },
  });
  await waitFor(`(() => {
    const latest = document.querySelector('.wb-ai-latest-trace');
    return Boolean(latest
      && latest.textContent.includes('成功 · AI 巡检总结')
      && (latest.getAttribute('aria-label') || '').includes('最近一次调用：成功 · AI 巡检总结')
      && !document.querySelector('[data-testid="ai-activity-banner"]'));
  })()`, 'M4 latest CLI trace summary after run finishes');

  await waitFor(`(() => {
    const findings = document.querySelector('[data-testid="patrol-findings"]');
    const visible = [...(findings?.querySelectorAll('[data-testid="patrol-raw-finding"]') || [])];
    return document.querySelector('[data-testid="patrol-no-managed-banner"]') &&
      document.querySelector('[data-testid="ai-engine-empty"]') &&
      visible.some(el => el.textContent.includes(${JSON.stringify(alphaRepo)})) &&
      visible.some(el => el.textContent.includes(${JSON.stringify(secondaryRepo)}));
  })()`, 'PR04 rule findings are visible before any contract or model is enabled');

  // Run deferred synthetic work through the actual main-process task controller.
  // No provider process is started and nothing is sent to an external service.
  const syntheticTask = (name, kind) => {
    let active;
    const begin = new Promise(resolve => { active = resolve; });
    const done = runSyntheticAiTask({ id: name, name, kind }, ({ run, signal, updateStep, record }) =>
      new Promise((resolve, reject) => {
        const finished = () => {
          signal.removeEventListener('abort', stopped);
          // Only material from the synthetic task reaches this temporary account profile.
          record({ parsedSummary: '合成任务完成，未调用模型' }).then(() => resolve({}), reject);
        };
        const stopped = () => { signal.removeEventListener('abort', stopped); reject(new Error('synthetic cancellation')); };
        active({ id: run.id, signal, finished, updateStep });
        if (signal.aborted) stopped();
        else signal.addEventListener('abort', stopped, { once: true });
      })).then(() => ({ ok: true }), error => ({ ok: false, code: error.code }));
    return { begin, done };
  };
  const firstNative = syntheticTask('合成任务甲', 'cli');
  const secondNative = syntheticTask('合成任务乙', 'api');
  const [nativeA, nativeB] = await Promise.all([firstNative.begin, secondNative.begin]);
  const taskBanners = (ids) => `(() => JSON.stringify([...document.querySelectorAll('[data-testid="ai-activity-banner"]')].map(el => el.dataset.runId)) === JSON.stringify(${JSON.stringify(ids)}))()`;
  await waitFor(taskBanners([nativeA.id, nativeB.id]), 'PR04 two native registry runs are shown');
  await waitFor(activate('配件'), 'PR04 switch tabs while both runs are live');
  await waitFor(taskBanners([nativeA.id, nativeB.id]), 'PR04 both native runs survive switching panes');
  await waitFor(`(() => {
    const run = [...document.querySelectorAll('[data-run-id]')].find(el => el.dataset.runId === ${JSON.stringify(nativeA.id)});
    const button = run?.querySelector('[data-testid="ai-cancel-run-btn"]');
    if (!button || button.disabled) return false;
    button.click();
    return true;
  })()`, 'PR04 cancel only the first task through the real trusted IPC button');
  assert.deepEqual(await firstNative.done, { ok: false, code: 'AI_RUN_CANCELLED' });
  assert.equal(nativeB.signal.aborted, false);
  nativeB.updateStep('乙仍在执行');
  await waitFor(taskBanners([nativeB.id]), 'PR04 second native task survives the first task finishing');
  await waitFor(`document.querySelector('[data-testid="ai-activity-banner"]')?.textContent.includes('乙仍在执行') === true`, 'PR04 the remaining task still receives its own progress');
  nativeB.finished();
  assert.deepEqual(await secondNative.done, { ok: true });
  await waitFor(taskBanners([]), 'PR04 both independent native lifecycles settled');
  await waitFor(activate('巡检'), 'PR04 return to the original raw findings pane');
  await waitFor(activate('过程记录'), 'PR04 open the real trace list');
  await waitFor(`(() => {
    const drawer = document.querySelector('[data-testid="ai-trace-drawer"]');
    const item = drawer?.querySelector('[data-testid="ai-trace-item"]');
    const close = [...(drawer?.querySelectorAll('button') || [])].find(el => el.textContent.trim() === '关闭');
    if (!item || !close) return false;
    item.click();
    close.click();
    return true;
  })()`, 'PR04 close the real drawer while a detail request is pending');
  await waitFor(activate('过程记录'), 'PR04 reopen the drawer without resuming the closed detail');
  await waitFor(`(() => {
    const drawer = document.querySelector('[data-testid="ai-trace-drawer"]');
    return Boolean(drawer?.querySelector('[data-testid="ai-trace-list"] [data-testid="ai-trace-item"]') &&
      !drawer.textContent.includes('正在读取调用详情'));
  })()`, 'PR04 native drawer reopens to a usable list');
  await waitFor(activate('关闭'), 'PR04 leave the trace drawer before work-order checks');

  // Tick the REAL scheduler with a synthetic source change. No model or contract has been configured.
  await webContents.executeJavaScript('window.workbenchAPI.updateAgentSettings({ autoPatrolHours: 24 })');
  const usageFile = join(dir, 'agent-usage.json');
  const priorUsage = existsSync(usageFile) ? readJsonFile(usageFile) : {};
  writeFileSync(usageFile, JSON.stringify({ ...priorUsage, date: new Date().toISOString().slice(0, 10),
    calls: priorUsage.calls || 0, lastPatrolAt: '2000-01-01T00:00:00Z' }));
  writeFileSync(stateFile(dir), 'queue-two');
  await tickSyntheticPatrol();
  assert.notEqual(readJsonFile(usageFile).lastPatrolAt, '2000-01-01T00:00:00Z', 'the configured scheduler advanced only after a successful rule scan');
  await waitFor(`(() => {
    const titles = [...document.querySelectorAll('[data-testid="patrol-raw-finding"]')].map(el => el.textContent);
    const nav = [...document.querySelectorAll('[data-badge]')].find(el => el.textContent.trim() === '审片');
    return titles.some(title => title.includes('#31')) && titles.some(title => title.includes('#32')) &&
      document.querySelector('[data-testid="patrol-no-managed-banner"]') &&
      document.querySelector('[data-testid="ai-engine-empty"]') && nav?.dataset.badge === '2';
  })()`, 'PR04 scheduled rule findings and inbox badge arrive from the same batch');
  assert.equal(existsSync(jobsFile) ? (readJsonFile(jobsFile).jobs || []).length : 0, 0, 'scheduled scan never creates work orders without contracts');
  writeFileSync(stateFile(dir), 'populated');
  await webContents.executeJavaScript('window.workbenchAPI.updateAgentSettings({ autoPatrolHours: 0 })');

  console.log('BETA_PR04_NATIVE_TASKS_AND_FINDINGS_PASSED');

  await waitFor(activate('概览'), 'M4 overview control after split trace and live board checks');
  await waitFor(`document.querySelector('.wb-overview-shell') != null`, 'M4 overview layout restored');

  // M2 real interaction chain: enable contracts -> generate rule jobs -> verify disk -> reject/snooze -> rescan without resurrection.
  await waitFor(activate('前往开启托管契约'), 'M4 zero-managed banner opens contracts tab');
  const enableContract = name => `(() => {
    const card = [...document.querySelectorAll('.wb-repo-card-inner')].find(el => el.querySelector('.wb-repo-title')?.textContent.trim() === ${JSON.stringify(name)});
    const btn = card && [...card.querySelectorAll('button')].find(el => el.textContent.trim() === '开启维护');
    if (!btn || btn.disabled) return false;
    btn.click();
    return true;
  })()`;
  await waitFor(enableContract(alphaRepo), 'enable alpha contract');
  await waitForDisk(() => readJsonFile(policiesFile).byRepo?.['repo:1010']?.enabled === true, 'alpha contract');
  await waitFor(enableContract(secondaryRepo), 'enable secondary contract');
  await waitForDisk(() => readJsonFile(policiesFile).byRepo?.['repo:1011']?.enabled === true, 'secondary contract');
  await waitFor(`(() => {
    const card = [...document.querySelectorAll('.wb-repo-card-inner')].find(el => el.querySelector('.wb-repo-title')?.textContent.trim() === ${JSON.stringify(alphaRepo)});
    const b = [...(card?.querySelectorAll('button') || [])];
    const a = b.find(el => el.textContent.trim() === '修Bug');
    const c = b.find(el => el.textContent.trim() === '功能');
    if (!a || !c) return false;
    a.click();
    c.click();
    return true;
  })()`, 'PR04 enqueue two scope changes from the same live render');
  await waitForDisk(() => {
    const scopes = readJsonFile(policiesFile).byRepo?.['repo:1010']?.scopes || [];
    return scopes.includes('bugfix') && scopes.includes('feature');
  }, 'PR04 both rapid edits survived on disk');

  const cadenceSelect = `(() => {
    const card = [...document.querySelectorAll('.wb-repo-card-inner')].find(el => el.querySelector('.wb-repo-title')?.textContent.trim() === ${JSON.stringify(alphaRepo)});
    return [...(card?.querySelectorAll('select') || [])].find(el => [...el.options].some(option => option.textContent === '每 30 天'));
  })()`;
  holdNextIdentity();
  try {
    await waitFor(changeSelect(cadenceSelect, '14'), 'edit the first cadence before the deferred check');
    await waitForDisk(() => existsSync(identityHeld(dir)), 'first edit is awaiting its ordinary account check');
    await waitFor(changeSelect(cadenceSelect, '30'), 'queue a newer edit before leaving the pane');
    await waitFor(activate('仓库'), 'leave patrol while the first two edits are pending');
    await waitFor(activate('巡检'), 'return to patrol with the same account queue');
    await waitFor(activate('托管契约'), 'reopen the contract list');
    await waitFor(`(${cadenceSelect})?.value === '30'`, 'reopened pane shows the still-pending most recent cadence');
    await waitFor(changeSelect(cadenceSelect, '0'), 'latest cadence set after remount');
  } finally { releaseIdentity(); }
  await waitForDisk(() => readJsonFile(policiesFile).byRepo?.['repo:1010']?.cadenceDays === 0, 'queue commits latest cadence even across mounts');
  await waitFor(`(${cadenceSelect})?.value === '0'`, 'latest authoritative cadence remains on screen');

  // Save through the actual contract fields and IPC; the commands here are
  // ordinary profile text. The verification fixture never executes them.
  const contractCard = `[...document.querySelectorAll('.wb-repo-card-inner')].find(row => row.querySelector('.wb-repo-title')?.textContent.trim() === ${JSON.stringify(alphaRepo)})`;
  const commandInput = `(${contractCard})?.querySelector('input[placeholder="npm test"]')`;
  const changeCommand = value => `(() => {
    const input = ${commandInput};
    if (!input) return false;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(value)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`;
  const contractState = (field, state) => `(${contractCard})?.querySelector('[data-contract-field="${field}"]')?.dataset.contractState === '${state}'`;
  const clickRetry = field => `(() => {
    const button = (${contractCard})?.querySelector('[data-contract-field="${field}"] button');
    if (!button || button.disabled) return false;
    button.click();
    return true;
  })()`;
  const policyOnDisk = () => readJsonFile(policiesFile).byRepo['repo:1010'];

  await waitFor(changeCommand('x'.repeat(161)), 'R05 enter a legitimately overlong verification text');
  await waitFor(activate('保存验收命令'), 'R05 send invalid text via save form');
  await waitFor(changeSelect(cadenceSelect, '14'), 'R05 commit a different valid field');
  await waitForDisk(() => policyOnDisk()?.cadenceDays === 14, 'R05 cadence committed');
  await waitFor(`${contractState('verifyCommands', 'failed')} && ${contractState('cadenceDays', 'saved')}`, 'R05 separate failure and success are both visible');
  assert.deepEqual(policyOnDisk().verifyCommands, []);
  await waitFor(activate('仓库'), 'R05 leave the contract screen');
  await waitFor(activate('巡检'), 'R05 return to the original patrol screen');
  await waitFor(activate('托管契约'), 'R05 reopen contracts');
  await waitFor(`${contractState('verifyCommands', 'failed')} && ${contractState('cadenceDays', 'saved')}`, 'R05 keep both field results on remount');
  await waitFor(clickRetry('verifyCommands'), 'R05 retry just the failed verify field');
  await waitFor(contractState('verifyCommands', 'failed'), 'R05 an unchanged invalid value fails honestly even on retry');
  assert.equal(policyOnDisk().cadenceDays, 14);

  await waitFor(changeCommand('npm test'), 'R06 type the first verification text');
  holdNextIdentity();
  try {
    await waitFor(activate('保存验收命令'), 'R06 submit the first version through the real form');
    await waitForDisk(() => existsSync(identityHeld(dir)), 'R06 backend identity fixture holds the submitted write');
    await waitFor(changeCommand('npm run lint'), 'R06 type a later draft while the first save is pending');
  } finally { releaseIdentity(); }
  await waitForDisk(() => policyOnDisk().verifyCommands[0] === 'npm test', 'R06 only the submitted text was committed');
  await waitFor(`(${commandInput})?.value === 'npm run lint' && ${contractState('verifyCommands', 'saved')}`, 'R06 the late first result cannot discard the new unsaved draft');
  await waitFor(activate('保存验收命令'), 'R06 save the retained version separately');
  await waitForDisk(() => policyOnDisk().verifyCommands[0] === 'npm run lint', 'R06 later draft can be saved normally');
  await waitFor(`(${commandInput})?.value === 'npm run lint' && ${contractState('verifyCommands', 'saved')} &&
      !(${contractCard})?.textContent.includes('未提交草稿')`, 'R06 normal successful save acknowledges only its own submitted draft');
  await waitFor(changeCommand(''), 'restore the pre-test empty verification array');
  await waitFor(activate('保存验收命令'), 'save the empty verification array');
  await waitForDisk(() => policyOnDisk().verifyCommands.length === 0, 'verification text restored');
  await waitFor(changeSelect(cadenceSelect, '0'), 'restore the pre-test policy cadence');
  await waitForDisk(() => policyOnDisk().cadenceDays === 0, 'policy cadence restored');
  console.log('BETA_FOLLOWUP_C_CONTRACT_RECEIPTS_AND_DRAFTS_PASSED');

  await waitFor(activate('维护工单'), 'patrol jobs tab');
  await waitFor(activate('立即扫描（规则）'), 'rule scan button');
  const alphaTitle = `${alphaRepo} 缺少中文简介`;
  const secondaryTitle = `${secondaryRepo} 缺少中文简介`;
  await waitFor(`(() => {
    const card = [...document.querySelectorAll('.wb-patrol-card')].find(el => el.textContent.includes(${JSON.stringify(alphaTitle)}));
    return Boolean(card && card.textContent.includes('规则生成')
      && [...card.querySelectorAll('button')].some(el => el.textContent.trim() === '展开详情 / 预览交接单'));
  })()`, 'rule job shown in UI with generatedBy badge and expand control');
  await waitForDisk(() => {
    const jobs = readJsonFile(jobsFile).jobs || [];
    return jobs.some(job => job.title === alphaTitle && job.status === 'ready') &&
      jobs.some(job => job.title === secondaryTitle && job.status === 'ready');
  }, 'rule jobs');
  await waitFor(`(() => {
    const strip = document.querySelector('[data-testid="patrol-summary-strip"]');
    return strip?.textContent.includes('待派发 2') && strip.textContent.includes('已派发 0') && strip.textContent.includes('已完成 0');
  })()`, 'PR04 native stage counts distinguish ready, dispatched and completed');
  const initialJobs = readJsonFile(jobsFile).jobs;
  const alphaFingerprint = initialJobs.find(job => job.title === alphaTitle).fingerprint;
  const secondaryFingerprint = initialJobs.find(job => job.title === secondaryTitle).fingerprint;
  const alphaJob = initialJobs.find(job => job.title === alphaTitle);
  assert.ok(alphaJob?.brief, 'generated rule job must include a brief');
  assert.ok(alphaJob.brief.contextSummary, 'generated brief must include contextSummary');
  assert.ok(alphaJob.brief.proposedSteps.length > 0, 'generated brief must include proposedSteps');
  assert.ok(alphaJob.brief.handoffPrompt, 'generated brief must include handoffPrompt');
  const cardButton = (title, label) => `(() => {
    const card = [...document.querySelectorAll('.wb-patrol-card')].find(el => el.textContent.includes(${JSON.stringify(title)}));
    const btn = card && [...card.querySelectorAll('button')].find(el => el.textContent.trim() === ${JSON.stringify(label)});
    if (!btn || btn.disabled) return false;
    btn.click();
    return true;
  })()`;
  await waitFor(cardButton(alphaTitle, '展开详情 / 预览交接单'), 'M4 expand job brief control');
  await waitFor(`(() => {
    const detail = document.querySelector(${JSON.stringify(`[data-testid="job-brief-${alphaJob.id}"]`)});
    if (!detail) return false;
    const text = detail.textContent;
    return text.includes('上下文分析')
      && text.includes('建议步骤')
      && text.includes('已应用红线')
      && text.includes('验收命令')
      && text.includes('完整交接单原文')
      && text.includes(${JSON.stringify(alphaJob.brief.contextSummary)})
      && text.includes(${JSON.stringify(alphaJob.brief.proposedSteps[0])})
      && text.includes(${JSON.stringify(alphaJob.brief.handoffPrompt)});
  })()`, 'M4 expanded job brief shows contextSummary, proposedSteps and full handoff prompt');
  await waitFor(cardButton(alphaTitle, '收起详情'), 'M4 collapse job brief control');
  await waitFor(cardButton(alphaTitle, '打回'), 'open reject form');
  await waitFor(`(() => {
    const card = [...document.querySelectorAll('.wb-patrol-card')].find(el => el.textContent.includes(${JSON.stringify(alphaTitle)}));
    const input = card?.querySelector('input[placeholder="写下你否决的原因或必须遵守的约束..."]');
    if (!input) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, '不要删除兼容层');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    const checkbox = card.querySelector('input[type="checkbox"]');
    if (checkbox && !checkbox.checked) checkbox.click();
    return true;
  })()`, 'fill reject reason and guardrail');
  await waitFor(`(() => {
    const card = [...document.querySelectorAll('.wb-patrol-card')].find(el => el.textContent.includes(${JSON.stringify(alphaTitle)}));
    const input = card?.querySelector('input[placeholder="写下你否决的原因或必须遵守的约束..."]');
    const checkbox = card?.querySelector('input[type="checkbox"]');
    return Boolean(input?.value === '不要删除兼容层' && checkbox?.checked);
  })()`, 'reject form state');
  await waitFor(cardButton(alphaTitle, '确认打回'), 'submit reject');
  await waitForDisk(() => {
    const jobs = readJsonFile(jobsFile).jobs || [];
    const guardrails = readJsonFile(guardrailsFile);
    const job = jobs.find(item => item.fingerprint === alphaFingerprint);
    return job?.status === 'rejected' && (guardrails.byRepo?.['repo:1010'] || []).some(entry => entry.rule === '不要删除兼容层');
  }, 'reject status and guardrail');
  await waitFor(`(() => {
    const card = [...document.querySelectorAll('.wb-patrol-card')].find(el => el.textContent.includes(${JSON.stringify(secondaryTitle)}));
    const more = card?.querySelector('[data-testid="patrol-job-more-btn"]');
    if (!more) return false;
    more.click();
    return true;
  })()`, 'open secondary job more actions bar');
  await waitFor(cardButton(secondaryTitle, '暂缓 7 天'), 'snooze secondary job');
  await waitForDisk(() => {
    const jobs = readJsonFile(jobsFile).jobs || [];
    const rules = readJsonFile(rulesFile).rules || [];
    const job = jobs.find(item => item.fingerprint === secondaryFingerprint);
    return job?.status === 'dismissed' && rules.some(rule => rule.repoKey === 'repo:1011' && rule.category === 'hygiene' && rule.fingerprint === secondaryFingerprint && rule.action === 'snooze');
  }, 'snooze rule and dismissed status');
  // The original findings remain visible; these assertions apply to the active job cards only.
  const hasHandledActiveJob = `[...document.querySelectorAll('.wb-patrol-card')].some(el => el.textContent.includes(${JSON.stringify(alphaTitle)}) || el.textContent.includes(${JSON.stringify(secondaryTitle)}))`;
  await waitFor(`!(${hasHandledActiveJob})`, 'handled jobs leave active list');
  await waitFor(`(() => {
    const titles = [...document.querySelectorAll('[data-testid="patrol-raw-finding"]')].map(el => el.textContent);
    return titles.some(title => title.includes(${JSON.stringify(alphaTitle)})) && titles.some(title => title.includes(${JSON.stringify(secondaryTitle)}));
  })()`, 'handling maintenance jobs does not hide their original findings');
  await waitFor(activate('立即扫描（规则）'), 'rescan after reject and snooze');
  await waitFor(`document.body.textContent.includes('本次扫描未发现需要新建或更新的维护工单')`, 'rescan reports no new work');
  assert.equal(await webContents.executeJavaScript(hasHandledActiveJob), false, 'rejected or snoozed jobs must not resurrect');
  const jobsAfterRescan = readJsonFile(jobsFile).jobs || [];
  assert.equal(jobsAfterRescan.some(job => job.status === 'ready' || job.status === 'dispatched'), false);
  assert.equal(jobsAfterRescan.filter(job => job.fingerprint === alphaFingerprint).length, 1);
  assert.equal(jobsAfterRescan.filter(job => job.fingerprint === secondaryFingerprint).length, 1);

  // M3 real interaction chain: rule-only parts search -> preferred catalog -> parts job -> accept feedback -> manual work order.
  await waitFor(activate('配件'), 'M3 parts view');
  await waitFor(`document.body.textContent.includes('开源配件猎手') && document.body.textContent.includes('我的配件库')`, 'M3 parts workspace loaded');
  await waitFor(`(() => {
    const select = document.querySelector('select[aria-label="选择需要找配件的目标仓库"]');
    if (!select) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
    setter.call(select, 'repo:1010');
    select.dispatchEvent(new Event('change', { bubbles: true }));
    return select.value === 'repo:1010';
  })()`, 'M3 select alpha target repo');
  await waitFor(`(() => {
    const input = document.querySelector('[data-testid="parts-query-input"]');
    if (!input) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, 'dark markdown editor');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return input.value === 'dark markdown editor';
  })()`, 'M3 fill parts query');
  await waitFor(`(() => {
    const buttons = [...document.querySelectorAll('button')].filter(el => el.textContent.trim() === '找配件' && el.getAttribute('role') !== 'radio' && !el.disabled && el.getClientRects().length > 0);
    const button = buttons[buttons.length - 1];
    if (!button) return false;
    button.click();
    return true;
  })()`, 'M3 rule-only parts search');
  await waitFor(`document.body.textContent.includes(${JSON.stringify(syntheticPartName)}) && document.body.textContent.includes('规则检索')`, 'M3 synthetic public part shown by rule search');
  await waitFor(`(() => {
    const card = [...document.querySelectorAll('[data-testid="parts-card"]')].find(el => el.textContent.includes(${JSON.stringify(syntheticPartName)}));
    const foot = card?.querySelector('.wb-part-foot');
    const meta = foot?.querySelector('.wb-part-meta');
    const actions = foot?.querySelector('.wb-card-actions');
    if (!foot || !meta || !actions) return false;
    const metaStyle = getComputedStyle(meta);
    const actionsStyle = getComputedStyle(actions);
    return meta.textContent.includes('TypeScript')
      && meta.textContent.includes('MIT License')
      && metaStyle.whiteSpace === 'normal'
      && metaStyle.overflow !== 'hidden'
      && metaStyle.textOverflow !== 'ellipsis'
      && meta.scrollWidth <= meta.clientWidth + 1
      && actionsStyle.flexWrap === 'wrap';
  })()`, 'M3.6 P-004 find card bottom meta wraps without truncation');
  assert.equal(await webContents.executeJavaScript(`document.body.textContent.includes('AI 选型推荐结果') || document.body.textContent.includes('AI 选型已回退')`), false, 'M3 ordinary parts search must not invoke AI selection');
  const partButton = (fullName, label) => `(() => {
    const card = [...document.querySelectorAll('.wb-part-card')].find(el => el.textContent.includes(${JSON.stringify(fullName)}));
    const btn = card && [...card.querySelectorAll('button')].find(el => el.textContent.trim() === ${JSON.stringify(label)});
    if (!btn || btn.disabled) return false;
    btn.click();
    return true;
  })()`;
  await waitFor(partButton(syntheticPartName, '记为御用'), 'M3 mark part preferred');
  await waitForDisk(() => {
    const catalog = readJsonFile(partsCatalogFile).items || [];
    return catalog.some(item => item.fullName.toLowerCase() === syntheticPartName.toLowerCase() && item.stance === 'preferred');
  }, 'M3 preferred parts catalog');
  await waitFor(partButton(syntheticPartName, '生成接入工单'), 'M3 open part integration form');
  await waitFor(`(() => {
    const select = document.querySelector('select[aria-label="接入工单目标仓库"]');
    return Boolean(select && select.value === 'repo:1010');
  })()`, 'M3 part job targets alpha repo');
  await waitFor(activate('确认生成接入工单'), 'M3 submit part integration job');
  await waitForDisk(() => {
    const jobs = readJsonFile(jobsFile).jobs || [];
    const job = jobs.find(item => item.origin === 'parts' && item.partRef?.fullName === syntheticPartName);
    return Boolean(job && job.repoKey === 'repo:1010' && job.status === 'ready');
  }, 'M3 parts job on disk');
  await waitFor(activate('巡检'), 'M3 switch to patrol jobs');
  await waitFor(`(() => {
    const chip = [...document.querySelectorAll('.wb-chip-row button')].find(el => el.textContent.trim() === '配件');
    if (!chip) return false;
    chip.click();
    return true;
  })()`, 'M3 filter parts jobs');
  await waitFor(`document.body.textContent.includes(${JSON.stringify(syntheticPartName)}) && document.body.textContent.includes('配件接入')`, 'M3 parts job shown in patrol list');
  await waitFor(cardButton(syntheticPartName, '标记完成'), 'M3 accept parts job');
  await waitForDisk(() => {
    const catalog = readJsonFile(partsCatalogFile).items || [];
    const entry = catalog.find(item => item.fullName.toLowerCase() === syntheticPartName.toLowerCase());
    return Boolean(entry && entry.stance === 'preferred' && entry.adoptedInRepos.includes('repo:1010'));
  }, 'M3 accepted parts job updates adoptedInRepos');
  await waitFor(`document.body.textContent.includes('已标记完成，并已将该配件沉淀至个人配件库')`, 'M3 parts completion toast');
  await waitFor(activate('新建工单'), 'M3 open manual work order form');
  await waitFor(`(() => {
    const repoSelect = document.querySelector('select[aria-label="新建工单目标仓库"]');
    const gateSelect = document.querySelector('select[aria-label="新建工单把关等级"]');
    const titleInput = document.querySelector('input[placeholder="一句话说明要开发或维护的目标..."]');
    if (!repoSelect || !gateSelect || !titleInput) return false;
    const selectSetter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
    selectSetter.call(repoSelect, 'repo:1010');
    repoSelect.dispatchEvent(new Event('change', { bubbles: true }));
    selectSetter.call(gateSelect, 'light');
    gateSelect.dispatchEvent(new Event('change', { bubbles: true }));
    const inputSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    inputSetter.call(titleInput, 'M3 烟测开发工单');
    titleInput.dispatchEvent(new Event('input', { bubbles: true }));
    return repoSelect.value === 'repo:1010' && gateSelect.value === 'light' && titleInput.value === 'M3 烟测开发工单';
  })()`, 'M3 fill manual work order form');
  await waitFor(activate('创建工单'), 'M3 submit manual work order');
  await waitForDisk(() => {
    const jobs = readJsonFile(jobsFile).jobs || [];
    return jobs.some(job => job.origin === 'manual' && job.gateLevel === 'light' && job.title === 'M3 烟测开发工单' && job.repoKey === 'repo:1010');
  }, 'M3 manual work order on disk');
  await waitFor(`document.body.textContent.includes('M3 烟测开发工单') && document.body.textContent.includes('开发工单')`, 'M3 manual work order shown in list');

  // M3.6 P-004/P-005/P-006/P-007: catalog tags, reject+avoid preserving note, history view, state retention.
  await waitFor(activate('配件'), 'M3.6 return to parts while preserving query state');
  await waitFor(`(() => {
    const input = document.querySelector('[data-testid="parts-query-input"]');
    return Boolean(input && input.value === 'dark markdown editor'
      && document.body.textContent.includes(${JSON.stringify(syntheticPartName)}));
  })()`, 'M3.6 parts query and result state preserved across tab switches');
  await waitFor(`(() => {
    const tab = document.querySelector('[data-testid="parts-tab-catalog"]');
    if (!tab) return false;
    tab.click();
    return true;
  })()`, 'M3.6 switch to catalog tab');
  await waitFor(`(() => {
    const card = [...document.querySelectorAll('[data-testid="parts-catalog-card"]')].find(el => el.textContent.includes(${JSON.stringify(syntheticPartName)}));
    const tags = card?.querySelector('.wb-part-tags');
    if (!tags) return false;
    const style = getComputedStyle(tags);
    return tags.textContent.includes('暂无标签')
      && style.overflow !== 'hidden'
      && style.textOverflow !== 'ellipsis'
      && tags.scrollWidth <= tags.clientWidth + 1;
  })()`, 'M3.6 P-004 catalog no-tag label renders fully without clipping');
  await waitFor(`(() => {
    const card = [...document.querySelectorAll('[data-testid="parts-catalog-card"]')].find(el => el.textContent.includes(${JSON.stringify(syntheticPartName)}));
    const btn = card && [...card.querySelectorAll('button')].find(el => el.textContent.trim() === '编辑');
    if (!btn || btn.disabled) return false;
    btn.click();
    return true;
  })()`, 'M3.6 open catalog edit');
  const catalogEditor = catalogFixtureActions(dir, waitFor);
  await catalogEditor.edit(syntheticPartName, catalogEditor.noteInput, '手工备注：保留我');
  for (const tag of ['charts', 'markdown']) {
    await catalogEditor.edit(syntheticPartName, catalogEditor.tagsInput, tag);
    await waitFor(catalogEditor.button(syntheticPartName, '添加标签'), 'M3.6 stage one literal catalog tag');
    await waitFor(`(${catalogEditor.field(syntheticPartName, catalogEditor.tagsInput)})?.value === ''`, 'M3.6 tag entered independently');
  }
  await waitFor(catalogEditor.button(syntheticPartName, '保存配件'), 'M3.6 save catalog edit');
  await waitForDisk(() => {
    const entry = (readJsonFile(partsCatalogFile).items || []).find(item => item.fullName.toLowerCase() === syntheticPartName.toLowerCase());
    return Boolean(entry && entry.note === '手工备注：保留我'
      && entry.tags.includes('charts') && entry.tags.includes('markdown'));
  }, 'M3.6 catalog note and tags saved');
  await waitFor(`(() => {
    const card = [...document.querySelectorAll('[data-testid="parts-catalog-card"]')].find(el => el.textContent.includes(${JSON.stringify(syntheticPartName)}));
    const tags = card?.querySelector('.wb-part-tags');
    const chips = [...(tags?.querySelectorAll('.wb-part-tag') || [])].map(el => el.textContent.trim());
    if (!tags || chips.length !== 2 || !chips.includes('charts') || !chips.includes('markdown')) return false;
    const style = getComputedStyle(tags);
    return style.flexWrap === 'wrap' && style.overflow !== 'hidden' && tags.scrollWidth <= tags.clientWidth + 1;
  })()`, 'M3.6 P-004 catalog tag chips render fully');

  const submitPartJobForRepo = async (repoKey, label) => {
    await waitFor(`(() => {
      const card = [...document.querySelectorAll('[data-testid="parts-catalog-card"]')].find(el => el.textContent.includes(${JSON.stringify(syntheticPartName)}));
      const btn = card && [...card.querySelectorAll('button')].find(el => el.textContent.trim() === '生成接入工单');
      if (!btn || btn.disabled) return false;
      btn.click();
      return true;
    })()`, `${label} open form`);
    await waitFor(`(() => {
      const select = document.querySelector('select[aria-label="接入工单目标仓库"]');
      if (!select) return false;
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
      setter.call(select, ${JSON.stringify(repoKey)});
      select.dispatchEvent(new Event('change', { bubbles: true }));
      return select.value === ${JSON.stringify(repoKey)};
    })()`, `${label} select target repo`);
    await waitFor(activate('确认生成接入工单'), `${label} submit`);
  };
  const secondaryJobCardButton = (label) => `(() => {
    const card = [...document.querySelectorAll('.wb-patrol-card')].find(el => el.textContent.includes(${JSON.stringify(syntheticPartName)})
      && el.textContent.includes(${JSON.stringify(secondaryRepo)}));
    const btn = card && [...card.querySelectorAll('button')].find(el => el.textContent.trim() === ${JSON.stringify(label)});
    if (!btn || btn.disabled) return false;
    btn.click();
    return true;
  })()`;

  await submitPartJobForRepo('repo:1011', 'M3.6 secondary repo part job');
  await waitForDisk(() => {
    const jobs = readJsonFile(jobsFile).jobs || [];
    return jobs.filter(job => job.origin === 'parts'
      && job.partRef?.fullName === syntheticPartName
      && job.repoKey === 'repo:1011'
      && job.status === 'ready').length === 1;
  }, 'M3.6 secondary repo parts job ready');
  await waitFor(activate('巡检'), 'M3.6 switch to patrol for secondary repo job');
  await waitFor(`(() => {
    const chip = [...document.querySelectorAll('.wb-chip-row button')].find(el => el.textContent.trim() === '配件');
    if (!chip) return false;
    chip.click();
    return true;
  })()`, 'M3.6 filter parts jobs again');
  await waitFor(secondaryJobCardButton('标记完成'), 'M3.6 accept secondary repo parts job');
  await waitForDisk(() => {
    const entry = (readJsonFile(partsCatalogFile).items || []).find(item => item.fullName.toLowerCase() === syntheticPartName.toLowerCase());
    return Boolean(entry && entry.adoptedInRepos.includes('repo:1010') && entry.adoptedInRepos.includes('repo:1011'));
  }, 'M3.6 adoptedInRepos includes both repos before rejection');

  await waitFor(activate('配件'), 'M3.6 return to parts for reject target job');
  await waitFor(`(() => {
    const tab = document.querySelector('[data-testid="parts-tab-catalog"]');
    if (!tab) return false;
    tab.click();
    return true;
  })()`, 'M3.6 catalog tab before third job');
  await submitPartJobForRepo('repo:1011', 'M3.6 reject target part job');
  await waitForDisk(() => {
    const jobs = readJsonFile(jobsFile).jobs || [];
    return jobs.filter(job => job.origin === 'parts'
      && job.partRef?.fullName === syntheticPartName
      && job.repoKey === 'repo:1011'
      && job.status === 'ready').length === 1;
  }, 'M3.6 reject target parts job ready');
  await waitFor(activate('巡检'), 'M3.6 switch to patrol for reject');
  await waitFor(`(() => {
    const chip = [...document.querySelectorAll('.wb-chip-row button')].find(el => el.textContent.trim() === '配件');
    if (!chip) return false;
    chip.click();
    return true;
  })()`, 'M3.6 filter parts jobs before reject');
  await waitFor(secondaryJobCardButton('打回'), 'M3.6 open reject form for parts job');
  await waitFor(`(() => {
    const card = [...document.querySelectorAll('.wb-patrol-card')].find(el => el.textContent.includes(${JSON.stringify(syntheticPartName)})
      && el.textContent.includes(${JSON.stringify(secondaryRepo)}));
    const input = card?.querySelector('[data-testid="patrol-reject-note"]');
    const avoid = card?.querySelector('[data-testid="patrol-reject-avoid"]');
    if (!input || !avoid) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, 'SSR 渲染会崩溃');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    if (!avoid.checked) avoid.click();
    return true;
  })()`, 'M3.6 fill reject reason and mark avoid');
  await waitFor(`(() => {
    const card = [...document.querySelectorAll('.wb-patrol-card')].find(el => el.textContent.includes(${JSON.stringify(syntheticPartName)})
      && el.textContent.includes(${JSON.stringify(secondaryRepo)}));
    const input = card?.querySelector('[data-testid="patrol-reject-note"]');
    const avoid = card?.querySelector('[data-testid="patrol-reject-avoid"]');
    return Boolean(input?.value === 'SSR 渲染会崩溃' && avoid?.checked);
  })()`, 'M3.6 reject avoid form state');
  await waitFor(secondaryJobCardButton('确认打回'), 'M3.6 submit reject with mark avoid');
  await waitForDisk(() => {
    const jobs = readJsonFile(jobsFile).jobs || [];
    const job = jobs.find(item => item.origin === 'parts'
      && item.partRef?.fullName === syntheticPartName
      && item.repoKey === 'repo:1011'
      && item.status === 'rejected');
    const entry = (readJsonFile(partsCatalogFile).items || []).find(item => item.fullName.toLowerCase() === syntheticPartName.toLowerCase());
    return Boolean(job && job.feedback?.note === 'SSR 渲染会崩溃'
      && entry && entry.stance === 'avoid'
      && entry.note.startsWith('手工备注：保留我\n[打回淘汰 ')
      && entry.note.endsWith('] SSR 渲染会崩溃')
      && entry.adoptedInRepos.length === 1
      && entry.adoptedInRepos[0] === 'repo:1010');
  }, 'M3.6 P-005/P-006 reject+avoid keeps note and removes only current repo adoption');

  await waitFor(`(() => {
    const tab = document.querySelector('[data-testid="patrol-jobs-history-tab"]');
    if (!tab) return false;
    tab.click();
    return true;
  })()`, 'M3.6 open history jobs tab');
  await waitFor(`(() => {
    const chip = [...document.querySelectorAll('.wb-chip-row button')].find(el => el.textContent.trim() === '全部');
    if (!chip) return false;
    chip.click();
    return true;
  })()`, 'M3.6 show all origins in history');
  await waitFor(`(() => {
    const cards = [...document.querySelectorAll('[data-testid="patrol-history-job-card"]')];
    if (cards.length === 0) return false;
    const rejected = cards.find(el => el.textContent.includes(${JSON.stringify(syntheticPartName)}) && el.textContent.includes('已打回'));
    const accepted = cards.find(el => el.textContent.includes(${JSON.stringify(syntheticPartName)}) && el.textContent.includes('已完成'));
    const feedback = rejected?.querySelector('[data-testid="patrol-job-feedback-note"]');
    const noTerminalActions = cards.every(card => {
      const labels = [...card.querySelectorAll('button')].map(el => el.textContent.trim());
      return !labels.includes('标记完成')
        && !labels.includes('打回')
        && !labels.includes('打回 / 记红线')
        && !labels.includes('暂缓 7 天')
        && !labels.includes('忽略此类');
    });
    return Boolean(rejected && accepted && feedback
      && feedback.textContent.includes('SSR 渲染会崩溃')
      && noTerminalActions
      && cards.some(el => el.textContent.includes('已忽略/暂缓')));
  })()`, 'M3.6 P-007 history shows accepted, rejected, dismissed with feedback note and read-only actions');
  await waitFor(`(() => {
    const tab = document.querySelector('[data-testid="patrol-jobs-active-tab"]');
    if (!tab) return false;
    tab.click();
    return true;
  })()`, 'M3.6 return to active jobs tab');

  await waitFor(activate('配件'), 'M3.6 inspect catalog avoid semantics');
  await waitFor(`(() => {
    const tab = document.querySelector('[data-testid="parts-tab-catalog"]');
    if (!tab) return false;
    tab.click();
    return true;
  })()`, 'M3.6 catalog tab for avoid wording');
  await waitFor(`(() => {
    const card = [...document.querySelectorAll('[data-testid="parts-catalog-card"]')].find(el => el.textContent.includes(${JSON.stringify(syntheticPartName)}));
    return Boolean(card
      && card.textContent.includes('已标淘汰')
      && card.textContent.includes('曾采用仓库（当前已标淘汰）：' + ${JSON.stringify(alphaRepo)})
      && !card.textContent.includes('已采用仓库：' + ${JSON.stringify(alphaRepo)}));
  })()`, 'M3.6 catalog avoid entry explains previous adoption without conflict');

  await waitFor(activate('仓库'), 'return to repository cards before access checks');
  await waitFor(activate('接入'), 'legacy recovery entry');
  await waitFor(activate('边界与数据'), 'boundary tab for legacy recovery');
  await waitFor(`document.querySelector('[aria-labelledby="beta-audit-title"]')?.textContent.includes('打开本地数据目录')`, 'separate audit archive entry');
  const confirmReady = `(() => { const button = document.querySelector('[data-testid="beta-legacy-confirm"]'); return Boolean(button && !button.disabled && button.getAttribute('aria-disabled') !== 'true'); })()`;
  const previewPanel = `document.querySelector('[data-testid="beta-legacy-preview"]')`;
  const readAccount = () => JSON.parse(readFileSync(scopedMetaFile(dir), 'utf8'));
  const priorScopedBytes = readFileSync(scopedMetaFile(dir), 'utf8');
  const priorScopedBackup = readFileSync(scopedMetaFile(dir) + '.bak', 'utf8');
  const selectAlpha = activate('选择恢复 alpha-only-repo');
  await waitFor(activate('预览旧备注'), 'preview control');
  await waitFor(`${previewPanel}?.textContent.includes(${JSON.stringify(legacyNoteMarker)})`, 'explicit preview shows an eligible note');
  assert.equal(await webContents.executeJavaScript(confirmReady), false, 'preview does not select or confirm anything');
  assert.equal(readFileSync(scopedMetaFile(dir), 'utf8'), priorScopedBytes, 'preview changes no local records');
  await waitFor(selectAlpha, 'select a specific preview row');
  await waitFor(confirmReady, 'only explicit selection enables confirm');
  writeFileSync(stateFile(dir), 'recreated');
  await waitFor(activate('确认恢复选中的一条'), 'confirm after a repository was recreated at the same name');
  await waitFor(`document.querySelector('[data-testid="beta-legacy-result"]')?.textContent.includes('恢复预览已变化')`, 'changed stable ID is refused');
  assert.equal(readFileSync(scopedMetaFile(dir), 'utf8'), priorScopedBytes, 'revalidation refusal writes nothing');

  writeFileSync(stateFile(dir), 'duplicate-repo-name');
  await waitFor(activate('预览旧备注'), 'preview with a non-target duplicate folded repo name');
  const unstableNotice = `document.querySelector('[data-testid="beta-legacy-result"]')?.textContent.includes('清单不稳定')`;
  await waitFor(unstableNotice, 'unrelated duplicate name invalidates the entire preview');
  assert.equal(await webContents.executeJavaScript(`${previewPanel} == null`), true);

  writeFileSync(stateFile(dir), 'populated');
  await waitFor(activate('预览旧备注'), 'valid list after unstable preview');
  await waitFor(selectAlpha, 'select a different row before list instability');
  writeFileSync(stateFile(dir), 'duplicate-repo-id');
  await waitFor(activate('确认恢复选中的一条'), 'confirm with a non-target repeated repo ID');
  await waitFor(unstableNotice, 'unrelated duplicate ID at confirm blocks write');
  assert.equal(readFileSync(scopedMetaFile(dir), 'utf8'), priorScopedBytes, 'inconsistent fresh list writes nothing');
  assert.equal(readFileSync(scopedMetaFile(dir) + '.bak', 'utf8'), priorScopedBackup);

  writeFileSync(stateFile(dir), 'populated');
  await waitFor(activate('预览旧备注'), 'new preview after refusal');
  await waitFor(selectAlpha, 'explicitly select only the first eligible row');
  await waitFor(activate('确认恢复选中的一条'), 'confirm selected row and current account');
  await waitFor(`document.querySelector('[data-testid="beta-legacy-result"]')?.textContent.includes('已恢复一条')`, 'restore confirmation');
  assert.deepEqual(readAccount()['repo:1010'], { note: legacyNoteMarker, localPath: '/synthetic/legacy-dir', status: 'active', pinned: true });
  assert.equal(readAccount()['repo:1011'], undefined, 'unselected eligible row is not claimed');
  assert.equal(readFileSync(scopedMetaFile(dir) + '.bak', 'utf8'), priorScopedBackup);
  await waitFor(activate('仓库'), 'return to repository cards');
  await waitFor(`document.querySelector('[data-testid="beta-first-sync"]')?.textContent.includes(${JSON.stringify(legacyNoteMarker)})`, 'restored note shown on its repository card');

  // Observe the provider actually spawned by these real buttons; only an isolated Node fixture runs.
  const providerCalls = join(dir, 'fixture-ai-provider-calls.jsonl');
  const sampleProvider = join(dir, 'fixture-ai-provider.cjs');
  writeFileSync(sampleProvider, String.raw`
    const { appendFileSync } = require('node:fs');
    const [id, output, partName] = process.argv.slice(2);
    let prompt = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', chunk => { prompt += chunk; });
    process.stdin.on('end', () => {
      const kind = prompt.includes('draftReply') ? 'inbox'
        : prompt.includes('searchTerms') ? 'parts-terms'
        : prompt.includes('evaluations') ? 'parts-fit' : 'patrol';
      appendFileSync(output, JSON.stringify({ id, kind }) + '\n');
      const body = kind === 'inbox' ? { summary: 'synthetic review from ' + id, verdict: 'changes' }
        : kind === 'parts-terms' ? { searchTerms: 'json parser' }
        : kind === 'parts-fit' ? { summary: 'synthetic matching', evaluations: [{ fullName: partName, fitScore: 96 }] }
        : { jobs: [] };
      console.log(JSON.stringify(body));
    });
  `);
  const offlineCli = id => ({
    id, name: id, kind: 'cli', command: process.env.WORKBENCH_BETA_SMOKE_NODE,
    args: [sampleProvider, id, providerCalls, syntheticPartName], model: id,
  });
  writeFileSync(damagedModelFile(dir), JSON.stringify({ activeId: 'audit-a', providers: [offlineCli('audit-a'), offlineCli('audit-b')] }));
  const callRows = () => existsSync(providerCalls)
    ? readFileSync(providerCalls, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : [];
  const engineSelect = "document.querySelector('[data-testid=ai-engine-select]')";
  const expectEngine = (id) => waitFor(`(${engineSelect})?.value === ${JSON.stringify(id)}`, 'engine selector shows ' + id);
  const switchEngine = async id => {
    await waitFor(changeSelect(engineSelect, id), 'switch displayed engine to ' + id);
    await expectEngine(id);
  };
  const expectTaskEngine = (id, step) => waitFor(`(() => {
    const notices = [...document.querySelectorAll('[data-testid=ai-activity-banner]')];
    return notices.some(node => node.textContent.includes(${JSON.stringify(id)}) && node.textContent.includes(${JSON.stringify(step)}));
  })()`, 'preflight has its own cancellable task on ' + id);
  writeFileSync(stateFile(dir), 'queue-one');
  await waitFor(activate('审片'), 'open inbox for engine admission checks');
  await waitFor(activate('刷新审片队列'), 'load the synthetic review');
  await waitFor(activate('synthetic queue item 21'), 'open a version-matched rule review');
  await webContents.executeJavaScript('window.workbenchAPI.setActiveModel("audit-a")');
  await expectEngine('audit-a');
  holdNextIdentity();
  try {
    await waitFor(activate('用 audit-a 复核'), 'submit inbox AI on the displayed A engine');
    await expectTaskEngine('audit-a', '正在核对账号与审片版本');
    await waitForDisk(() => existsSync(identityHeld(dir)), 'preflight is actually pending');
    await switchEngine('audit-b');
    assert.equal(callRows().length, 0, 'provider is not called before its preflight completes');
  } finally { releaseIdentity(); }
  await waitForDisk(() => callRows().some(row => row.id === 'audit-a' && row.kind === 'inbox'), 'inbox actually reached admitted A');
  await waitFor(`document.body.textContent.includes('synthetic review from audit-a')`, 'review conclusion matches actual admitted engine');
  assert.equal(callRows().some(row => row.id === 'audit-b'), false);

  // Cancelling before preflight must not start a second model process or consume a slot.
  const beforeCancelCalls = readJsonFile(usageFile).calls;
  holdNextIdentity();
  try {
    await waitFor(activate('用 audit-b 复核'), 'start a second inbox review');
    await expectTaskEngine('audit-b', '正在核对账号与审片版本');
    await waitForDisk(() => existsSync(identityHeld(dir)), 'second preflight reached the held check');
    await waitFor(activate('取消'), 'cancel the second task before sending to the engine');
    await waitFor(`document.querySelector('[data-testid=ai-activity-banner]') == null`, 'cancelled preflight stops without waiting for provider');
  } finally { releaseIdentity(); }
  assert.equal(readJsonFile(usageFile).calls, beforeCancelCalls);
  assert.equal(callRows().length, 1);

  await waitFor(activate('配件'), 'open the actual accessory search');
  const setSearch = `(() => {
    const input = document.querySelector('[data-testid="parts-query-input"]');
    if (!input) return false;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '查询合成配件');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`;
  await waitFor(setSearch, 'enter a distinct synthetic accessory query');
  writeFileSync(stateFile(dir), 'populated');
  holdNextIdentity();
  try {
    await waitFor(activate('AI 选型推荐'), 'submit accessory task on B before rule lookup');
    await expectTaskEngine('audit-b', '正在核对账号与配件目标');
    await waitForDisk(() => existsSync(identityHeld(dir)), 'accessory preflight is pending');
    await switchEngine('audit-a');
  } finally { releaseIdentity(); }
  await waitForDisk(() => callRows().some(row => row.id === 'audit-b' && row.kind.startsWith('parts-')), 'accessory command actually used B');
  await waitFor(`document.querySelector('[data-testid=ai-activity-banner]') == null`, 'accessory task completely settles');
  assert.equal(callRows().some(row => row.id === 'audit-a' && row.kind.startsWith('parts-')), false);

  await waitFor(activate('巡检'), 'open patrol with selected default A');
  await expectEngine('audit-a');
  await webContents.executeJavaScript(`(async () => {
    await window.workbenchAPI.savePatrolPolicy('repo:1011', { enabled: false });
    await window.workbenchAPI.savePatrolPolicy('repo:1010', { preferredProviderId: 'audit-b' });
  })()`);
  holdNextIdentity();
  try {
    await waitFor(activate('AI 生成维护单'), 'submit planning for the contract assigned B');
    await expectTaskEngine('audit-b', '正在读取巡检批次与核对账号');
    await waitForDisk(() => existsSync(identityHeld(dir)), 'contract preflight is pending');
    // Release normally before the new contract save: the old task already captured its assignment.
    const nextContract = webContents.executeJavaScript("window.workbenchAPI.savePatrolPolicy('repo:1010', { preferredProviderId: 'audit-a' })");
    releaseIdentity();
    await nextContract;
  } finally { releaseIdentity(); }
  await waitForDisk(() => callRows().some(row => row.id === 'audit-b' && row.kind === 'patrol'), 'planning actually reached captured contract engine B');
  await waitFor(`document.querySelector('[data-testid=ai-activity-banner]') == null`, 'patrol task completely settles');
  assert.equal(callRows().some(row => row.id === 'audit-a' && row.kind === 'patrol'), false);
  console.log('BETA_PR04_ENGINE_ADMISSION_AND_POLICY_ORDER_PASSED');


  // S05 authored fixtures are isolated; commit no manifest data and use the
  // pre-existing rule-scan button through the actual renderer/preload/main.
  const tomlRepo = join(dir, 'synthetic-s05-repository');
  mkdirSync(tomlRepo);
  const pythonManifest = join(tomlRepo, 'pyproject.toml');
  const cargoManifest = join(tomlRepo, 'Cargo.toml');
  const pySource = 'project.name = "synthetic-python"\nproject.dependencies = ["requests", "httpx"]\n';
  const cargoSource = '[package]\nname = "synthetic-rust"\nversion = "0.1.0"\n[dependencies] # production crates\nserde = "1"\n';
  writeFileSync(pythonManifest, pySource);
  writeFileSync(cargoManifest, cargoSource);
  writeFileSync(stateFile(dir), 's05-toml');
  try {
    await webContents.executeJavaScript(`(async () => {
      const key = ${JSON.stringify(s05RepoKey)};
      await window.workbenchAPI.getRepoMeta();
      await window.workbenchAPI.saveRepoMeta(key, { localPath: ${JSON.stringify(tomlRepo)} });
      await window.workbenchAPI.savePatrolPolicy(key, { enabled: true, scopes: ['deps'] });
    })()`);
    await waitFor(activate('立即扫描（规则）'), 'S05 scan real TOML files from the live patrol pane');
    const jobTitle = '依赖体检：' + s05Repo + '（3 项）';
    await waitFor(`[...document.querySelectorAll('.wb-patrol-card')].some(card => card.textContent.includes(${JSON.stringify(jobTitle)}))`,
      'S05 one visible dependency work order for the three confirmed names');
    const confirmed = readJsonFile(jobsFile).jobs.find(job => job.title === jobTitle);
    assert.match(confirmed.rationale, /共识别 3 项：requests、httpx、serde/);
    assert.match(confirmed.brief.handoffPrompt, /共识别 3 项：requests、httpx、serde/);
    assert.equal(readFileSync(pythonManifest, 'utf8'), pySource);
    assert.equal(readFileSync(cargoManifest, 'utf8'), cargoSource);
    assert.equal(await webContents.executeJavaScript("document.querySelector('[data-testid=patrol-dependency-scope-unknown]') === null"), true);

    writeFileSync(pythonManifest, '[project]\nname = "synthetic-dynamic"\ndynamic = ["dependencies"]\n');
    rmSync(cargoManifest);
    await waitFor(activate('立即扫描（规则）'), 'S05 rescan a dynamic dependency list without a static sample');
    await waitFor(`document.querySelector('[data-testid=patrol-dependency-scope-unknown]')?.textContent.includes('1 仓依赖范围未知')`,
      'S05 the new partial scope is visible even when no new dependency work order is possible');
    await waitFor(`document.querySelector('[data-testid=page-feedback]')?.textContent.includes('不能判定为零依赖')`,
      'S05 the work-order feedback does not claim a true empty dependency list');
    assert.deepEqual(readJsonFile(jobsFile).jobs.filter(job => job.category === 'deps' && job.repoKey === s05RepoKey)
      .map(job => job.id), [confirmed.id], 'unknown adds no invented job and does not delete the existing confirmed one');
    const scanStamp = "document.querySelector('[data-testid=patrol-snapshot-time]')?.dataset.checkedAt";
    const unknownStamp = await webContents.executeJavaScript(scanStamp);
    assert.ok(unknownStamp);
    await waitFor(activate('仓库'), 'S05 switch away from the completed dynamic-scope scan');
    await waitFor(activate('巡检'), 'S05 reopen patrol without another scan');
    await waitFor(`(${scanStamp}) === ${JSON.stringify(unknownStamp)} &&
      document.querySelector('[data-testid=patrol-dependency-scope-unknown]')?.textContent.includes('1 仓依赖范围未知')`,
      'S05 same account and same displayed batch retain the unknown-scope warning after remount');

    writeFileSync(pythonManifest, '[project]\nname = "known-empty"\ndependencies = []\n');
    await waitFor(activate('立即扫描（规则）'), 'S05 finish with a different factually empty scope');
    await waitFor(`(${scanStamp}) && (${scanStamp}) !== ${JSON.stringify(unknownStamp)} &&
      document.querySelector('[data-testid=patrol-dependency-scope-unknown]') == null`,
      'S05 another completed batch cannot inherit the previous unknown scope');

  } finally { writeFileSync(stateFile(dir), 'populated'); }
  console.log('BETA_S05_TOML_PATROL_PASSED');

  // Initiate one ordinary old-account read, then switch the fixture. No interaction after the switch.
  await waitFor(activate('接入'), 'preview section before late old-account read');
  await waitFor(activate('边界与数据'), 'boundary tab before late old-account read');

  const accessText = '(document.querySelector(\'[data-testid="access-boundaries"]\')?.textContent || "")';
  await waitFor(accessText + '.includes("synthetic-beta（账号 101）")', 'verified CLI account beside independent website');
  const toggleEnabled = 'document.querySelector(\'[data-testid="mcp-local-actions-toggle"]\')';
  await waitFor(`(() => {
    const box = ${toggleEnabled};
    if (!box || box.checked || box.disabled) return false;
    box.click();
    return ${activate('巡检')};
  })()`, 'leave access in the same renderer turn as authorizing');
  await waitFor(activate('仓库'), 'switch to repositories');
  await waitFor(activate('审片'), 'switch to inbox');
  await waitFor(activate('接入'), 'return to access after page churn');
  await waitFor(activate('边界与数据'), 'return to boundary after page churn');
  await waitFor(toggleEnabled + '?.checked === true', 'grant survives leaving settings');
  const fixtureCli = id => ({ id, name: id, kind: 'cli', command: 'synthetic-no-network', model: id, args: [] });
  writeFileSync(damagedModelFile(dir), JSON.stringify({ activeId: 'engine-a', providers: [fixtureCli('engine-a'), fixtureCli('engine-b')] }));
  const selected = await webContents.executeJavaScript('window.workbenchAPI.setActiveModel("engine-b").then(next => next.activeId)');
  assert.equal(selected, 'engine-b');
  await waitFor(accessText + '.includes("engine-b")', 'default engine change reaches the boundary page');
  await waitForDisk(() => readJsonFile(diagnosticsFile).models.activeId === 'engine-b' &&
    readJsonFile(join(dir,'beta-settings.json')).mcpAuthorizationByAccount?.['101'] === true, 'engine and bound authorization persisted');

  const hasBoundGrant = () => readJsonFile(join(dir,'beta-settings.json')).mcpAuthorizationByAccount?.['101'] === true;
  const verifiedBox = 'document.querySelector(\'[data-testid="mcp-local-actions-toggle"]\')';
  writeFileSync(stateFile(dir), 'offline');
  await waitFor(`(() => {
    const box = ${verifiedBox};
    const panel = document.querySelector('[data-testid="mcp-local-actions-panel"]');
    return Boolean(box?.disabled && !box.checked && panel?.textContent.includes('正在确认'));
  })()`, 'verified account becomes unconfirmed when the background CLI identity read fails');
  await waitForDisk(() => {
    const snapshot = readJsonFile(diagnosticsFile);
    return snapshot.account.bound === false && snapshot.account.accountId === null && snapshot.account.stopped === false &&
      snapshot.mcpLocalActionsEnabled === false;
  }, 'offline CLI suspension recorded without falsely reporting account switch');
  assert.equal(hasBoundGrant(), true, 'CLI outage does not revoke the stored grant');
  writeFileSync(stateFile(dir), 'populated');
  await waitFor(`(() => { const box = ${verifiedBox}; return Boolean(box?.checked && !box.disabled); })()`,
    'same account resumes grant after real CLI re-verification');
  await waitForDisk(() => readJsonFile(diagnosticsFile).account.accountId === '101' &&
    readJsonFile(diagnosticsFile).mcpLocalActionsEnabled === true, 'same-account grant active again');
  writeFileSync(stateFile(dir), 'slow-owned');
  await waitFor(activate('预览旧备注'), 'start delayed old-account preview');
  await sleep(220);
  await waitFor(activate('配件'), 'open parts search to inspect the current model notice before any send');
  await waitFor(`(() => {
    const ruleNotice = document.querySelector('[data-testid="parts-rule-input-notice"]');
    const aiNotice = document.querySelector('[data-testid="parts-ai-input-notice"]');
    const rule = ruleNotice?.textContent || '';
    const ai = aiNotice?.textContent || '';
    return ruleNotice && aiNotice && getComputedStyle(ruleNotice).whiteSpace === 'normal'
      && getComputedStyle(aiNotice).whiteSpace === 'normal' && rule.includes('GitHub') && rule.includes('不调用模型') && ai.includes('engine-b')
      && ai.includes('本机 CLI') && ai.includes('联网') && ai.includes('目标仓库')
      && ai.includes('依赖摘要') && ai.includes('红线') && ai.includes('配件备注');
  })()`, 'rule and current CLI scenario disclose input categories before pressing AI');
  console.log('BETA_FOLLOWUP_B_PARTS_DISCLOSURE_PASSED');
  await waitFor(activate('接入'), 'leave parts so the prior A crossover uses a fresh catalog view');

  await smokeCatalogCrossWrite(webContents, dir, waitFor, waitForDisk);
  console.log('BETA_FOLLOWUP_A_CROSS_WRITER_PASSED');
  await smokeCatalogFieldMerges(webContents, dir, waitFor, waitForDisk);
  console.log('BETA_S01_CATALOG_FIELDS_PASSED');
  await smokeCatalogMultilineNote(webContents, dir, waitFor, waitForDisk);
  console.log('BETA_S02_MULTILINE_NOTE_PASSED');
  await smokeCatalogLiteralTags(webContents, dir, waitFor, waitForDisk);
  console.log('BETA_S03_LITERAL_TAGS_PASSED');

  writeFileSync(stateFile(dir), 'switched');
  await waitFor(`document.querySelector('[data-testid="beta-account-stopped"]')?.textContent.includes('已停止同步')`, 'unattended background switch stops sync and clears screen');
  await waitForDisk(() => {
    const diagnostics = readJsonFile(diagnosticsFile);
    return diagnostics.version === 1
      && diagnostics.account?.stopped === true
      && diagnostics.account?.accountId === null
      && diagnostics.account?.bound === false
      && diagnostics.account?.owner === ''
      && diagnostics.memorySummary?.managedRepoCount === 0
      && diagnostics.memorySummary?.activeJobCount === 0
      && diagnostics.memorySummary?.guardrailCount === 0
      && diagnostics.memorySummary?.activeRuleCount === 0
      && diagnostics.memorySummary?.partsCatalogCount === 0;
  }, 'M4 runtime diagnostics cleared after account stop');
  assert.equal(existsSync(join(dir, '.bridge-session-token')), false, 'bridge session token must never be written to disk');
  await sleep(1500);
  for (const hidden of [alphaRepo, betaRepo, secondaryRepo, scopedMetaRow.note, legacyNoteMarker, unselectedLegacyMarker])
    assert.equal(await webContents.executeJavaScript(`document.body.textContent.includes(${JSON.stringify(hidden)})`), false, `desktop state must not expose old synthetic material after account stop: ${hidden}`);
  assert.equal(readFileSync(legacyNoteFile(dir), 'utf8'), legacyNoteContents);
  assert.equal(readFileSync(legacyNoteFile(dir) + '.bak', 'utf8'), legacyNoteBackup);
  assert.equal(readFileSync(legacyAuditFile(dir), 'utf8'), legacyAuditContents);
  console.log('BETA_SMOKE_PASSED: metadata safeguards; explicit single-row recovery, changed or inconsistent scope refused, old bytes/backups intact; unattended account switch cleared UI and dropped late preview; M3.6 parts catalog state retention, P-004 bottom/tag layout, P-005/P-006 reject+avoid note preservation and adoption cleanup, P-007 history view with feedback notes, MCP local-actions toggle and 12-tool self-check verified; M4 policy text, AiEngineBar, expanded job brief and runtime diagnostics stop clearing verified');
}

export async function runAccessRestartSmoke(mainWindow, dir, account) {
  const { webContents } = mainWindow;
  const check = async (js, description) => {
    const deadline = Date.now() + 12000;
    while (Date.now() < deadline) {
      if (!webContents.isLoadingMainFrame() && await webContents.executeJavaScript(js)) return;
      await sleep(75);
    }
    throw new Error('Access restart: ' + description);
  };
  await check(activate('接入'), 'open access');
  await check(activate('边界与数据'), 'open permissions');
  await check(`(() => {
    const panel = document.querySelector('[data-testid="access-boundaries"]');
    const box = document.querySelector('[data-testid="mcp-local-actions-toggle"]');
    return Boolean(panel?.textContent.includes('账号 ${account}'))
      && panel.textContent.includes('独立登录') && panel.textContent.includes('engine-b')
      && box?.checked === ${account === '101'} && !box.disabled;
  })()`, 'grant, account, independent website and default engine after actual restart');
  const diagnosticsPath = join(dir, 'runtime-diagnostics.json');
  const accountData = JSON.parse(readFileSync(diagnosticsPath, 'utf8'));
  assert.equal(accountData.account.accountId, account);
  assert.equal(accountData.mcpLocalActionsEnabled, account === '101');

  const settingsPath = join(dir, 'beta-settings.json');
  const readSettings = () => JSON.parse(readFileSync(settingsPath, 'utf8'));
  const readDiagnostics = () => JSON.parse(readFileSync(diagnosticsPath, 'utf8'));
  assert.equal(readSettings().mcpAuthorizationByAccount['101'], true);
  const toggle = `document.querySelector('[data-testid="mcp-local-actions-toggle"]')`;
  if (account === '202') {
    await check(`(() => { const box = ${toggle}; if (!box || box.disabled || box.checked) return false; box.click(); return true; })()`, 'grant B independently');
    await check(`(() => { const box = ${toggle}; return Boolean(box?.checked && !box.disabled); })()`, 'grant B confirmed');
    assert.deepEqual(readSettings().mcpAuthorizationByAccount, { '101': true, '202': true });
    assert.equal(readDiagnostics().account.accountId, '202');
    assert.equal(readDiagnostics().mcpLocalActionsEnabled, true);
  }
  await check(`(() => { const box = ${toggle}; if (!box || box.disabled || !box.checked) return false; box.click(); return true; })()`, 'revoke only the current account');
  await check(`(() => { const box = ${toggle}; return Boolean(box && !box.checked && !box.disabled); })()`, 'revoke visible after confirmation');
  assert.equal(readSettings().mcpAuthorizationByAccount[account], false);
  assert.equal(readDiagnostics().mcpLocalActionsEnabled, false);
  if (account === '202') assert.equal(readSettings().mcpAuthorizationByAccount['101'], true, 'B revoke does not erase A');
  const catalog = await webContents.executeJavaScript('window.workbenchAPI.getPartsCatalog()');
  const crossWriter = catalog.find(row => row.fullName === crossWriterPart.fullName);
  if (account === '101') {
    assert.equal(crossWriter?.note, 'synthetic original note\nMCP concurrent note\nMCP follow-up note');
    assert.deepEqual(crossWriter.tags, ['desktop-tag']);
    assert.equal(catalog.find(row => row.fullName === 'synthetic/followup-desktop-replace')?.note,
      'MCP after explicit clear');
  } else assert.equal(crossWriter, undefined, 'the other account cannot see the cross-writer test record');
  const expected = [
    [s01Part, 'note only', 'changed-by-mcp'], [s01Reverse, 'desktop first note', 'mcp-after-desktop'],
    [s01Conflict, 'S01 original single-line note', 'mcp-wins-tag'],
  ];
  for (const [part, note, tag] of expected) {
    const entry = catalog.find(row => row.fullName === part.fullName);
    if (account === '101') {
      assert.equal(entry.note, note);
      assert.equal(entry.stance, 'avoid');
      assert.deepEqual(entry.tags, [tag]);
      assert.equal(entry.url, part.url);
      for (const [key, value] of Object.entries(s01Metadata)) assert.equal(entry[key], value);
      assert.deepEqual(entry.adoptedInRepos, ['repo:1010']);
    } else assert.equal(entry, undefined, 'S01 records remain scoped to the original account on restart');
  }
  const multilineNote = catalog.find(row => row.fullName === s02Part.fullName);
  const legacyNote = catalog.find(row => row.fullName === s02Legacy.fullName);
  if (account === '101') {
    assert.equal(multilineNote.note, s02Edited);
    assert.equal(legacyNote.note, s02LegacyEdited);
    assert.deepEqual(multilineNote.tags, ['s02-fixture']);
    const { openCatalog, button, field, noteInput } = catalogFixtureActions(dir, check, s02Part);
    await openCatalog();
    await check(button(s02Part.fullName, '编辑'), 'S02 real editor reopens after restart');
    await check(`(${field(s02Part.fullName, noteInput)})?.value === ${JSON.stringify(s02Edited)}`, 'S02 visually preserved lines after restart');
    await check(button(s02Legacy.fullName, '编辑'), 'S02 legacy editor reopens after restart');
    await check(`(${field(s02Legacy.fullName, noteInput)})?.value === ${JSON.stringify('legacy first\nlegacy second!')}`,
      'S02 legacy note renders both exact lines after restart');
  } else {
    assert.equal(multilineNote, undefined, 'S02 note remains account-scoped after restart');
    assert.equal(legacyNote, undefined, 'S02 legacy note remains account-scoped after restart');
  }
  const literalTags = catalog.find(row => row.fullName === s03Part.fullName);
  const clearedTags = catalog.find(row => row.fullName === s03EditPart.fullName);
  if (account === '101') {
    assert.deepEqual(literalTags.tags, s03AddedTags);
    assert.equal(literalTags.note, 'note only!');
    assert.deepEqual(clearedTags.tags, []);
    assert.equal(clearedTags.note, 'only tags should change');
  } else {
    assert.equal(literalTags, undefined);
    assert.equal(clearedTags, undefined);
  }
  console.log('BETA_S03_RESTART_PASSED:' + account);
  console.log('BETA_S02_RESTART_PASSED:' + account);
  console.log('BETA_S01_RESTART_PASSED:' + account);
  console.log('BETA_ACCESS_RESTART_PASSED:' + account);
}
