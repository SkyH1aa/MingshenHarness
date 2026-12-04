import assert from 'node:assert/strict';
import test from 'node:test';
import sharp from 'sharp';
import { assertOrbitBackdropLayer, compareBackdropComposites } from './workbench-orbit-persistence.mjs';

const frame = (width, height, background) => sharp({ create: { width, height, channels: 3, background } }).png().toBuffer();

test('identical real composites contain no visible motion', async () => {
  const image = await frame(40, 30, '#203040');
  const result = await compareBackdropComposites(image, image);
  assert.equal(result.pixelCount, 1_200);
  assert.equal(result.changedPixels, 0);
  assert.equal(result.maxDelta, 0);
  assert.equal(result.meanChannelDelta, 0);
});

test('visible composite changes outside foreground masks remain observable', async () => {
  const first = await frame(32, 24, '#203040');
  const second = await frame(32, 24, '#405060');
  const result = await compareBackdropComposites(first, second, [{ left: 0, top: 0, width: 8, height: 8 }]);
  assert.equal(result.pixelCount, 32 * 24 - 12 * 12);
  assert.equal(result.changedPixels, result.pixelCount);
  assert.equal(result.maxDelta, 32);
  assert.equal(result.meanChannelDelta, 32);
});

test('foreground-only changes cannot prove visible backdrop movement', async () => {
  const first = await frame(40, 30, '#203040');
  const overlay = await frame(8, 8, '#ffffff');
  const second = await sharp(first).composite([{ input: overlay, left: 10, top: 10 }]).png().toBuffer();
  const result = await compareBackdropComposites(first, second, [{ left: 10, top: 10, width: 8, height: 8 }]);
  assert.ok(result.pixelCount > 0);
  assert.equal(result.changedPixels, 0);
  assert.equal(result.maxDelta, 0);
});

test('out-of-viewport exclusions are clipped without hiding unrelated pixels', async () => {
  const first = await frame(40, 30, '#203040');
  const second = await frame(40, 30, '#405060');
  const result = await compareBackdropComposites(first, second, [
    { left: -50, top: 0, width: 2, height: 10 },
    { left: 100, top: 0, width: 5, height: 10 },
    { left: 0, top: -50, width: 10, height: 2 },
  ]);
  assert.equal(result.pixelCount, 1_200);
  assert.equal(result.changedPixels, 1_200);
});

test('sub-threshold pixel noise does not count as visible motion', async () => {
  const first = await frame(40, 30, '#203040');
  const second = await frame(40, 30, '#223242');
  const result = await compareBackdropComposites(first, second);
  assert.equal(result.changedPixels, 0);
  assert.equal(result.maxDelta, 2);
});

test('fully masked composites expose the lack of an observation region', async () => {
  const first = await frame(40, 30, '#203040');
  const second = await frame(40, 30, '#ffffff');
  const result = await compareBackdropComposites(first, second, [{ left: 0, top: 0, width: 40, height: 30 }]);
  assert.equal(result.pixelCount, 0);
  assert.equal(result.changedPixels, 0);
  assert.equal(result.meanChannelDelta, 0);
});

test('dimensions and invalid mask geometry fail loudly', async () => {
  const first = await frame(40, 30, '#203040');
  await assert.rejects(compareBackdropComposites(first, await frame(39, 30, '#203040')), /dimensions must remain stable/);
  await assert.rejects(compareBackdropComposites(first, first, [{ left: NaN, top: 0, width: 8, height: 8 }]), /geometry must be finite/);
  await assert.rejects(compareBackdropComposites(first, first, [{ left: 0, top: 0, width: -8, height: 8 }]), /dimensions cannot be negative/);
});

const layer = (index, quality) => {
  const framesPerSecond = index === 0 ? quality === 'full' ? 60 : quality === 'economy' ? 30 : 0 : quality === 'full' ? 30 : quality === 'economy' ? 24 : 0;
  const primitives = (index === 0 ? 18 : 48) / (quality === 'economy' ? 2 : 1);
  return { mode: quality === 'static' ? 'static' : 'animated', quality, budget: framesPerSecond, metrics: {
    kind: index === 0 ? 'scene' : 'particles', framesPerSecond, quality, primitives,
    vertices: primitives * (index === 0 ? quality === 'economy' ? 49 : 73 : 1),
    detail: 'standard', lastDrawDurationMs: 1.2, lastFrameIntervalMs: framesPerSecond ? 1_000 / framesPerSecond : 0,
    meanFrameIntervalMs: framesPerSecond ? 1_000 / framesPerSecond : 0,
  } };
};

test('scene and particles have independent full, economy and static budgets', () => {
  for (const index of [0, 1]) for (const quality of ['full', 'economy', 'static'])
    assert.doesNotThrow(() => assertOrbitBackdropLayer(layer(index, quality), index, 'web-threads', quality !== 'static', quality === 'economy'));
});

test('legacy low cadence cannot silently satisfy the new full target', () => {
  const old = layer(0, 'full');
  old.budget = old.metrics.framesPerSecond = 20;
  assert.throws(() => assertOrbitBackdropLayer(old, 0, 'web-threads', true), /independent layer cadence contract/);
});

test('unknown or unbounded scene geometry is rejected', () => {
  assert.throws(() => assertOrbitBackdropLayer(layer(0, 'full'), 0, 'unknown', true), /explicit geometry ceiling/);
  const oversized = layer(0, 'economy');
  oversized.metrics.primitives = 18;
  assert.throws(() => assertOrbitBackdropLayer(oversized, 0, 'web-threads', true, true), /primitive ceiling/);
  const vertices = layer(1, 'full');
  vertices.metrics.vertices = 49;
  assert.throws(() => assertOrbitBackdropLayer(vertices, 1, 'web-threads', true), /independent geometry budget/);
});

test('moving layers require actual interval and draw telemetry', () => {
  const missingInterval = layer(0, 'full');
  missingInterval.metrics.lastFrameIntervalMs = 0;
  assert.throws(() => assertOrbitBackdropLayer(missingInterval, 0, 'web-threads', true), /consecutive draw intervals/);
  const invalidDraw = layer(1, 'economy');
  invalidDraw.metrics.lastDrawDurationMs = NaN;
  assert.throws(() => assertOrbitBackdropLayer(invalidDraw, 1, 'web-threads', true, true));
});
