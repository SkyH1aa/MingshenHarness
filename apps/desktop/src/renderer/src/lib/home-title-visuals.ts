// Bounded local adaptations of React Bits TechText, BlurText, StrokeText and
// ParticleText at f6ca0448b525380bf8ee724df0dbe368cf3aaaac. See THIRD_PARTY_NOTICES.md.
export type HomeTitleVisualKind = "tech" | "blur" | "stroke" | "particle";

const SVG_NS = "http://www.w3.org/2000/svg";
const MAX_GRAPHEMES = 96;
const MAX_PARTICLES = 1200;
const durations: Record<HomeTitleVisualKind, number> = {
  tech: 2300,
  blur: 1800,
  stroke: 2600,
  particle: 2500,
};

interface TitleLine {
  text: string;
  x: number;
  y: number;
}

interface TitleLayout {
  width: number;
  height: number;
  font: string;
  fontSize: number;
  color: string;
  lines: TitleLine[];
}

function graphemes(title: string): string[] {
  return Array.from(
    new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(title),
    (part) => part.segment,
  );
}

function measureTitle(copy: HTMLElement, title: string, letters: string[]): TitleLayout | null {
  const rect = copy.getBoundingClientRect();
  if (!(rect.width > 0 && rect.height > 0)) return null;
  const style = copy.ownerDocument.defaultView?.getComputedStyle(copy);
  const fontSize = Number.parseFloat(style?.fontSize ?? "") || 40;
  const family = style?.fontFamily || "sans-serif";
  const font = `${style?.fontStyle || "normal"} ${style?.fontWeight || "600"} ${fontSize}px ${family}`;
  const color =
    style?.color && !/^(transparent|rgba\([^)]*,\s*0\))$/.test(style.color)
      ? style.color
      : style?.getPropertyValue("--rb-title-solid").trim() || "#bfeaff";
  const baseline = (height: number) => (height - fontSize) / 2 + fontSize * 0.84;
  const lines: TitleLine[] = [];
  const text = copy.firstChild;
  if (text?.nodeType === 3 && typeof copy.ownerDocument.createRange === "function") {
    const range = copy.ownerDocument.createRange();
    let offset = 0;
    let top = Number.NaN;
    try {
      for (const letter of letters) {
        range.setStart(text, offset);
        offset += letter.length;
        range.setEnd(text, offset);
        const bounds = range.getBoundingClientRect();
        if (!bounds.height) continue;
        const last = lines.at(-1);
        if (last && Math.abs(bounds.top - top) < 2) last.text += letter;
        else {
          lines.push({
            text: letter,
            x: bounds.left - rect.left,
            y: bounds.top - rect.top + baseline(bounds.height),
          });
          top = bounds.top;
        }
      }
    } catch {
      lines.length = 0;
    } finally {
      range.detach?.();
    }
  }
  if (!lines.length) lines.push({ text: title, x: 0, y: baseline(rect.height) });
  return { width: rect.width, height: rect.height, font, fontSize, color, lines };
}

/** Only owns the decorative copy; its caller owns visibility, power and run gates. */
export function mountHomeTitleVisual(
  copy: HTMLElement,
  title: string,
  kind: HomeTitleVisualKind,
  onComplete: () => void,
): () => void {
  const doc = copy.ownerDocument;
  const view = doc.defaultView ?? window;
  let alive = true;
  let timer: number | undefined;
  let frame: number | undefined;
  let resizeObserver: ResizeObserver | undefined;

  const cancelWork = () => {
    if (timer !== undefined) view.clearTimeout(timer);
    if (frame !== undefined) view.cancelAnimationFrame(frame);
    resizeObserver?.disconnect();
    resizeObserver = undefined;
    timer = frame = undefined;
  };
  const restore = () => {
    copy.textContent = title;
    copy.classList.remove("home-title-visual");
    delete copy.dataset.titleVisual;
    delete copy.dataset.titleVisualState;
  };
  const finish = () => {
    if (!alive) return;
    alive = false;
    cancelWork();
    restore();
    onComplete();
  };
  const dispose = () => {
    if (!alive) return;
    alive = false;
    cancelWork();
    restore();
  };

  copy.textContent = title;
  const letters = graphemes(title);
  if (!title.trim() || letters.length > MAX_GRAPHEMES) {
    timer = view.setTimeout(finish, 0);
    return dispose;
  }

  const element = (className: string, text?: string) => {
    const node = doc.createElement("span");
    node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const appendBase = () => {
    const base = element("home-title-visual__base", title);
    copy.replaceChildren(base);
  };

  try {
    const layout =
      kind === "stroke" || kind === "particle" ? measureTitle(copy, title, letters) : null;
    copy.classList.add("home-title-visual");
    copy.dataset.titleVisual = kind;
    copy.dataset.titleVisualState = "active";
    timer = view.setTimeout(finish, durations[kind]);

    if (kind === "blur" || kind === "tech") {
      const pieces: HTMLElement[] = [];
      let word: HTMLElement | undefined;
      for (let index = 0; index < letters.length; index++) {
        const letter = letters[index] ?? "";
        if (/\s/u.test(letter)) {
          pieces.push(element("home-title-visual__space", letter));
          word = undefined;
          continue;
        }
        const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(
          letter,
        );
        if (!word || cjk) {
          word = element("home-title-visual__word");
          pieces.push(word);
        }
        const glyph = element("home-title-visual__glyph");
        glyph.style.setProperty(
          "--title-delay",
          `${Math.round((index / Math.max(1, letters.length - 1)) * 520)}ms`,
        );
        if (kind === "blur") glyph.textContent = letter;
        else {
          glyph.append(
            element("home-title-visual__outline", letter),
            element("home-title-visual__fill", letter),
          );
        }
        word.append(glyph);
        if (cjk) word = undefined;
      }
      copy.replaceChildren(...pieces);
      if (kind === "tech") copy.append(element("home-title-visual__guides"));
    } else if (kind === "stroke") {
      if (!layout) throw new Error("The local title has no measurable glyph box");
      const svg = doc.createElementNS(SVG_NS, "svg");
      svg.setAttribute("class", "home-title-visual__stroke");
      svg.setAttribute("viewBox", `0 0 ${layout.width} ${layout.height}`);
      svg.setAttribute("aria-hidden", "true");
      for (const line of layout.lines) {
        for (const layer of ["outline", "fill"]) {
          const text = doc.createElementNS(SVG_NS, "text");
          text.setAttribute("x", String(line.x));
          text.setAttribute("y", String(line.y));
          text.setAttribute("class", `home-title-visual__stroke-${layer}`);
          text.setAttribute("font-size", String(layout.fontSize));
          text.setAttribute("xml:space", "preserve");
          text.style.font = layout.font;
          text.style.setProperty("--title-dash", String(Math.max(200, layout.fontSize * 7)));
          text.textContent = line.text;
          svg.append(text);
        }
      }
      appendBase();
      copy.append(svg);
    } else {
      if (!layout) throw new Error("The local title has no measurable glyph box");
      const scale = Math.min(1, 1024 / layout.width, 256 / layout.height);
      const canvas = doc.createElement("canvas");
      canvas.className = "home-title-visual__particles";
      canvas.width = Math.max(1, Math.ceil(layout.width * scale));
      canvas.height = Math.max(1, Math.ceil(layout.height * scale));
      canvas.setAttribute("aria-hidden", "true");
      const context = canvas.getContext("2d", { willReadFrequently: true });
      if (!context) throw new Error("Canvas2D title sampling is unavailable");
      context.scale(scale, scale);
      context.font = layout.font;
      context.fillStyle = "#fff";
      for (const line of layout.lines) context.fillText(line.text, line.x, line.y);
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
      const targets: Array<{ x: number; y: number; alpha: number }> = [];
      for (let y = 0; y < canvas.height; y += 2) {
        for (let x = 0; x < canvas.width; x += 2) {
          const alpha = pixels[(y * canvas.width + x) * 4 + 3] ?? 0;
          if (alpha > 40) targets.push({ x, y, alpha: alpha / 255 });
        }
      }
      const stride = Math.max(1, Math.ceil(targets.length / MAX_PARTICLES));
      const particles = targets
        .filter((_, index) => index % stride === 0)
        .map((point, index) => {
          const seed = ((index * 9301 + 49297) % 233280) / 233280;
          const angle = seed * Math.PI * 2;
          return {
            ...point,
            startX: point.x + Math.cos(angle) * (24 + seed * 48) * scale,
            startY: point.y + Math.sin(angle) * (18 + seed * 32) * scale,
            delay: seed * 220,
          };
        });
      if (!particles.length) throw new Error("The sampled title contains no visible glyph pixels");
      canvas.dataset.titleParticles = String(particles.length);
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.fillStyle = layout.color;
      appendBase();
      copy.append(canvas);
      const startedAt = view.performance.now();
      let previousPaint = -Infinity;
      const draw = (now: number) => {
        frame = undefined;
        if (!alive) return;
        const elapsed = Math.max(0, now - startedAt);
        if (now - previousPaint >= 1000 / 30) {
          previousPaint = now;
          context.clearRect(0, 0, canvas.width, canvas.height);
          for (const point of particles) {
            const progress = Math.min(1, Math.max(0, (elapsed - point.delay) / 1650));
            const eased = 1 - (1 - progress) ** 3;
            context.globalAlpha = progress * point.alpha;
            const x = point.startX + (point.x - point.startX) * eased;
            const y = point.startY + (point.y - point.startY) * eased;
            context.fillRect(x, y, Math.max(1, 1.5 * scale), Math.max(1, 1.5 * scale));
          }
          context.globalAlpha = 1;
        }
        if (elapsed < 2050) frame = view.requestAnimationFrame(draw);
        else copy.dataset.titleVisualState = "settling";
      };
      frame = view.requestAnimationFrame(draw);
    }
    if (layout && typeof ResizeObserver === "function") {
      resizeObserver = new ResizeObserver(() => {
        if (!alive) return;
        const rect = copy.getBoundingClientRect();
        if (Math.abs(rect.width - layout.width) > 1 || Math.abs(rect.height - layout.height) > 1)
          finish();
      });
      resizeObserver.observe(copy);
    }
  } catch {
    cancelWork();
    restore();
    timer = view.setTimeout(finish, 0);
  }
  return dispose;
}
