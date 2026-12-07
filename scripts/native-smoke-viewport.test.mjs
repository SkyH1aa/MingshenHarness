import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { captureNativeSmokeScreenshot, resizeOwnedSmokeViewport } from './native-smoke-viewport.mjs';

const url = 'file:///C:/fixture/out/renderer/index.html';
const viewport = { width: 800, height: 600, devicePixelRatio: 1.25 };
function nativeSample(overrides = {}) {
  return { pid: 123, windowId: 7, webContentsId: 9, url, requested: { width: 680, height: 500 },
    workArea: { x: 0, y: 0, width: 1707, height: 1067 }, scaleFactor: 1.25, zoomFactor: 1,
    content: { x: 450, y: 230, width: 800, height: 600 }, contentSize: [800, 600],
    layout: { x: 0, y: 0, width: 800, height: 600 }, bounds: { x: 450, y: 230, width: 800, height: 600 }, ...overrides };
}
function fixture({ samples = [nativeSample()], viewports = [viewport], inspect = () => {} } = {}) {
  let nativeIndex = 0;
  let viewportIndex = 0;
  const commands = [];
  const expressions = [];
  const renderer = {
    send: async (...args) => commands.push(args),
    evaluate: async expression => {
      if (expression === 'location.href') return url;
      if (expression === 'globalThis.__fixtureNonce') return 'fixture-nonce';
      return viewports[Math.min(viewportIndex++, viewports.length - 1)];
    },
  };
  const main = { evaluate: async expression => {
    expressions.push(expression);
    inspect(expression);
    return samples[Math.min(nativeIndex++, samples.length - 1)];
  } };
  return { main, renderer, commands, expressions,
    resize: () => resizeOwnedSmokeViewport({ main, renderer, pid: 123, nonceExpression: 'globalThis.__fixtureNonce', width: 680, height: 500 }) };
}
function png(width, height) {
  const bytes = Buffer.alloc(24);
  Buffer.from('89504e470d0a1a0a', 'hex').copy(bytes);
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes.toString('base64');
}

test('native resize verifies PID, exact URL and nonce without emulating DPR', async () => {
  const run = fixture({ inspect: expression => {
    assert.ok(expression.includes('process.pid!==123'));
    assert.ok(expression.includes('fixture-nonce'));
    assert.ok(expression.includes('window.webContents.getURL()'));
    assert.ok(expression.includes('window.contentView.getBounds()'));
    assert.ok(expression.includes('window.getContentSize()'));
  } });
  const result = await run.resize();
  assert.deepEqual(result.viewport, viewport);
  assert.deepEqual(run.commands, [['Emulation.clearDeviceMetricsOverride']]);
  assert.equal(result.stabilization.attempts, 2);
  assert.equal(result.stabilization.stableSamples, 2);
  assert.equal(run.expressions.length, 5);
  assert.equal(run.expressions.filter(expression => expression.includes('window.setContentSize')).length, 1);
  assert.ok(run.expressions[0].includes('Math.max(800,680)'));
  assert.ok(run.expressions.slice(1).every(expression => expression.includes('window.id!==7')));
});

test('native resize executes one owned mutation and revalidates the live native View', async () => {
  const native = nativeSample();
  const actions = [];
  let nonceReads = 0;
  const window = {
    id: native.windowId, isDestroyed: () => false, isFullScreen: () => false,
    isMaximized: () => false, isMinimized: () => false,
    show: () => actions.push('show'), focus: () => actions.push('focus'),
    getBounds: () => native.bounds, getContentBounds: () => native.content,
    getContentSize: () => native.contentSize, contentView: { getBounds: () => native.layout },
    setContentSize: (...size) => actions.push(['content-size', ...size]),
    setPosition: (...position) => actions.push(['position', ...position]),
    webContents: { id: native.webContentsId, getURL: () => url, getZoomFactor: () => 1,
      executeJavaScript: async expression => {
        assert.equal(expression, 'globalThis.__fixtureNonce');
        nonceReads++;
        return 'fixture-nonce';
      } },
  };
  const run = fixture();
  run.main.evaluate = async expression => JSON.parse(JSON.stringify(await runInNewContext(expression, {
    process: { pid: 123, getBuiltinModule: name => {
      assert.equal(name, 'module');
      return { createRequire: () => dependency => {
        assert.equal(dependency, 'electron');
        return { BrowserWindow: { getAllWindows: () => [window] },
          screen: { getDisplayMatching: () => ({ workArea: native.workArea, scaleFactor: native.scaleFactor }) } };
      } };
    } },
  })));
  const result = await run.resize();
  assert.equal(result.stabilization.attempts, 2);
  assert.equal(nonceReads, 5);
  assert.deepEqual(actions, ['show', 'focus', ['content-size', 800, 600], ['position', 454, 234]]);
});

test('native resize calibrates DPI-rounded content to the exact requested CSS viewport', async () => {
  const workArea = { x: 0, y: 0, width: 1707, height: 1067 };
  const actions = [];
  let size = [800, 600];
  let minimumSize = [800, 600];
  let resizeCount = 0;
  const window = {
    id: 7, isDestroyed: () => false, isFullScreen: () => false,
    isMaximized: () => false, isMinimized: () => false,
    show: () => {}, focus: () => {},
    getBounds: () => ({ x: 450, y: 230, width: size[0], height: size[1] }),
    getContentBounds: () => ({ x: 450, y: 230, width: size[0], height: size[1] }),
    getContentSize: () => [...size],
    getMinimumSize: () => [...minimumSize],
    setMinimumSize: (...value) => { actions.push(['minimum-size', ...value]); minimumSize = value; },
    contentView: { getBounds: () => ({ x: 0, y: 0, width: size[0], height: size[1] }) },
    setContentSize: (width, height) => {
      actions.push(['content-size', width, height]);
      resizeCount++;
      size = [width, height + 2];
    },
    setBounds: bounds => { actions.push(['bounds', bounds.width, bounds.height]); size = [bounds.width, bounds.height]; },
    setPosition: (...position) => actions.push(['position', ...position]),
    webContents: { id: 9, getURL: () => url, getZoomFactor: () => 1,
      executeJavaScript: async expression => {
        assert.equal(expression, 'globalThis.__fixtureNonce');
        return 'fixture-nonce';
      } },
  };
  const renderer = {
    send: async () => {},
    evaluate: async expression => {
      if (expression === 'location.href') return url;
      if (expression === 'globalThis.__fixtureNonce') return 'fixture-nonce';
      return { width: size[0], height: size[1], devicePixelRatio: 1.5 };
    },
  };
  const main = { evaluate: async expression => JSON.parse(JSON.stringify(await runInNewContext(expression, {
    process: {
      pid: 123,
      getBuiltinModule: name => {
        assert.equal(name, 'module');
        return {
          createRequire: () => dependency => {
            assert.equal(dependency, 'electron');
            return {
              BrowserWindow: { getAllWindows: () => [window] },
              screen: { getDisplayMatching: () => ({ workArea, scaleFactor: 1.5 }) },
            };
          },
        };
      },
    },
  }))) };

  const result = await resizeOwnedSmokeViewport({ main, renderer, pid: 123,
    nonceExpression: 'globalThis.__fixtureNonce', width: 800, height: 600 });

  assert.deepEqual(result.viewport, { width: 800, height: 600, devicePixelRatio: 1.5 });
  assert.deepEqual(result.targetViewport, { width: 800, height: 600 });
  assert.equal(result.corrections.length, 1);
  assert.deepEqual(result.corrections[0].requestedBounds, { x: 454, y: 234, width: 800, height: 600 });
  assert.deepEqual(result.corrections[0].minimumSizeBefore, [800, 600]);
  assert.equal(result.stabilization.stableSamples, 2);
  assert.deepEqual(actions.filter(action => action[0] === 'content-size'), [
    ['content-size', 800, 600],
  ]);
  assert.deepEqual(actions.filter(action => action[0] === 'bounds'), [['bounds', 800, 600]]);
  assert.deepEqual(actions.filter(action => action[0] === 'minimum-size'), [
    ['minimum-size', 1, 1],
    ['minimum-size', 800, 600],
  ]);
  assert.deepEqual(minimumSize, [800, 600]);
  assert.equal(resizeCount, 1);
});

test('native resize replaces its initial DPI snapshot and waits for two stable layout samples', async () => {
  const stale = nativeSample({ content: { x: 450, y: 230, width: 801, height: 600 },
    contentSize: [801, 600], layout: { x: 0, y: 0, width: 801, height: 600 } });
  const current = nativeSample();
  const run = fixture({ samples: [stale, stale, current, current, current, current, current] });
  const result = await run.resize();
  assert.equal(result.content.width, 800);
  assert.equal(result.layout.width, 800);
  assert.equal(result.stabilization.attempts, 3);
  assert.equal(result.stabilization.samples[0].aligned, false);
  assert.equal(result.stabilization.samples[0].before.content.width, 801);
  assert.equal(result.stabilization.samples[0].after.content.width, 800);
  assert.equal(run.expressions.filter(expression => expression.includes('window.setContentSize')).length, 1);
});

test('native resize separates screen-coordinate DPI rounding from strict local layout', async () => {
  const run = fixture({ samples: [nativeSample({
    content: { x: 450, y: 230, width: 801, height: 601 }, contentSize: [801, 601],
    bounds: { x: 450, y: 230, width: 802, height: 602 },
  })] });
  const result = await run.resize();
  assert.equal(result.content.width, 801);
  assert.equal(result.viewport.width, result.layout.width);
  assert.equal(result.viewport.width, 800);
  assert.equal(result.stabilization.stableSamples, 2);
});

test('native resize rejects even a persistent one-pixel local layout mismatch', async t => {
  let clock = 0;
  t.mock.method(Date, 'now', () => clock += 1000);
  const run = fixture({ samples: [nativeSample({ layout: { x: 0, y: 0, width: 801, height: 600 } })] });
  await assert.rejects(run.resize(), /Actual viewport and native local layout must match the requested CSS dimensions in two stable samples/);
});

test('native resize does not accept a matching intermediate layout during a transition', async () => {
  const alternate = nativeSample({ bounds: { x: 451, y: 230, width: 800, height: 600 } });
  const run = fixture({ samples: [nativeSample(), nativeSample(), nativeSample(), alternate, alternate, nativeSample(), nativeSample(), nativeSample(), nativeSample()] });
  const result = await run.resize();
  assert.equal(result.stabilization.attempts, 4);
  assert.deepEqual(result.stabilization.samples.map(sample => sample.stableSamples), [1, 1, 1, 2]);
});

test('native resize rejects a changed owned window or web contents while settling', async () => {
  for (const change of [{ windowId: 8 }, { webContentsId: 10 }]) {
    const run = fixture({ samples: [nativeSample(), nativeSample(change)] });
    await assert.rejects(run.resize(), /Native viewport (?:window identity|web contents) changed/);
  }
});

test('native resize preserves strict actual native screen work-area containment', async () => {
  const run = fixture({ samples: [nativeSample({ bounds: { x: 1000, y: 230, width: 800, height: 600 } })] });
  await assert.rejects(run.resize(), /Actual native window must fit the display work area/);
});

test('native resize rejects non-file or auxiliary renderer before main mutation', async () => {
  let mutations = 0;
  for (const location of ['https://example.invalid/renderer/index.html', `${url}?surface=quick-chat`]) {
    await assert.rejects(resizeOwnedSmokeViewport({
      main: { evaluate: async () => { mutations++; } },
      renderer: { send: async () => {}, evaluate: async () => location },
      pid: 123, nonceExpression: 'globalThis.__fixtureNonce', width: 800, height: 600,
    }));
  }
  assert.equal(mutations, 0);
});

test('native resize rejects missing renderer nonce', async () => {
  await assert.rejects(resizeOwnedSmokeViewport({
    main: { evaluate: async () => { throw new Error('Must not mutate'); } },
    renderer: { send: async () => {}, evaluate: async expression => expression === 'location.href' ? url : null },
    pid: 123, nonceExpression: 'globalThis.__fixtureNonce', width: 800, height: 600,
  }), /Renderer nonce is required/);
});

test('native capture maps actual DPR to CSS-coordinate PNG dimensions', async () => {
  const image = await captureNativeSmokeScreenshot({
    evaluate: async () => viewport,
    send: async (method, params) => {
      assert.equal(method, 'Page.captureScreenshot');
      assert.deepEqual(params.clip, { x: 0, y: 0, width: 800, height: 600, scale: 0.8 });
      return { data: png(800, 600) };
    },
  });
  assert.deepEqual(image.viewport, viewport);
});

test('native capture rejects device-pixel or clipped screenshot dimensions', async () => {
  await assert.rejects(captureNativeSmokeScreenshot({ evaluate: async () => viewport, send: async () => ({ data: png(1000, 750) }) }), /Screenshot width/);
});
