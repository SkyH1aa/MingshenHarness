import { describe, expect, it } from "vitest";
import { addressedMembers, botGroupReplyMentions } from "./bot-group-mentions";

const bots = [
  { id: "one", name: "Atlas" },
  { id: "two", name: "Atlas Team" },
  { id: "three", name: "小明" },
];
const all = [...bots.map((b) => b.id), "profile"];
describe("Bot group addressing", () => {
  it("hands off explicit names once and ignores broadcasts, code, quoted history, links and the speaker", () => {
    expect(
      botGroupReplyMentions(
        [
          "@everyone @all @Atlas @小明请接手 @小明",
          "> @Atlas Team",
          "    @Atlas Team",
          "<quoted_room_history>@Atlas Team</quoted_room_history>",
          '"@Atlas Team" and `@Atlas Team` https://example.org/@Atlas',
        ].join("\n"),
        bots,
        "one",
      ),
    ).toEqual(["three"]);
    expect(botGroupReplyMentions("@Atlas Team: next", bots, "three")).toEqual(["two"]);
    expect(
      botGroupReplyMentions("@Atlas", [...bots, { id: "four", name: "Atlas" }], "three"),
    ).toEqual([]);
  });
  it.each([
    ["@Atlas Team, review", ["two"]],
    ["@小明请接手", ["three"]],
    ["@Atlas，@小明", ["one", "three"]],
    ["@everyone 全体", all],
    ["@all check", all],
    ["@所有人 参与", all],
    ["Contact @someone about this", []],
    ["@/docs/readme.md then @Atlas", ["one"]],
    ["    @Atlas is a code block", []],
    ['@"C:/working folder/note.md"', []],
    ["See https://example.com/@Atlas, then @小明", ["three"]],
    ['"@Atlas" and `@小明`', []],
    ["> @Atlas\n\n@小明", ["three"]],
    ["~~~js\n@Atlas\n~~~\n@小明", ["three"]],
  ] as const)("routes %s", (text, expected) => {
    expect(addressedMembers(text, bots, all)).toEqual(expected);
  });
  it.each(["@Atals review", "@Atlas, @Typo check", "@everyone @Unknown please"])(
    "refuses a misspelled leading address in %s",
    (text) => expect(() => addressedMembers(text, bots, all)).toThrow("BOT_MENTION_UNKNOWN"),
  );
  it("leaves a native profile command for the host", () => {
    expect(addressedMembers("@test-profile check", bots, all, (s) => s === "test-profile")).toEqual(
      [],
    );
  });
});
