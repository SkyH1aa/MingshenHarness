const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const test = require('node:test');

const css = readFileSync(resolve(__dirname, '../apps/desktop/src/renderer/src/styles.css'), 'utf8');
const block = css.match(/\.conversation-scroll\s*\{([^}]+)\}/)?.[1];

test('the conversation scroller isolates layout without clipping or size containment', () => {
  assert.ok(block, 'conversation scroller declaration must exist');
  assert.match(block, /contain:\s*layout\s+style\s*;/);
  assert.doesNotMatch(block, /contain:\s*[^;]*(?:size|paint|strict|content)/);
  assert.match(block, /overflow:\s*auto\s*;/);
  assert.match(block, /min-height:\s*0\s*;/);
});

test('layout isolation preserves explicit history scrolling and anchoring policy', () => {
  assert.match(block, /scroll-behavior:\s*auto\s*;/);
  assert.match(block, /overflow-anchor:\s*none\s*;/);
  assert.doesNotMatch(block, /(?:^|;)\s*(?:height|max-height):/);
});

test('only the allocated workbench history viewport isolates its size from the desktop shell', () => {
  const viewport = css.match(/\.app-body > \.chat-view:not\(\[data-workspace-home="true"\]\) > \.conversation-viewport--tasks\s*\{([^}]+)\}/)?.[1];
  assert.ok(viewport);
  assert.match(viewport, /contain:\s*size layout\s*;/);
  assert.doesNotMatch(viewport, /overflow|paint|strict/);
});

test('only the offscreen live reply can defer layout, retaining its last measured height', () => {
  const tail = css.match(/\.app-body \.conversation-scroll \.message--streaming\s*\{([^}]+)\}/)?.[1];
  assert.ok(tail);
  assert.match(tail, /content-visibility:\s*auto\s*;/);
  assert.match(tail, /contain-intrinsic-block-size:\s*auto \d+(?:\.\d+)?rem\s*;/);
  assert.doesNotMatch(tail, /display:\s*none|visibility:\s*hidden/);
});

test('virtual conversation margin tracks only siblings before the measured history list', () => {
  const source = readFileSync(resolve(__dirname, '../apps/desktop/src/renderer/src/components/VirtualConversation.tsx'), 'utf8');
  const siblings = source.match(/for \(const child of parent\.children\) \{([\s\S]*?)\n\s*\}/)?.[1];
  assert.ok(siblings);
  assert.match(siblings, /if \(child === list\) break;/);
  assert.match(siblings, /observer\.observe\(child\);/);
  assert.doesNotMatch(siblings, /continue;|observer\.observe\(list\.nextElementSibling/);
});

test('stream follow reads the settled bottom once inside its scheduled frame', () => {
  const source = readFileSync(resolve(__dirname, '../apps/desktop/src/renderer/src/components/ChatView.tsx'), 'utf8');
  const follow = source.match(/const follow = \(\) => \{([\s\S]*?)\n\s*\};\n\s*scrollActionsRef\.current/ )?.[1];
  assert.ok(follow);
  assert.match(follow, /requestAnimationFrame\(\(\) => \{/);
  assert.match(follow, /const bottom = Math\.max\(0, element\.scrollHeight - element\.clientHeight\);/);
  assert.equal((follow.match(/element\.scrollHeight/g) ?? []).length, 1);
});
