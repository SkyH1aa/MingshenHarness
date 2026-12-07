import assert from 'node:assert/strict';
import test from 'node:test';
import { createContext, runInContext } from 'node:vm';
import { pointerClick, waitForWebSocketOpen } from './desktop-smoke-fixture.mjs';

class FakeSocket extends EventTarget {
  constructor(readyState = 0) {
    super();
    this.readyState = readyState;
    this.closeCalls = 0;
    this.closeError = null;
    this.listeners = new Map();
  }

  addEventListener(type, listener, options) {
    const entries = this.listeners.get(type) ?? new Set();
    entries.add(listener);
    this.listeners.set(type, entries);
    super.addEventListener(type, listener, options);
  }

  removeEventListener(type, listener, options) {
    this.listeners.get(type)?.delete(listener);
    super.removeEventListener(type, listener, options);
  }

  emit(type) {
    this.dispatchEvent(new Event(type));
  }

  close() {
    this.closeCalls += 1;
    if (this.closeError) throw this.closeError;
    this.readyState = 3;
    this.emit('close');
  }

  listenerCount() {
    return [...this.listeners.values()].reduce((sum, entries) => sum + entries.size, 0);
  }
}

function fakeClock(t) {
  let now = 0;
  let sequence = 0;
  const scheduled = [];
  const cleared = [];
  const pending = new Map();
  t.mock.method(globalThis, 'setTimeout', (callback, delay, ...args) => {
    const timer = { id: ++sequence, at: now + delay, callback: () => callback(...args) };
    scheduled.push(timer);
    pending.set(timer.id, timer);
    return timer;
  });
  t.mock.method(globalThis, 'clearTimeout', (timer) => {
    cleared.push(timer);
    pending.delete(timer?.id);
  });
  return {
    scheduled, cleared, pending,
    advance(ms) {
      const target = now + ms;
      while (true) {
        const timer = [...pending.values()].sort((left, right) => left.at - right.at)[0];
        if (!timer || timer.at > target) break;
        pending.delete(timer.id);
        now = timer.at;
        timer.callback();
      }
      now = target;
    },
  };
}

function assertClean(socket, clock) {
  assert.equal(socket.listenerCount(), 0, 'handshake listeners must be removed');
  assert.equal(clock.pending.size, 0, 'handshake deadline must be cleared');
  assert.equal(clock.cleared.length, 1, 'handshake must settle only once');
}

test('WebSocket handshake resolves on open and removes its listeners and deadline', async (t) => {
  const clock = fakeClock(t);
  const socket = new FakeSocket();
  const opened = waitForWebSocketOpen(socket, 'renderer');
  assert.equal(socket.listenerCount(), 3);
  assert.equal(clock.scheduled.length, 1);
  assert.equal(clock.scheduled[0].at, 10_000);
  socket.readyState = 1;
  socket.emit('open');
  assert.equal(await opened, undefined);
  assert.equal(socket.closeCalls, 0);
  assertClean(socket, clock);
});

test('an already-open WebSocket resolves without closing the connection', async (t) => {
  const clock = fakeClock(t);
  const socket = new FakeSocket(1);
  await waitForWebSocketOpen(socket, 'main');
  assert.equal(socket.closeCalls, 0);
  assertClean(socket, clock);
});

for (const [state, name] of [[2, 'closing'], [3, 'closed']]) {
  test(`an already-${name} WebSocket rejects and closes exactly once`, async (t) => {
    const clock = fakeClock(t);
    const socket = new FakeSocket(state);
    await assert.rejects(waitForWebSocketOpen(socket, 'main'), /main.*closed before open/);
    assert.equal(socket.closeCalls, 1);
    assertClean(socket, clock);
  });
}

test('a close event before open rejects without recursive close handling', async (t) => {
  const clock = fakeClock(t);
  const socket = new FakeSocket();
  const opened = waitForWebSocketOpen(socket, 'renderer');
  const rejected = assert.rejects(opened, /renderer.*closed before open/);
  socket.readyState = 3;
  socket.emit('close');
  await rejected;
  assert.equal(socket.closeCalls, 1);
  assertClean(socket, clock);
});

test('an error before open rejects and closes exactly once', async (t) => {
  const clock = fakeClock(t);
  const socket = new FakeSocket();
  const opened = waitForWebSocketOpen(socket, 'main');
  const rejected = assert.rejects(opened, /main.*failed before open/);
  socket.emit('error');
  await rejected;
  assert.equal(socket.closeCalls, 1);
  assertClean(socket, clock);
});

test('the default handshake deadline rejects at ten seconds, not before', async (t) => {
  const clock = fakeClock(t);
  const socket = new FakeSocket();
  const opened = waitForWebSocketOpen(socket, 'renderer');
  let settled = false;
  void opened.then(() => { settled = true; }, () => { settled = true; });
  const rejected = assert.rejects(opened, /renderer.*handshake timed out after 10000ms/);
  clock.advance(9_999);
  await Promise.resolve();
  assert.equal(settled, false);
  assert.equal(socket.closeCalls, 0);
  clock.advance(1);
  await rejected;
  assert.equal(settled, true);
  assert.equal(socket.closeCalls, 1);
  assertClean(socket, clock);
});

test('a custom positive finite deadline is respected without rounding', async (t) => {
  const clock = fakeClock(t);
  const socket = new FakeSocket();
  const opened = waitForWebSocketOpen(socket, 'custom', 12.5);
  const rejected = assert.rejects(opened, /custom.*timed out after 12\.5ms/);
  clock.advance(12);
  assert.equal(socket.closeCalls, 0);
  assert.equal(clock.pending.size, 1);
  clock.advance(0.5);
  await rejected;
  assert.equal(socket.closeCalls, 1);
  assertClean(socket, clock);
});

test('late events and a retained deadline callback cannot change a failed handshake', async (t) => {
  const clock = fakeClock(t);
  const socket = new FakeSocket();
  const opened = waitForWebSocketOpen(socket, 'main');
  const handlers = [...socket.listeners.values()].flatMap((entries) => [...entries]);
  const rejected = assert.rejects(opened, /main.*failed before open/);
  socket.emit('error');
  await rejected;
  for (const handler of handlers) handler(new Event('open'));
  clock.scheduled[0].callback();
  socket.emit('open');
  socket.emit('error');
  socket.emit('close');
  assert.equal(socket.closeCalls, 1);
  assertClean(socket, clock);
});

test('post-success errors, closes and a stale deadline never close the accepted socket', async (t) => {
  const clock = fakeClock(t);
  const socket = new FakeSocket();
  const opened = waitForWebSocketOpen(socket, 'renderer');
  const handlers = [...socket.listeners.values()].flatMap((entries) => [...entries]);
  socket.readyState = 1;
  socket.emit('open');
  await opened;
  for (const handler of handlers) handler(new Event('error'));
  clock.scheduled[0].callback();
  socket.emit('error');
  socket.emit('close');
  clock.advance(20_000);
  assert.equal(socket.closeCalls, 0);
  assertClean(socket, clock);
});

test('settlement removes only handshake listeners, preserving existing socket observers', async (t) => {
  const clock = fakeClock(t);
  const socket = new FakeSocket();
  const events = [];
  for (const type of ['open', 'error', 'close']) {
    socket.addEventListener(type, () => { events.push(type); });
  }
  const opened = waitForWebSocketOpen(socket, 'main');
  assert.equal(socket.listenerCount(), 6);
  socket.readyState = 1;
  socket.emit('open');
  await opened;
  assert.equal(socket.listenerCount(), 3);
  assert.equal(clock.pending.size, 0);
  socket.emit('error');
  socket.emit('close');
  assert.deepEqual(events, ['open', 'error', 'close']);
  assert.equal(socket.closeCalls, 0);
});

test('a close failure preserves the handshake failure as the first aggregate cause', async (t) => {
  const clock = fakeClock(t);
  const socket = new FakeSocket();
  const closeError = new Error('synthetic close failure');
  socket.closeError = closeError;
  const opened = waitForWebSocketOpen(socket, 'main');
  const rejected = assert.rejects(opened, (error) => {
    assert.ok(error instanceof AggregateError);
    assert.equal(error.errors.length, 2);
    assert.match(error.errors[0].message, /main.*failed before open/);
    assert.equal(error.errors[1], closeError);
    return true;
  });
  socket.emit('error');
  await rejected;
  assert.equal(socket.closeCalls, 1);
  assertClean(socket, clock);
});

for (const timeout of [0, -1, Number.NaN, Infinity, -Infinity, '10', null, true]) {
  test(`invalid handshake timeout ${String(timeout)} fails before touching the socket`, (t) => {
    const clock = fakeClock(t);
    const socket = new FakeSocket();
    assert.throws(() => waitForWebSocketOpen(socket, 'main', timeout), /positive and finite/);
    assert.equal(socket.listenerCount(), 0);
    assert.equal(socket.closeCalls, 0);
    assert.equal(clock.scheduled.length, 0);
    assert.equal(clock.cleared.length, 0);
  });
}

function pointerFixture(t, options = {}) {
  let now = 0;
  let cleanupCalls = 0;
  const events = [];
  const rect = { left: 10, top: 20, width: 40, height: 30 };
  const original = {
    isConnected: true, disabled: false,
    getClientRects: () => [rect],
    getBoundingClientRect: () => ({ ...rect }),
    scrollIntoView() { if (options.scrollError) throw options.scrollError; },
    contains: (element) => element === original,
  };
  let candidate = original;
  const context = createContext({ document: {
    querySelector: () => candidate,
    visibilityState: 'hidden',
    hasFocus: () => false,
    elementFromPoint: (x, y) => !options.blocked && x >= rect.left && x <= rect.left + rect.width &&
      y >= rect.top && y <= rect.top + rect.height ? candidate : null,
  } });
  t.mock.method(Date, 'now', () => now);
  t.mock.method(globalThis, 'setTimeout', (callback, delay) => {
    now += delay;
    queueMicrotask(callback);
    return 1;
  });
  const fixture = {
    events, rect, original,
    now: () => now,
    advance: (ms) => { now += ms; },
    setVisibility: (value) => { context.document.visibilityState = value; },
    setFocus: (value) => { context.document.hasFocus = () => value; },
    cleanupCalls: () => cleanupCalls,
    pins: () => Object.keys(context).filter((key) => key.startsWith('__desktopSmokePointer_')),
    replace: () => { candidate = { ...original }; },
    renderer: {
      async evaluate(expression) {
        if (expression.startsWith('delete globalThis[')) {
          cleanupCalls++;
          if (options.cleanupError) throw options.cleanupError;
        }
        const result = runInContext(expression, context);
        options.onEvaluate?.(expression, fixture);
        return result;
      },
      async send(method, params) {
        assert.equal(method, 'Input.dispatchMouseEvent');
        events.push({ ...params });
        options.onSend?.(params, fixture);
      },
    },
  };
  return fixture;
}

const pointerTarget = 'document.querySelector("button")';
const pressEvents = (fixture) => fixture.events.filter((event) => event.type === 'mousePressed');

test('pointer geometry can settle while hidden without rAF and emits exactly one press/release pair', async (t) => {
  const fixture = pointerFixture(t);
  await pointerClick(fixture.renderer, pointerTarget);
  assert.deepEqual(fixture.events.map((event) => event.type), ['mouseMoved', 'mousePressed', 'mouseReleased']);
  assert.ok(fixture.events.every((event) => event.x === 30 && event.y === 35));
  assert.equal(fixture.now(), 80);
  assert.equal(fixture.cleanupCalls(), 1);
  assert.deepEqual(fixture.pins(), []);
});

test('a hover-induced layout move is repointed only before the single actual press', async (t) => {
  let moved = false;
  const fixture = pointerFixture(t, { onSend(event, state) {
    if (event.type === 'mouseMoved' && !moved) { moved = true; state.rect.left = 90; }
  } });
  await pointerClick(fixture.renderer, pointerTarget);
  assert.deepEqual(fixture.events.map((event) => event.type), ['mouseMoved', 'mouseMoved', 'mousePressed', 'mouseReleased']);
  assert.equal(fixture.events[0].x, 30);
  assert.ok(fixture.events.slice(1).every((event) => event.x === 110 && event.y === 35));
  assert.deepEqual(fixture.pins(), []);
});

test('a native visibility transition receives bounded settle grace and rechecks the moved target', async (t) => {
  let transitioned = false;
  const fixture = pointerFixture(t, { onSend(event, state) {
    if (event.type !== 'mouseMoved' || transitioned) return;
    transitioned = true;
    state.rect.top += 4;
    state.setVisibility('visible');
  } });
  await pointerClick(fixture.renderer, pointerTarget);
  assert.equal(pressEvents(fixture).length, 1);
  assert.equal(fixture.events.filter((event) => event.type === 'mouseReleased').length, 1);
  assert.deepEqual(fixture.events.slice(-2).map((event) => [event.x, event.y]), [[30, 39], [30, 39]]);
  assert.deepEqual(fixture.pins(), []);
});

for (const mode of ['blocked', 'replaced', 'disabled', 'disconnected']) {
  test(`an ${mode} target never receives a press and the original 2000ms deadline is retained`, async (t) => {
    const fixture = pointerFixture(t, { blocked: mode === 'blocked', onSend(event, state) {
      if (event.type !== 'mouseMoved') return;
      if (mode === 'replaced') state.replace();
      if (mode === 'disabled') state.original.disabled = true;
      if (mode === 'disconnected') state.original.isConnected = false;
    } });
    await assert.rejects(pointerClick(fixture.renderer, pointerTarget), /did not settle within 2000ms/);
    assert.equal(pressEvents(fixture).length, 0);
    assert.equal(fixture.events.filter((event) => event.type === 'mouseReleased').length, 0);
    assert.equal(fixture.now(), 2000);
    assert.deepEqual(fixture.pins(), []);
  });
}

test('a final stable sample at the deadline still completes the verified pointer click', async (t) => {
  const fixture = pointerFixture(t, { onSend(event, state) {
    if (event.type === 'mouseMoved') state.advance(1920);
  } });
  await pointerClick(fixture.renderer, pointerTarget);
  assert.equal(fixture.now(), 2000);
  assert.equal(pressEvents(fixture).length, 1);
  assert.equal(fixture.events.filter((event) => event.type === 'mouseReleased').length, 1);
  assert.deepEqual(fixture.pins(), []);
});

test('a press transport failure is not retried and still removes the pinned target', async (t) => {
  const failure = new Error('synthetic press transport failure');
  const fixture = pointerFixture(t, { onSend(event) { if (event.type === 'mousePressed') throw failure; } });
  await assert.rejects(pointerClick(fixture.renderer, pointerTarget), (error) => error === failure);
  assert.equal(pressEvents(fixture).length, 1);
  assert.equal(fixture.events.filter((event) => event.type === 'mouseReleased').length, 0);
  assert.deepEqual(fixture.pins(), []);
});

test('scroll initialization failures still remove the pinned target', async (t) => {
  const failure = new Error('synthetic scroll failure');
  const fixture = pointerFixture(t, { scrollError: failure });
  await assert.rejects(pointerClick(fixture.renderer, pointerTarget), (error) => error === failure);
  assert.deepEqual(fixture.events, []);
  assert.equal(fixture.cleanupCalls(), 1);
  assert.deepEqual(fixture.pins(), []);
});

test('a cleanup failure retains the original pointer failure as the first aggregate cause', async (t) => {
  const failure = new Error('synthetic scroll failure');
  const cleanup = new Error('synthetic cleanup failure');
  const fixture = pointerFixture(t, { scrollError: failure, cleanupError: cleanup });
  await assert.rejects(pointerClick(fixture.renderer, pointerTarget), (error) => {
    assert.ok(error instanceof AggregateError);
    assert.deepEqual(error.errors, [failure, cleanup]);
    return true;
  });
  assert.equal(fixture.cleanupCalls(), 1);
});

test('a cleanup failure after a successful click remains visible without retrying input', async (t) => {
  const cleanup = new Error('synthetic cleanup failure');
  const fixture = pointerFixture(t, { cleanupError: cleanup });
  await assert.rejects(pointerClick(fixture.renderer, pointerTarget), (error) => error === cleanup);
  assert.equal(pressEvents(fixture).length, 1);
  assert.equal(fixture.events.filter((event) => event.type === 'mouseReleased').length, 1);
});
