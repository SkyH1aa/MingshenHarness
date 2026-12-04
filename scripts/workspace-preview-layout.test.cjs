const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const test = require('node:test');

const sourceRoot = resolve(__dirname, '../apps/desktop/src/renderer/src');
const shellCss = readFileSync(resolve(sourceRoot, 'styles.css'), 'utf8');
const previewCss = readFileSync(resolve(sourceRoot, 'components/WorkspacePreviewPane.css'), 'utf8');

function rule(css, selector) {
  const marker = `${selector} {`;
  const start = css.indexOf(marker);
  assert.ok(start >= 0, `${selector} must have a declaration`);
  return css.slice(start + marker.length, css.indexOf('}', start));
}

test('inspector preview ancestors shrink their single track below intrinsic file width', () => {
  for (const selector of ['.workspace-panel', '.workspace-files', '.file-browser', '.editor-pane']) {
    const block = rule(shellCss, selector);
    assert.match(block, /grid-template-columns:\s*minmax\(0,\s*1fr\)\s*;/, selector);
    assert.match(block, /min-width:\s*0\s*;/, selector);
  }
});

test('HTML and media previews stay inside the constrained inspector track', () => {
  for (const selector of [
    '.workspace-preview',
    '.workspace-preview__body',
    '.workspace-preview__reading',
    '.workspace-preview__html',
    '.workspace-preview__html iframe',
    '.workspace-preview__media',
    '.workspace-preview__table-scroll',
  ]) {
    assert.match(rule(previewCss, selector), /min-width:\s*0\s*;/, selector);
  }
  assert.match(rule(previewCss, '.workspace-preview__html iframe'), /max-width:\s*100%\s*;/);
});

test('wide files keep local scrolling instead of truncating source or table cells', () => {
  assert.match(rule(previewCss, '.workspace-preview__body'), /overflow:\s*auto\s*;/);
  assert.match(rule(previewCss, '.workspace-preview__table-scroll'), /overflow:\s*auto\s*;/);
  assert.match(rule(previewCss, '.workspace-preview__table'), /width:\s*max-content\s*;/);
  assert.match(rule(previewCss, '.workspace-preview__media'), /overflow:\s*auto\s*;/);
});
