type FrameClient = {
  callback: (timestamp: number, elapsedMs: number) => void;
  rate: number;
  interval: number;
  dueAt: number;
  lastPaintAt: number | undefined;
};
type FrameClock = ReturnType<typeof createFrameClock>;
const clocks = new WeakMap<Window, FrameClock>();

function createFrameClock(host: Window) {
  const clients: FrameClient[] = [];
  let frame: number | undefined;
  let active = 0;
  const schedule = () => {
    if (active && frame === undefined) frame = host.requestAnimationFrame(tick);
  };
  function tick(timestamp: number) {
    frame = undefined;
    for (let index = 0; index < clients.length; index++) {
      const client = clients[index];
      if (!client?.rate || timestamp + 0.5 < client.dueAt) continue;
      const elapsed =
        client.lastPaintAt === undefined ? client.interval : timestamp - client.lastPaintAt;
      const late = timestamp - client.dueAt;
      // Retain sub-frame phase (24 Hz on 60 Hz), but never replay missed frames.
      client.dueAt =
        late >= client.interval ? timestamp + client.interval : client.dueAt + client.interval;
      client.lastPaintAt = timestamp;
      client.callback(timestamp, Math.max(0, elapsed));
    }
    schedule();
  }
  return {
    subscribe(callback: FrameClient["callback"]) {
      const client: FrameClient = {
        callback,
        rate: 0,
        interval: 0,
        dueAt: 0,
        lastPaintAt: undefined,
      };
      clients.push(client);
      let disposed = false;
      const setRate = (rate: number) => {
        if (disposed || client.rate === rate) return;
        if (client.rate) active--;
        client.rate = Math.max(0, Math.min(60, rate));
        client.interval = rate > 0 ? 1000 / client.rate : 0;
        const now = performance.now();
        client.lastPaintAt = client.rate ? now : undefined;
        client.dueAt = now + client.interval;
        if (client.rate) active++;
        if (!active && frame !== undefined) {
          host.cancelAnimationFrame(frame);
          frame = undefined;
        }
        schedule();
      };
      return {
        setRate,
        dispose() {
          if (disposed) return;
          setRate(0);
          disposed = true;
          clients.splice(clients.indexOf(client), 1);
        },
      };
    },
  };
}

// Both canvases share the display clock; no timer, catch-up loop, or frame objects.
export function subscribeOrbitFrames(callback: FrameClient["callback"]) {
  let clock = clocks.get(window);
  if (!clock) {
    clock = createFrameClock(window);
    clocks.set(window, clock);
  }
  return clock.subscribe(callback);
}

export function createOrbitRenderPressure() {
  let reduced = false;
  let pressure = 0;
  let healthy = 0;
  return {
    reset() {
      reduced = false;
      pressure = 0;
      healthy = 0;
    },
    sample(elapsedMs: number, drawMs: number, targetRate: number) {
      const interval = 1000 / targetRate;
      if (elapsedMs > interval * 1.8 || drawMs > interval * 0.24) {
        pressure++;
        healthy = 0;
      } else {
        pressure = Math.max(0, pressure - 1);
        healthy++;
      }
      if (pressure >= 3) reduced = true;
      else if (healthy >= 90) reduced = false;
      return reduced;
    },
  };
}
