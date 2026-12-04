import { Lexer } from "marked";

export type ChangelogLocale = "zh-CN" | "en";
export type ChangelogDocuments = Partial<Record<ChangelogLocale, string>>;

export interface ChangelogEntry {
  version: string;
  title: string;
  markdown: string;
  preview: string;
  itemCount: number;
}

export interface ChangelogDocument {
  introduction: string;
  entries: ChangelogEntry[];
}

export interface BilingualChangelogEntry {
  version: string;
  translations: Partial<Record<ChangelogLocale, ChangelogEntry>>;
}

const MAX_DOCUMENT_LENGTH = 4 * 1024 * 1024;
const MAX_RELEASES = 256;

function plainPreview(value: string): string {
  return value
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]*>/g, "")
    .replace(/[`*_~]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** H2 release boundaries come from the Markdown lexer, never fenced-code text. */
export function parseChangelogDocument(source: string): ChangelogDocument {
  if (source.length > MAX_DOCUMENT_LENGTH) throw new Error("The local changelog is too large.");
  const introduction: string[] = [];
  const entries: ChangelogEntry[] = [];
  const seen = new Set<string>();
  let current: ChangelogEntry | undefined;
  for (const token of Lexer.lex(source)) {
    const release =
      token.type === "heading" && token.depth === 2
        ? /^(\d+\.\d+\.\d+)(?:\s*[·—–-]\s*(.*))?$/.exec(token.text)
        : null;
    if (release) {
      const version = release[1] ?? "";
      if (seen.has(version)) throw new Error(`Duplicate local changelog version: ${version}`);
      if (entries.length >= MAX_RELEASES)
        throw new Error("The local changelog has too many versions.");
      seen.add(version);
      current = {
        version,
        title: release[2]?.trim() ?? "",
        markdown: "",
        preview: "",
        itemCount: 0,
      };
      entries.push(current);
      continue;
    }
    if (!current) {
      if (!(token.type === "heading" && token.depth === 1)) introduction.push(token.raw);
      continue;
    }
    current.markdown += token.raw;
    if (token.type === "list") {
      current.itemCount += token.items.length;
      if (!current.preview) current.preview = plainPreview(token.items[0]?.text ?? "");
    } else if (token.type === "paragraph" && !current.preview) {
      current.preview = plainPreview(token.text);
    }
  }
  return {
    introduction: introduction.join("").trim(),
    entries: entries.map((entry) => ({ ...entry, markdown: entry.markdown.trim() })),
  };
}

/** Preserve documented order; a version number is not evidence of a publication date. */
export function pairChangelogDocuments(documents: ChangelogDocuments): {
  introductions: Partial<Record<ChangelogLocale, string>>;
  entries: BilingualChangelogEntry[];
} {
  const introductions: Partial<Record<ChangelogLocale, string>> = {};
  const entries = new Map<string, BilingualChangelogEntry>();
  for (const locale of ["zh-CN", "en"] as const) {
    const source = documents[locale];
    if (source === undefined) continue;
    const document = parseChangelogDocument(source);
    introductions[locale] = document.introduction;
    for (const entry of document.entries) {
      let paired = entries.get(entry.version);
      if (!paired) {
        paired = { version: entry.version, translations: {} };
        entries.set(entry.version, paired);
      }
      paired.translations[locale] = entry;
    }
  }
  return { introductions, entries: [...entries.values()] };
}

export async function loadChangelogDocuments(
  read: (locale: ChangelogLocale) => Promise<string>,
  source?: { locale: ChangelogLocale; text: string },
): Promise<{ documents: ChangelogDocuments; errors: Partial<Record<ChangelogLocale, string>> }> {
  const documents: ChangelogDocuments = source ? { [source.locale]: source.text } : {};
  const errors: Partial<Record<ChangelogLocale, string>> = {};
  await Promise.all(
    (["zh-CN", "en"] as const).map(async (locale) => {
      if (documents[locale] !== undefined) return;
      try {
        const text = await read(locale);
        if (!parseChangelogDocument(text).entries.length)
          throw new Error("No local release records found.");
        documents[locale] = text;
      } catch (cause) {
        errors[locale] = cause instanceof Error ? cause.message : String(cause);
      }
    }),
  );
  return { documents, errors };
}
