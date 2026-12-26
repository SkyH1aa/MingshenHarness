// Adapted from stablyai/orca@d0ea8932dcc6 src/shared/bots (MIT). See THIRD_PARTY_NOTICES.md.
type Named = { id: string; name: string };
const MENTION_START = /(^|[^\p{L}\p{N}_.@])@/gu;
// A link from its first path, query or fragment mark on; a plain `owner=@Alice` has none.
const LINK_TAIL = /[/?#&]\S*/gu;

/** Every `@` in `text` that could start a mention, with the end of the word before its separator.
 *  `inLink`: a `/`, `=` or `#` glues it into a link (`example.org/@Alice`, `?to=@x`). */
export function* mentionStarts(
  text: string,
): Generator<{ start: number; wordEnd: number; inLink: boolean }> {
  // One forward pass over the links, so a long unbroken line stays linear.
  const linkTails = text.matchAll(LINK_TAIL);
  let tail: RegExpExecArray | undefined = linkTails.next().value;
  for (const { index: wordEnd, 1: separator = "" } of text.matchAll(MENTION_START)) {
    while (tail && tail.index + tail[0].length <= wordEnd) {
      tail = linkTails.next().value;
    }
    const inLink = tail !== undefined && tail.index <= wordEnd && /[/=#]/u.test(separator);
    yield { start: wordEnd + separator.length, wordEnd, inLink };
  }
}

export type BotGroupMention = {
  start: number;
  end: number;
  /** Part of the address list the text opens with. */
  leading: boolean;
  match: "member" | "everyone" | "ambiguous" | "none";
  ids: readonly string[];
};

const EVERYONE = "@everyone";
const MENTION_END = /^(?:$|[\s,:;!?)]|\.(?:\s|$))/u;
// Full-width `，、：！？`, escaped: the orcad bundle must stay ASCII.
const LEADING_GAP = /^[\s,:!?\uFF0C\u3001\uFF1A\uFF01\uFF1F]*$/u;
// CJK runs the next word, or full-width punctuation (`，、。：；！？）`), straight onto a name.
const GLUED_END =
  /^[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}\uFF0C\u3001\u3002\uFF1A\uFF1B\uFF01\uFF1F\uFF09]/u;
const UNADDRESSED_PROSE =
  /(?=```)(?<=^[ \t]*(?:(?:[-*+]|\d+[.)])[ \t]+)*)(?<ticks>`{3,20})(?![^\n]*`)[\s\S]*?(?<!`)\k<ticks>(?:`+(?!\S))?|```[\s\S]*?(?:```|(?![\s\S]))|(?<!`)``(?!`)[^\n]*?(?<!`)``(?!`)|`[^`\n]*`|^[ \t]*>.*$|\u201c[^\u201d]*\u201d|"[^"\n]*"|(?=~~~)(?<=^[ \t]*(?:(?:[-*+]|\d+[.)])[ \t]+)*)(?<fence>~+)(?:[^\n]*?~~~|[\s\S]*?(?:^[ \t]*\k<fence>|(?![\s\S])))/gmu;
const withFileReferences = (unaddressed: RegExp) =>
  new RegExp(`@(?:[\\\\/~]|[a-zA-Z]:[\\\\/])\\S*|${unaddressed.source}`, "gmu");
const UNADDRESSED_TEXT = withFileReferences(UNADDRESSED_PROSE);
// One reused list per `@`: a longer name resets it, a tie appends.
function putCandidate(list: string[] | undefined, id: string, reset: boolean): string[] {
  const candidates = list ?? [];
  candidates.length = reset ? 0 : candidates.length;
  candidates.push(id);
  return candidates;
}

/** Every `@` in `text` that could address someone: the longest member name it spells, `@everyone`,
 *  or `none` with the unmatched `@word`. Send, draft and display all read mentions through this. */
export function botGroupMentions(
  text: string,
  members: readonly Named[],
  everyone: readonly string[],
  nameEnd = MENTION_END,
): BotGroupMention[] {
  const mentions: BotGroupMention[] = [];
  let leadingEnd: number | null = 0;
  for (const { start, wordEnd, inLink } of mentionStarts(text)) {
    const previousEnd = mentions.at(-1)?.end ?? -1;
    // Matches never overlap: an `@` inside a name already matched is part of that name. One in a
    // link counts only right after a mention (`@Alice/@Bob`).
    if (start < previousEnd || (inLink && wordEnd > previousEnd)) {
      continue;
    }
    const rest = text.slice(start);
    const leading: boolean = leadingEnd !== null && LEADING_GAP.test(text.slice(leadingEnd, start));
    // A separator (`nameEnd`) ends any name spelled here; a glued end only the longest (`@Sage봇x`).
    let longestSpelled = 0;
    let strongLength = -1;
    let gluedLength = -1;
    let strong: string[] | undefined, glued: string[] | undefined;
    for (const bot of members) {
      const { length } = bot.name;
      if (rest.slice(1, 1 + length).toLocaleLowerCase() !== bot.name.toLocaleLowerCase()) {
        continue;
      }
      longestSpelled = Math.max(longestSpelled, length);
      const after = rest.slice(1 + length);
      // A shorter separated name falls through but is shorter than `longestSpelled` too.
      if (nameEnd.test(after) && length >= strongLength) {
        strong = putCandidate(strong, bot.id, length > strongLength);
        strongLength = length;
      } else if (length >= longestSpelled && GLUED_END.test(after)) {
        glued = putCandidate(glued, bot.id, length > gluedLength);
        gluedLength = length;
      }
    }
    const best = gluedLength === longestSpelled ? glued : strong;
    const longest = gluedLength === longestSpelled ? gluedLength : strongLength;
    const broadcast =
      /^@everyone/iu.test(rest) &&
      (nameEnd.test(rest.slice(EVERYONE.length)) ||
        (EVERYONE.length - 1 >= longestSpelled && GLUED_END.test(rest.slice(EVERYONE.length))));
    // A member name spelled here (`Everyone Helper`) wins; one named exactly `Everyone` is ambiguous.
    const clash = broadcast && longest === EVERYONE.length - 1;
    const mention: BotGroupMention =
      broadcast && best === undefined
        ? { start, end: start + EVERYONE.length, leading, match: "everyone", ids: everyone }
        : best !== undefined
          ? {
              start,
              end: start + 1 + longest,
              leading,
              match: best.length > 1 || clash ? "ambiguous" : "member",
              ids: best,
            }
          : {
              start,
              // Up to the next `@`, so an unknown name never swallows a mention right after it.
              end: start + (/^@[^\s@]*/u.exec(rest)?.[0].length ?? 1),
              leading,
              match: "none",
              ids: [],
            };
    mentions.push(mention);
    leadingEnd = leading ? mention.end : null;
  }
  return mentions;
}

const blank = (span: string) => " ".repeat(span.length);
// Adapted from Orca botGroupReplyMentions. The host passes an approved, local-only roster.
// Bot replies can address a named member, never a broadcast or the speaker itself.
export function botGroupReplyMentions(text: string, members: readonly Named[], speakerId: string) {
  const prose = text
    .replace(/<quoted_room_history>[\s\S]*?(?:<\/quoted_room_history>|(?![\s\S]))/gu, blank)
    .replace(/^(?: {4}|\t).*$/gm, blank)
    .replace(/@"[^"\n]+"/gu, blank)
    .replace(UNADDRESSED_TEXT, blank);
  const named = new Set<string>();
  for (const mention of botGroupMentions(prose, members, [], /^(?![\p{L}\p{N}_])/u)) {
    const [id] = mention.ids;
    if (mention.match === "member" && id && id !== speakerId) named.add(id);
  }
  return [...named];
}

/** Preserve Mingshen file references, quoted text, indented code, and the existing @all alias. */
export function addressedMembers(
  text: string,
  members: Named[],
  everyone: string[],
  isProfile: (name: string) => boolean = () => false,
) {
  const prose = text
    .replace(/^(?: {4}|\t).*$/gm, blank)
    .replace(/@"[^"\n]+"/gu, blank)
    .replace(UNADDRESSED_TEXT, blank);
  const aliases = ["all", "所有人"]
    .filter((name) => !members.some((m) => m.name.toLowerCase() === name))
    .map((name) => ({ name, id: "broadcast" }));
  const mentions = botGroupMentions(prose, [...members, ...aliases], everyone);
  if (mentions.some((m) => m.match === "ambiguous")) throw new Error("BOT_MENTION_AMBIGUOUS");
  // Keep the native leading @profile command. An unknown addressee must never
  // fall through to the default bot or be broadcast to the whole team.
  const profile = /^@([a-zA-Z0-9_\-\u4e00-\u9fff]+)\s+/u.exec(text.trimStart())?.[1];
  for (const mention of mentions) {
    if (
      mention.leading &&
      mention.match === "none" &&
      !(mention.start === text.length - text.trimStart().length && profile && isProfile(profile))
    ) {
      throw new Error("BOT_MENTION_UNKNOWN: Check the name of the addressed team member.");
    }
  }
  if (mentions.some((m) => m.ids.includes("broadcast") || m.match === "everyone")) return everyone;
  return [...new Set(mentions.flatMap((m) => m.ids))];
}
