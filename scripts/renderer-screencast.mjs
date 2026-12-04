import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

const MAX_FRAMES = 180;
const MAX_DURATION_MS = 30_000;
const MIN_FRAME_INTERVAL_MS = 125;
const WIDTH = 960;
const HEIGHT = 600;

export async function startRendererScreencast(client, { directory, name, isVerified }) {
  assert.match(name, /^[A-Za-z0-9][A-Za-z0-9_-]*$/, "Invalid recording name");
  assert.equal(typeof isVerified, "function", "A renderer ownership verifier is required");
  const verified = () => {
    assert.equal(isVerified(), true, "Refusing a screencast command or frame from an unverified renderer");
  };
  verified();
  const root = resolve(directory);
  const frameDirectoryName = `${name}-frames`;
  const frameDirectory = join(root, frameDirectoryName);
  const manifestPath = join(root, `${name}-recording.json`);
  const webpPath = join(root, `${name}.webp`);
  const playbackPath = join(root, `${name}-player.html`);
  await mkdir(frameDirectory, { recursive: true });
  const frames = [];
  const marks = [];
  const errors = [];
  const pending = new Set();
  const startedAt = new Date().toISOString();
  const started = performance.now();
  let receivedFrames = 0;
  let lastAcceptedAt = -Infinity;
  let stopping = false;
  let stopPromise;
  let timeout;
  let unsubscribe;
  let truncated = false;
  let streamStarted = false;

  const errorText = (error) => String(error?.stack || error);
  const fail = (error) => { errors.push(errorText(error)); };
  const track = (promise) => {
    const task = Promise.resolve(promise).catch(fail).finally(() => pending.delete(task));
    pending.add(task);
    return task;
  };
  const reachLimit = (reason) => {
    if (!truncated) { truncated = true; fail(new Error(reason)); }
    void stop();
  };

  function receiveFrame(event) {
    try {
      verified();
      receivedFrames += 1;
      track(client.send("Page.screencastFrameAck", { sessionId: event.sessionId }));
      if (stopping) return;
      const elapsedMs = performance.now() - started;
      if (elapsedMs >= MAX_DURATION_MS) { reachLimit("Recording reached its predeclared 30-second limit"); return; }
      if (elapsedMs - lastAcceptedAt < MIN_FRAME_INTERVAL_MS) return;
      if (frames.length >= MAX_FRAMES) { reachLimit("Recording reached its predeclared 180-frame limit"); return; }
      const index = frames.length;
      const file = `frame-${String(index).padStart(4, "0")}.jpg`;
      const sourceTimestamp = Number.isFinite(event.metadata?.timestamp) ? event.metadata.timestamp : null;
      const frame = { index, file, elapsedMs, sourceTimestamp, metadata: event.metadata ?? null };
      frames.push(frame);
      lastAcceptedAt = elapsedMs;
      track(writeFile(join(frameDirectory, file), Buffer.from(event.data, "base64")));
    } catch (error) {
      fail(error);
      // Ownership loss must not send even an acknowledgement to an unverified page.
      void stop();
    }
  }

  async function stop() {
    if (stopPromise) return stopPromise;
    stopping = true;
    const stoppedElapsedMs = performance.now() - started;
    const stoppedAt = new Date().toISOString();
    clearTimeout(timeout);
    stopPromise = Promise.resolve().then(async () => {
      try {
        verified();
        if (streamStarted) await client.send("Page.stopScreencast");
      } catch (error) { fail(error); }
      try { unsubscribe?.(); } catch (error) { fail(error); }
      while (pending.size) await Promise.all([...pending]);
      if (frames.length < 2) fail(new Error("A recording requires at least two accepted real screencast frames"));
      const delays = frames.map((frame, index) => {
        const next = frames[index + 1];
        const sourceDifference = next && frame.sourceTimestamp !== null && next.sourceTimestamp !== null
          ? (next.sourceTimestamp - frame.sourceTimestamp) * 1000 : NaN;
        const measured = Number.isFinite(sourceDifference) && sourceDifference > 0
          ? sourceDifference : (next?.elapsedMs ?? stoppedElapsedMs) - frame.elapsedMs;
        return Math.max(20, Math.min(65_535, Math.round(measured)));
      });
      let encoded = null;
      if (frames.length >= 2) {
        try {
          const { default: sharp } = await import("sharp");
          const normalized = [];
          for (const frame of frames) {
            normalized.push(await sharp(join(frameDirectory, frame.file)).resize(WIDTH, HEIGHT, {
              fit: "contain", background: "#16181c",
            }).png().toBuffer());
          }
          await sharp(normalized, { join: { animated: true } }).webp({
            delay: delays, loop: 0, quality: 70, effort: 1,
          }).toFile(webpPath);
          const metadata = await sharp(webpPath, { animated: true }).metadata();
          assert.ok(metadata.pages >= 2, "Encoded WebP did not contain multiple real frames");
          assert.equal(metadata.delay?.length, metadata.pages, "Encoded WebP is missing frame durations");
          encoded = { path: webpPath, format: "animated-webp", pages: metadata.pages,
            width: metadata.width, frameHeight: metadata.pageHeight,
            durationMs: metadata.delay.reduce((sum, value) => sum + value, 0), delays: metadata.delay };
        } catch (error) { fail(error); }
      }
      const durationMs = Math.round(stoppedElapsedMs);
      const playerFrames = frames.map((frame) => ({
        src: `${frameDirectoryName}/${frame.file}`, elapsedMs: frame.elapsedMs,
      }));
      const playerData = JSON.stringify({ frames: playerFrames, durationMs }).replaceAll("<", "\\u003c");
      const html = `<!doctype html><html lang="en"><meta charset="utf-8"><title>${name}</title>
<style>body{margin:0;background:#16181c;color:#eee;font:14px system-ui}main{max-width:960px;margin:auto}img{display:block;width:100%;aspect-ratio:8/5;object-fit:contain}footer{display:flex;gap:12px;align-items:center;padding:12px}input{flex:1}button{padding:6px 12px}</style>
<main><img id="frame" alt="Renderer recording frame"><footer><button id="play">Play</button><input id="seek" type="range" min="0" step="1" value="0" aria-label="Recording position"><output id="time"></output></footer></main>
<script>const data=${playerData};const image=document.getElementById('frame'),seek=document.getElementById('seek'),play=document.getElementById('play'),time=document.getElementById('time');let at=0,origin=0,playing=false,raf;seek.max=data.durationMs;function draw(){let chosen=data.frames[0];for(const frame of data.frames){if(frame.elapsedMs>at)break;chosen=frame}if(chosen&&image.getAttribute('src')!==chosen.src)image.src=chosen.src;seek.value=at;time.textContent=(at/1000).toFixed(1)+' / '+(data.durationMs/1000).toFixed(1)+' s'}function tick(now){if(!playing)return;at=Math.min(data.durationMs,now-origin);draw();if(at===data.durationMs){playing=false;play.textContent='Play';return}raf=requestAnimationFrame(tick)}play.onclick=()=>{playing=!playing;if(playing){if(at>=data.durationMs)at=0;origin=performance.now()-at;play.textContent='Pause';raf=requestAnimationFrame(tick)}else{cancelAnimationFrame(raf);play.textContent='Play'}};seek.oninput=()=>{at=Number(seek.value);origin=performance.now()-at;draw()};draw();</script></html>`;
      try { await writeFile(playbackPath, html); } catch (error) { fail(error); }
      const result = {
        success: !errors.length && !truncated && Boolean(encoded), name,
        format: encoded ? "animated-webp" : "timestamped-jpeg-sequence",
        scope: "Only CDP Page.screencastFrame pixels from the ownership-verified renderer; no operating-system desktop capture",
        startedAt, stoppedAt, encodingCompletedAt: new Date().toISOString(),
        durationMs, frames: frames.length, receivedFrames,
        limits: { maxDurationMs: MAX_DURATION_MS, maxFrames: MAX_FRAMES, minAcceptedFrameIntervalMs: MIN_FRAME_INTERVAL_MS },
        truncated, errors, marks, encoded, manifestPath, playbackPath, frameDirectory,
      };
      await writeFile(manifestPath, JSON.stringify({ ...result, frameManifest: frames, requestedFrameDelaysMs: delays }, null, 2));
      return result;
    });
    return stopPromise;
  }

  unsubscribe = client.onEvent("Page.screencastFrame", receiveFrame);
  assert.equal(typeof unsubscribe, "function", "The CDP event subscription must provide an unsubscribe function");
  try {
    verified();
    streamStarted = true;
    await client.send("Page.startScreencast", { format: "jpeg", quality: 70, maxWidth: WIDTH, maxHeight: HEIGHT, everyNthFrame: 1 });
    assert.equal(stopping, false, "Renderer recording stopped before the start command completed");
    timeout = setTimeout(() => reachLimit("Recording reached its predeclared 30-second limit"), MAX_DURATION_MS);
    timeout.unref();
  } catch (error) {
    fail(error);
    const result = await stop();
    const failure = new Error(`Could not start renderer screencast: ${errorText(error)}`);
    failure.recordingResult = result;
    throw failure;
  }
  return {
    mark(label) {
      verified();
      assert.equal(stopping, false, "Cannot mark a stopped recording");
      marks.push({ label: String(label), elapsedMs: performance.now() - started });
    },
    stop,
  };
}
