import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { createOwnedWindowPresentation } from './owned-window-presentation.mjs';

const ownedPid = 48139;
const ownedUrl = 'file:///synthetic/desktop/out/renderer/index.html';
const ownedNonce = 'synthetic-owned-window-nonce';

function fixture(overrides = {}) {
  const state = {
    pid: ownedPid,
    rendererUrl: ownedUrl,
    windowUrl: ownedUrl,
    nonce: ownedNonce,
    windowId: 7,
    destroyed: false,
    alwaysOnTop: false,
    visible: false,
    minimized: true,
    focused: false,
    showError: null,
    verifyError: null,
    ...overrides,
  };
  const mutations = [];
  const expressions = [];
  let verifies = 0;
  const window = {
    get id() { return state.windowId; },
    isDestroyed: () => state.destroyed,
    isAlwaysOnTop: () => state.alwaysOnTop,
    isVisible: () => state.visible,
    isMinimized: () => state.minimized,
    isFocused: () => state.focused,
    getBounds: () => ({ x: 25, y: 30, width: 800, height: 600 }),
    setAlwaysOnTop(value, level) {
      mutations.push({ method: 'setAlwaysOnTop', value, level });
      state.alwaysOnTop = value;
    },
    restore() { mutations.push({ method: 'restore' }); state.minimized = false; },
    show() {
      mutations.push({ method: 'show' });
      if (state.showError) throw state.showError;
      state.visible = true;
    },
    focus() { mutations.push({ method: 'focus' }); state.focused = true; },
    webContents: {
      getURL: () => state.windowUrl,
      async executeJavaScript(expression) {
        return runInNewContext(expression, { globalThis: { __fixtureNonce: state.nonce } });
      },
    },
  };
  const windows = [window];
  const fakeProcess = {
    get pid() { return state.pid; },
    getBuiltinModule(name) {
      assert.equal(name, 'module');
      return {
        createRequire(base) {
          assert.equal(base, '/synthetic/desktop/package.json');
          return (specifier) => {
            assert.equal(specifier, 'electron');
            return { BrowserWindow: { getAllWindows: () => windows } };
          };
        },
      };
    },
  };
  const presentation = createOwnedWindowPresentation({
    enabled: true,
    getMain: () => ({
      async evaluate(expression) {
        expressions.push(expression);
        return runInNewContext(expression, { process: fakeProcess });
      },
    }),
    getRenderer: () => ({
      async evaluate(expression) {
        assert.equal(expression, 'location.href');
        return state.rendererUrl;
      },
    }),
    getPid: () => ownedPid,
    requireBase: JSON.stringify('/synthetic/desktop/package.json'),
    nonceExpression: () => `globalThis.__fixtureNonce===${JSON.stringify(ownedNonce)}`,
    async verify() {
      verifies += 1;
      if (state.verifyError) throw state.verifyError;
    },
  });
  return { presentation, state, mutations, expressions, windows, window, verifies: () => verifies };
}

test('disabled presentation performs no verification, inspection or window mutation', async () => {
  const unexpected = () => { throw new Error('Disabled presentation must not access the application'); };
  const presentation = createOwnedWindowPresentation({
    enabled: false,
    getMain: unexpected,
    getRenderer: unexpected,
    getPid: unexpected,
    verify: unexpected,
    requireBase: 'unused',
    nonceExpression: unexpected,
  });
  await presentation.apply();
  await presentation.restore();
  assert.equal(presentation.receipt.enabled, false);
  assert.equal(presentation.receipt.original, null);
  assert.deepEqual(presentation.receipt.actions, []);
});

for (const originalAlwaysOnTop of [false, true]) {
  test(`owned presentation restores original always-on-top ${originalAlwaysOnTop}`, async () => {
    const { presentation, state, mutations, verifies } = fixture({ alwaysOnTop: originalAlwaysOnTop });
    await presentation.apply();
    assert.equal(verifies(), 2);
    assert.equal(presentation.receipt.original.alwaysOnTop, originalAlwaysOnTop);
    assert.equal(presentation.receipt.original.visible, false);
    assert.equal(presentation.receipt.original.minimized, true);
    assert.equal(presentation.receipt.original.windowId, 7);
    assert.equal(state.alwaysOnTop, true);
    assert.equal(state.visible, true);
    assert.equal(state.minimized, false);
    assert.equal(state.focused, true);
    assert.deepEqual(mutations.map((entry) => entry.method), ['setAlwaysOnTop', 'restore', 'show', 'focus']);
    assert.deepEqual(mutations[0], { method: 'setAlwaysOnTop', value: true, level: 'floating' });
    await presentation.restore();
    assert.equal(verifies(), 3);
    assert.equal(state.alwaysOnTop, originalAlwaysOnTop);
    assert.deepEqual(mutations.at(-1), { method: 'setAlwaysOnTop', value: originalAlwaysOnTop, level: undefined });
    assert.deepEqual(presentation.receipt.actions.map((entry) => entry.action), ['isolate', 'restore']);
    assert.equal(presentation.receipt.actions.at(-1).alwaysOnTop, originalAlwaysOnTop);
    await assert.rejects(presentation.apply(), /must only be initialized once/);
  });
}

test('wrong main PID is rejected before mutating a window', async () => {
  const { presentation, mutations } = fixture({ pid: ownedPid + 1 });
  await assert.rejects(presentation.apply(), /Owned presentation PID changed/);
  await presentation.restore();
  assert.equal(presentation.receipt.original, null);
  assert.deepEqual(mutations, []);
});

for (const rendererUrl of ['https://example.invalid/renderer/index.html', 'file:///synthetic/other.html']) {
  test(`unexpected renderer URL is rejected: ${rendererUrl}`, async () => {
    const { presentation, mutations, expressions } = fixture({ rendererUrl });
    await assert.rejects(presentation.apply(), /verified file renderer|Unexpected owned presentation renderer/);
    assert.equal(expressions.length, 0);
    assert.deepEqual(mutations, []);
  });
}

test('the main-process window must have the exact verified renderer URL', async () => {
  const { presentation, mutations } = fixture({ windowUrl: 'file:///other/renderer/index.html' });
  await assert.rejects(presentation.apply(), /requires one exact renderer URL/);
  assert.deepEqual(mutations, []);
});

test('duplicate exact renderer windows are rejected rather than choosing one', async () => {
  const { presentation, mutations, windows, window } = fixture();
  windows.push(window);
  await assert.rejects(presentation.apply(), /requires one exact renderer URL/);
  assert.deepEqual(mutations, []);
});

test('wrong nonce is rejected inside the selected main-process window before mutation', async () => {
  const { presentation, mutations } = fixture({ nonce: 'foreign-nonce' });
  await assert.rejects(presentation.apply(), /Owned presentation nonce changed/);
  assert.equal(presentation.receipt.original, null);
  assert.deepEqual(mutations, []);
});

test('failed outer ownership verification prevents all inspection and mutation', async () => {
  const error = new Error('Synthetic profile ownership changed');
  const { presentation, mutations, expressions } = fixture({ verifyError: error });
  await assert.rejects(presentation.apply(), error);
  assert.deepEqual(expressions, []);
  assert.deepEqual(mutations, []);
});

test('a partial show failure retains the original state for the caller finally restore', async () => {
  const showError = new Error('Synthetic native show failed');
  const { presentation, state, mutations } = fixture({ showError });
  await assert.rejects(presentation.apply(), showError);
  assert.equal(state.alwaysOnTop, true);
  assert.equal(presentation.receipt.original.alwaysOnTop, false);
  assert.deepEqual(presentation.receipt.actions, []);
  await presentation.restore();
  assert.equal(state.alwaysOnTop, false);
  assert.deepEqual(mutations.map((entry) => entry.method), ['setAlwaysOnTop', 'restore', 'show', 'setAlwaysOnTop']);
  assert.deepEqual(presentation.receipt.actions.map((entry) => entry.action), ['restore']);
});

test('restore refuses a replacement window identity without touching its AOT state', async () => {
  const { presentation, state, mutations } = fixture();
  await presentation.apply();
  state.windowId += 1;
  const before = mutations.length;
  await assert.rejects(presentation.restore(), /Owned presentation window identity changed/);
  assert.equal(mutations.length, before);
  assert.equal(state.alwaysOnTop, true);
});

test('restore rechecks nonce and refuses a foreign renderer without mutation', async () => {
  const { presentation, state, mutations } = fixture();
  await presentation.apply();
  state.nonce = 'foreign-after-apply';
  const before = mutations.length;
  await assert.rejects(presentation.restore(), /Owned presentation nonce changed/);
  assert.equal(mutations.length, before);
});
