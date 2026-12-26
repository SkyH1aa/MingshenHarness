// Adapted from stablyai/orca@d0ea8932dcc6 (MIT, Lovecast Inc.). See THIRD_PARTY_NOTICES.md.
// bot-text-scan.ts and bot-package-content.ts, with the host credential redactor.
import { parseDocument, stringify } from "yaml";
import { redactSecrets } from "../security/redact";

const SECRET_LINE =
  /\b(passwords?|passwd|passcodes?|pins?|api ?keys?|secrets?|tokens?|private ?keys?|cookies?|credentials?|authorization)\b.*?(:|=|\bis\b)\s*\S|\bbearer\s+\S/i;
// Shapes keys have even where no word names them.
const SECRET_SHAPE =
  /\b(sk-[\w-]{8,}|sk-ant-[\w-]{8,}|xox[abprse]-[\w-]{8,}|xapp-[\w-]{8,}|gh[opsu]_[\w]{8,}|github_pat_\w{8,}|AKIA[0-9A-Z]{12,}|AIza[\w-]{20,}|tvly-[\w-]{8,}|eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{5,})/;
// Providers whose prefix also turns up in names and docs (npm_config_x, hf_hub_download): only a full-length
// key counts, and its own alphabet must carry mixed case (or digits and letters for lowercase-only formats),
// so placeholders such as `npm_xxxx…`, `glpat-your-token…` or `dop_v1_0000…` do not block a share.
// Public keys (Stripe pk_) and test keys (sk_test_) are left alone.
const mixed = (chars: string, length: number) => {
  // Bounded to the key's own chars so repeated prefixes stay linear and lookaheads never cross delimiters.
  const span = Math.min(length - 1, 40);
  return `(?=[${chars}]{0,${span}}[a-z])(?=[${chars}]{0,${span}}[A-Z])[${chars}]{${length}}`;
};
const lowerAlnum = (chars: string, letters: string, length: number) => {
  const span = Math.min(length - 1, 40);
  return `(?=[${chars}]{0,${span}}[0-9])(?=[${chars}]{0,${span}}[${letters}])[${chars}]{${length}}`;
};
const FULL_LENGTH_KEY = new RegExp(
  `\\b(?:${[
    `npm_${mixed("A-Za-z0-9", 36)}`,
    `hf_${mixed("A-Za-z0-9", 34)}`,
    `gl(?:pat|dt|rt|cbt|ft|agent|soat)-${mixed("\\w-", 20)}`,
    `glptt-${lowerAlnum("a-f0-9", "a-f", 40)}`,
    `gl(?:oas|ft)-${lowerAlnum("a-f0-9", "a-f", 64)}`,
    `glimt-${lowerAlnum("a-z0-9", "a-z", 25)}`,
    `[sr]k_live_${mixed("A-Za-z0-9", 24)}`,
    `whsec_${mixed("A-Za-z0-9+/", 32)}`,
    `xai-${mixed("A-Za-z0-9", 40)}`,
    `gsk_${mixed("A-Za-z0-9", 52)}`,
    `GOCSPX-${mixed("\\w-", 28)}`,
    `ya29\\.${mixed("\\w-", 40)}`,
    `ghr_${mixed("A-Za-z0-9", 36)}`,
    `SG\\.${mixed("\\w-", 22)}\\.[\\w-]{43}`,
    `lin_api_${mixed("A-Za-z0-9", 40)}`,
    `ntn_${mixed("A-Za-z0-9", 40)}`,
    `r8_${mixed("A-Za-z0-9", 37)}`,
    `pypi-AgE${mixed("\\w-", 50)}`,
    `do[opr]_v1_${lowerAlnum("a-f0-9", "a-f", 64)}`,
    "ASIA[A-Z0-9]{16}\\b",
  ].join("|")})`,
);
// A URL's query and sign-in part (user:pass@) often carry its key, as MCP addresses do.
const URL_QUERY = /\b([a-z][a-z0-9+.-]*:\/\/)(?:[^\s/@"'`<>]+@)?([^\s?#"'`<>]*)\?[^\s#"'`<>]*/gi;
const KEY_BLOCK_START = /-----BEGIN [A-Z0-9 ]+-----/;
const KEY_BLOCK_END = /-----END [A-Z0-9 ]+-----/;

export const BOT_TEXT_LEFT_OUT = "[line left out: it looked like it held a secret]";

function wordsOf(line: string): string {
  return line.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]/g, " ");
}

function hasKeyShape(line: string): boolean {
  return SECRET_SHAPE.test(line) || FULL_LENGTH_KEY.test(line);
}

function looksSecret(line: string): boolean {
  // redactString is the log redactor; anything it would rewrite is a line to leave out.
  return (
    SECRET_LINE.test(wordsOf(line)) ||
    /(?:密码|口令|密钥|私钥|令牌|凭据|授权码|验证码|配对码)["'”]?[ \t]*(?:[:：=]|为|是)[ \t]*\S/u.test(
      line,
    ) ||
    hasKeyShape(line) ||
    redactSecrets(line) !== line
  );
}

type SecretRead = {
  /** The line with each URL's query and sign-in part dropped. */
  line: string;
  /** `block-start` opens a key block (BEGIN ... END), `block` is inside one, `line` is a secret line. */
  secret: "block-start" | "block" | "line" | null;
};

/** Which lines open a key block (BEGIN ... END) or sit inside one, to the end if it never ends. */
function keyBlockLines(lines: readonly string[]): ("block-start" | "block" | null)[] {
  let inKeyBlock = false;
  return lines.map((raw) => {
    const blockStarts = !inKeyBlock && KEY_BLOCK_START.test(raw);
    if (!inKeyBlock && !blockStarts) {
      return null;
    }
    inKeyBlock = !KEY_BLOCK_END.test(blockStarts ? raw.replace(KEY_BLOCK_START, "") : raw);
    return blockStarts ? "block-start" : "block";
  });
}

function readSecrets(lines: readonly string[]): SecretRead[] {
  const blocks = keyBlockLines(lines);
  return lines.map((raw, index) => {
    const block = blocks[index];
    if (block) {
      return { line: raw, secret: block };
    }
    const line = raw.replace(URL_QUERY, "$1$2?…");
    return { line, secret: looksSecret(line) ? "line" : null };
  });
}

/** The text with each line that looks like it holds a secret replaced, and how many were. URLs lose
 *  their query; a key block (BEGIN ... END) is left out whole, to the end if it never ends. */
export function redactBotText(text: string): { text: string; leftOut: number } {
  let leftOut = 0;
  const lines: string[] = [];
  for (const { line, secret } of readSecrets(text.split("\n"))) {
    if (secret === "block") {
      continue;
    }
    if (secret) {
      leftOut++;
      lines.push(BOT_TEXT_LEFT_OUT);
    } else {
      lines.push(line);
    }
  }
  return { text: lines.join("\n"), leftOut };
}

const UNSAFE_TEXT_SOURCE =
  "[\\u0000-\\u001f\\u007f-\\u009f\\u061c\\u200b-\\u200f\\u202a-\\u202e\\u2066-\\u2069\\ufeff]";
const UNSAFE_TEXT = new RegExp(UNSAFE_TEXT_SOURCE, "u");
const UNSAFE_TEXT_ALL = new RegExp(UNSAFE_TEXT_SOURCE, "gu");

/** Whether one-line text (a name, a purpose) holds a character shared text may not carry. */
export function hasUnsafeText(value: string): boolean {
  return UNSAFE_TEXT.test(value);
}

/** The text with each unsafe character replaced by a space. */
export function withoutUnsafeText(value: string): string {
  return value.replace(UNSAFE_TEXT_ALL, " ");
}

/** A body line (SOUL, skills, memory) may hold tabs and a CRLF's CR; nothing else from the set. */

const withoutHiddenCharacters = (text: string) =>
  text.replace(/[^\n\t]+/g, (run) => withoutUnsafeText(run));
export function shareText(value: string) {
  const text = withoutHiddenCharacters(value.replace(/\r\n?/g, "\n"));
  const safe = redactBotText(text);
  // Never share a credentialed URL (even if it has no query), private key or local path.
  if (
    safe.leftOut ||
    /\\\\[^\\\s]+\\|\b(?:file|smb):\/\//i.test(text) ||
    /\b[a-z][a-z\d+.-]*:\/\/[^\s/]+@|(?:^|[\s"'(])(?:[A-Za-z]:[\\/]|\/(?:home|Users)\/|~\/|file:\/\/)|\b\d{6,12}:[\w-]{30,}\b/im.test(
      text,
    )
  )
    throw new Error("BOT_PACKAGE_PRIVATE: Remove secrets and local paths before sharing.");
  return safe.text;
}
export function skillMdFor(text: string, name: string): { text: string; dropped: string[] } | null {
  const lines = text.split("\n");
  const end =
    lines[0]?.trimEnd() === "---"
      ? lines.findIndex((line, index) => index > 0 && line.trimEnd() === "---")
      : -1;
  if (end === -1) {
    return null;
  }
  let fields: [string, unknown][];
  try {
    const document = parseDocument(lines.slice(1, end).join("\n"), {
      uniqueKeys: true,
      merge: false,
      customTags: [],
    });
    const value: unknown =
      document.errors.length === 0 ? document.toJS({ maxAliasCount: 0 }) : null;
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      return null;
    }
    fields = Object.entries(value);
  } catch {
    return null;
  }
  const found = new Map(fields);
  const description = found.get("description");
  if (
    found.get("name") !== name ||
    (description !== undefined && typeof description !== "string")
  ) {
    return null;
  }
  const kept = {
    name,
    ...(description
      ? { description: withoutHiddenCharacters(description).replace(/\s+/g, " ") }
      : {}),
  };
  return {
    text: `---\n${stringify(kept, { lineWidth: 0 })}---\n${lines.slice(end + 1).join("\n")}`,
    dropped: fields.map(([key]) => key).filter((key) => key !== "name" && key !== "description"),
  };
}
