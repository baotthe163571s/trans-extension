/**
 * Core Extension Regression Tests
 * Locks down critical contracts that previously caused real-world regressions:
 * 1. Multi-line Gemini prompt insertion (no execCommand('insertText') Enter-submit truncation)
 * 2. Novel 0-API character context extraction (nameTranslated / nameOriginal / pronouns / personality)
 * 3. Toolbar "⬇ Đắp ngay" wiring & SPA background job cleanup
 * 4. Gemini tab lifecycle (accounts.google.com / closed-tab fast abort + chrome.tabs.onRemoved)
 * 5. Compact manifest.json name/default_title (no bloated duplicate hover tooltip)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function readRepoFile(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

test('Regression: Gemini prompt insertion never uses execCommand(insertText) and enforces min-length guard', () => {
  const sw = readRepoFile('src/background/service-worker.js');

  // Must NEVER call document.execCommand('insertText') anywhere in service-worker (breaks multi-line \n -> premature Enter submit)
  assert.equal(
    /document\.execCommand\s*\(\s*['"]insertText['"]/.test(sw),
    false,
    'service-worker.js must NOT call document.execCommand("insertText") on multi-line prompts'
  );

  // Must insert paragraphs atomically via DocumentFragment + insertFromPaste InputEvent
  assert.match(sw, /createDocumentFragment\(\)/);
  assert.match(sw, /inputType:\s*['"]insertFromPaste['"]/);

  // Must verify minimum expected prompt length before clicking Send
  assert.match(sw, /const expectedMinLen\s*=/);
  assert.match(sw, /editorLen\s*<\s*minExpected/);
});

test('Regression: Web Novel 0-API preserves nameTranslated/nameOriginal/pronouns/personality and stops orphan manga jobs on SPA navigation', () => {
  const content = readRepoFile('src/content/content.js');

  assert.match(content, /c\.nameTranslated/);
  assert.match(content, /c\.nameOriginal/);
  assert.match(content, /c\.pronouns/);
  assert.match(content, /c\.personality/);

  // SPA navigation must notify Service Worker to stop active manga job
  assert.match(content, /STOP_MANGA_CHAPTER_JOB/);

  // Fatal Gemini errors must surface clearly instead of silent 0-region completion
  assert.match(content, /if\s*\(\s*message\.fatal\s*&&\s*message\.error\s*\)/);
  assert.match(content, /if\s*\(\s*msg\.fatal\s*\|\|/);
});

test('Regression: Toolbar exposes manual "⬇ Đắp ngay" button wired to pullFromGeminiUltraManual', () => {
  const toolbar = readRepoFile('src/content/toolbar.js');
  const content = readRepoFile('src/content/content.js');

  assert.match(toolbar, /⬇ Đắp ngay/);
  assert.match(toolbar, /callbacks\.onPullManual\?\.\(\)/);
  assert.match(content, /onPullManual:\s*\(\)\s*=>\s*pullFromGeminiUltraManual\(\)/);
});

test('Regression: Service Worker aborts hung Gemini loops on tab close / Google login redirect and cleans up on tabs.onRemoved', () => {
  const sw = readRepoFile('src/background/service-worker.js');

  assert.match(sw, /async function checkGeminiTabAlive/);
  assert.match(sw, /accounts\|consent/);
  assert.match(sw, /chrome\.tabs\.onRemoved\.addListener/);
  assert.match(sw, /activeNovelStreamTokens\.delete\(closedTabId\)/);
  assert.match(sw, /activeMangaJobs\.delete\(closedTabId\)/);

  // Both Novel streaming and Manga waiting must check Gemini tab health
  const aliveCalls = sw.match(/checkGeminiTabAlive\(geminiTabId\)/g) || [];
  assert.ok(aliveCalls.length >= 4, `Expected >= 4 checkGeminiTabAlive calls, got ${aliveCalls.length}`);
});

test('Regression: manifest.json keeps name and action.default_title compact to minimize Chrome hover tooltip', () => {
  const manifest = JSON.parse(readRepoFile('manifest.json'));
  assert.equal(manifest.name, 'NovelLens AI');
  assert.equal(manifest.action?.default_title, 'NovelLens AI');
});
