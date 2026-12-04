// SVG text-mask technique adapted from Inspira UI VideoText.vue (MIT), revision
// cc384ec9d240bbbadb6b8e7375d20d3657f071a7; see THIRD_PARTY_NOTICES.md.
// Unlike upstream's single vw-sized line, these lines follow the actual DOM typography.
export interface HomeVideoLine {
  text: string;
  x: number;
  baseline: number;
  width: number;
}

export interface HomeVideoMask {
  width: number;
  height: number;
  fontFamily: string;
  fontSize: number;
  fontWeight: string;
  fontStyle: string;
  fontStretch: string;
  letterSpacing: string;
  direction: string;
  lines: HomeVideoLine[];
}

const escapeXml = (text: string) =>
  text.replace(/[<>&"']/g, (character) => {
    const entities: Record<string, string> = {
      "<": "&lt;",
      ">": "&gt;",
      "&": "&amp;",
      '"': "&quot;",
      "'": "&apos;",
    };
    return entities[character] ?? character;
  });

const finite = (value: number) => Number.isFinite(value);
const coordinate = (value: number) => String(Math.round(value * 1000) / 1000);
const validXml = (text: string) => {
  for (const character of text) {
    const code = character.codePointAt(0) ?? 0;
    if (
      (code < 32 && code !== 9 && code !== 10 && code !== 13) ||
      (code >= 0xd800 && code <= 0xdfff) ||
      code === 0xfffe ||
      code === 0xffff
    )
      return false;
  }
  return true;
};

export function serializeHomeVideoMask(mask: HomeVideoMask): string | null {
  if (
    !finite(mask.width) ||
    !finite(mask.height) ||
    mask.width <= 0 ||
    mask.height <= 0 ||
    mask.width > 4096 ||
    mask.height > 2048 ||
    !finite(mask.fontSize) ||
    mask.fontSize <= 0 ||
    mask.lines.length === 0 ||
    mask.lines.length > 32 ||
    mask.lines.some(
      (line) =>
        !line.text ||
        !validXml(line.text) ||
        !finite(line.x) ||
        !finite(line.baseline) ||
        !finite(line.width) ||
        line.width <= 0 ||
        line.text.length > 2048,
    ) ||
    [mask.fontFamily, mask.fontWeight, mask.fontStyle, mask.fontStretch, mask.letterSpacing].some(
      (value) => !validXml(value),
    )
  )
    return null;
  const direction = mask.direction === "rtl" ? "rtl" : "ltr";
  const attributes = `font-family="${escapeXml(mask.fontFamily)}" font-size="${coordinate(mask.fontSize)}" font-weight="${escapeXml(mask.fontWeight)}" font-style="${escapeXml(mask.fontStyle)}" font-stretch="${escapeXml(mask.fontStretch)}" letter-spacing="${escapeXml(mask.letterSpacing)}" direction="${direction}"`;
  const lines = mask.lines
    .map(
      (line) =>
        `<text x="${coordinate(line.x)}" y="${coordinate(line.baseline)}" textLength="${coordinate(line.width)}" lengthAdjust="spacingAndGlyphs" ${attributes}>${escapeXml(line.text)}</text>`,
    )
    .join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${coordinate(mask.width)}" height="${coordinate(mask.height)}" viewBox="0 0 ${coordinate(mask.width)} ${coordinate(mask.height)}"><g fill="white">${lines}</g></svg>`;
}

/** A bounded, one-time grapheme scan; never runs on a media frame or a token update. */
export function measureHomeVideoMask(element: HTMLElement, title: string): HomeVideoMask | null {
  if (element.textContent !== title || element.childNodes.length !== 1 || title.length > 2048)
    return null;
  const node = element.firstChild;
  if (!node || node.nodeType !== Node.TEXT_NODE) return null;
  const bounds = element.getBoundingClientRect();
  if (!bounds.width || !bounds.height || bounds.width > 4096 || bounds.height > 2048) return null;
  const style = getComputedStyle(element);
  const fontSize = Number.parseFloat(style.fontSize);
  if (!Number.isFinite(fontSize) || fontSize <= 0) return null;
  const segments = Array.from(
    new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(title),
  );
  if (segments.length === 0 || segments.length > 512) return null;
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");
  if (!context) return null;
  context.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  const range = document.createRange();
  const groups: {
    start: number;
    end: number;
    left: number;
    right: number;
    top: number;
    bottom: number;
  }[] = [];
  try {
    for (const segment of segments) {
      range.setStart(node, segment.index);
      range.setEnd(node, segment.index + segment.segment.length);
      const rects = Array.from(range.getClientRects()).filter(
        (rect) => rect.width > 0 && rect.height > 0,
      );
      if (rects.length > 1) return null;
      const rect = rects[0];
      if (!rect) continue;
      const last = groups.at(-1);
      const sameLine =
        last &&
        Math.min(last.bottom, rect.bottom) - Math.max(last.top, rect.top) >
          Math.min(last.bottom - last.top, rect.height) * 0.5;
      if (sameLine) {
        last.end = segment.index + segment.segment.length;
        last.left = Math.min(last.left, rect.left);
        last.right = Math.max(last.right, rect.right);
        last.top = Math.min(last.top, rect.top);
        last.bottom = Math.max(last.bottom, rect.bottom);
      } else {
        groups.push({
          start: segment.index,
          end: segment.index + segment.segment.length,
          left: rect.left,
          right: rect.right,
          top: rect.top,
          bottom: rect.bottom,
        });
      }
      if (groups.length > 32) return null;
    }
  } finally {
    range.detach();
  }
  const direction = style.direction === "rtl" ? "rtl" : "ltr";
  const lines = groups.map((group) => {
    const text = title.slice(group.start, group.end).replace(/[\r\n\t]+/g, " ");
    const metrics = context.measureText(text);
    const ascent = metrics.fontBoundingBoxAscent;
    const descent = metrics.fontBoundingBoxDescent;
    if (!finite(ascent) || !finite(descent) || ascent + descent <= 0) return null;
    const baseline =
      group.top - bounds.top + ascent + (group.bottom - group.top - ascent - descent) / 2;
    return {
      text,
      x: (direction === "rtl" ? group.right : group.left) - bounds.left,
      baseline,
      width: group.right - group.left,
    };
  });
  if (lines.some((line) => line === null)) return null;
  const mask: HomeVideoMask = {
    width: bounds.width,
    height: bounds.height,
    fontSize,
    fontFamily: style.fontFamily,
    fontWeight: style.fontWeight,
    fontStyle: style.fontStyle,
    fontStretch: style.fontStretch,
    letterSpacing: style.letterSpacing,
    direction,
    lines: lines as HomeVideoLine[],
  };
  return serializeHomeVideoMask(mask) ? mask : null;
}
