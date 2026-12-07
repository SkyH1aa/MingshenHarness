// Finite local adaptations of React Bits FoldText, SplitText, BlurText, TextType,
// Shuffle and DecryptedText at f6ca0448b525380bf8ee724df0dbe368cf3aaaac.
// Copyright (c) 2026 David Haz. See THIRD_PARTY_NOTICES.md.
export type SolidHomeTitleEffect =
  | "fold"
  | "split"
  | "blur"
  | "text-type"
  | "shuffle"
  | "decrypted";

const MAX_GRAPHEMES = 96;
const DURATION = 2100;
const SCRAMBLE = Array.from("ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789?!");

/** Decorative copy only; the heading's semantic sibling never contains scrambled text. */
export function mountSolidHomeTitleVisual(
  copy: HTMLElement,
  title: string,
  effect: SolidHomeTitleEffect,
  onComplete: () => void,
): () => void {
  const doc = copy.ownerDocument;
  const view = doc.defaultView ?? window;
  let alive = true;
  let timer: number | undefined;
  const letters = Array.from(
    new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(title),
    (part) => part.segment,
  );
  const restore = () => {
    copy.textContent = title;
    copy.classList.remove("solid-home-title-visual");
    delete copy.dataset.titleVisual;
    delete copy.dataset.titleVisualFrame;
  };
  const dispose = () => {
    if (!alive) return;
    alive = false;
    if (timer !== undefined) view.clearTimeout(timer);
    timer = undefined;
    restore();
  };
  const finish = () => {
    if (!alive) return;
    dispose();
    onComplete();
  };
  const element = (className: string, text?: string) => {
    const span = doc.createElement("span");
    span.className = className;
    if (text !== undefined) span.textContent = text;
    return span;
  };
  if (!title.trim() || letters.length > MAX_GRAPHEMES) {
    copy.textContent = title;
    timer = view.setTimeout(finish, 0);
    return dispose;
  }

  copy.classList.add("solid-home-title-visual");
  copy.dataset.titleVisual = effect;
  copy.dataset.titleVisualFrame = "0";
  const pieces: HTMLElement[] = [];
  const faces: HTMLElement[] = [];
  let word: HTMLElement | undefined;
  for (let index = 0; index < letters.length; index++) {
    const letter = letters[index] ?? "";
    if (/\s/u.test(letter)) {
      pieces.push(element("solid-title__space", letter));
      word = undefined;
      continue;
    }
    const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(
      letter,
    );
    if (!word || cjk) {
      word = element("solid-title__word");
      pieces.push(word);
    }
    const cell = element("solid-title__cell");
    const face = element("solid-title__face", letter);
    face.dataset.titleGlyph = String(index);
    faces[index] = face;
    cell.style.setProperty(
      "--title-delay",
      `${Math.round((index / Math.max(1, letters.length - 1)) * 520)}ms`,
    );
    cell.append(element("solid-title__ghost", letter));
    if (effect === "shuffle") {
      const reel = element("solid-title__reel");
      reel.dataset.titleGlyph = String(index);
      const other = letters[(index + 2) % letters.length] ?? letter;
      reel.append(
        element("solid-title__reel-face", letter),
        element("solid-title__reel-face", other),
        element("solid-title__reel-face", letter),
      );
      cell.append(reel);
    } else {
      cell.append(face);
    }
    word.append(cell);
    if (cjk) word = undefined;
  }
  copy.replaceChildren(...pieces);

  if (effect === "text-type" || effect === "decrypted") {
    const order = letters.flatMap((letter, index) => (/\s/u.test(letter) ? [] : [index]));
    if (effect === "decrypted") {
      for (let index = order.length - 1; index > 0; index--) {
        const target = Math.floor(Math.random() * (index + 1));
        const first = order[index];
        const second = order[target];
        if (first !== undefined && second !== undefined)
          [order[index], order[target]] = [second, first];
      }
    }
    const ranks = new Map(order.map((index, rank) => [index, rank]));
    const startedAt = Date.now();
    let frame = 0;
    const tick = () => {
      timer = undefined;
      if (!alive) return;
      const elapsed = Date.now() - startedAt;
      if (elapsed >= DURATION) {
        finish();
        return;
      }
      copy.dataset.titleVisualFrame = String(++frame);
      const typed = Math.min(
        order.length,
        Math.floor((Math.max(0, elapsed - 100) / 1150) * order.length),
      );
      const shown =
        effect === "decrypted"
          ? Math.floor((Math.max(0, elapsed - 220) / 1330) * order.length)
          : elapsed < 1560
            ? typed
            : Math.max(0, order.length - Math.ceil(((elapsed - 1560) / 400) * order.length));
      faces.forEach((face, index) => {
        const rank = ranks.get(index) ?? -1;
        const revealed = rank < shown;
        if (effect === "text-type") {
          const caret = rank === shown;
          face.style.opacity = revealed || caret ? "1" : "0";
          face.classList.toggle("solid-title__face--caret", caret);
        } else {
          face.textContent = revealed
            ? (letters[index] ?? "")
            : (SCRAMBLE[Math.floor(Math.random() * SCRAMBLE.length)] ?? "?");
          face.classList.toggle("solid-title__face--encrypted", !revealed);
        }
      });
      timer = view.setTimeout(tick, Math.min(45, DURATION - elapsed));
    };
    tick();
  } else {
    timer = view.setTimeout(finish, DURATION);
  }
  return dispose;
}
