import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { CFB } from "xlsx";
import { extractDocumentBuffer, isDocumentPath } from "./document-extractor";

const preview = (bytes: Buffer) =>
  extractDocumentBuffer(bytes, "slides.ppt", undefined, "native", {}, true);
const number = (value: number) => {
  const buffer = Buffer.alloc(4);
  buffer.writeUInt32LE(value);
  return buffer;
};
function record(type: number, body = Buffer.alloc(0), version = 0) {
  const header = Buffer.alloc(8);
  header.writeUInt16LE(version);
  header.writeUInt16LE(type, 2);
  header.writeUInt32LE(body.length, 4);
  return Buffer.concat([header, body]);
}
const text = (value: string) =>
  Buffer.concat([record(0x0f9f, number(0)), record(0x0fa0, Buffer.from(value, "utf16le"))]);

interface Options {
  cycle?: boolean;
  badPersist?: boolean;
  duplicatePersist?: boolean;
  badLength?: boolean;
  encrypted?: boolean;
  depth?: number;
  records?: number;
  text?: string;
}
function presentation(options: Options = {}) {
  const chunks: Buffer[] = [];
  let position = 0;
  const add = (buffer: Buffer) => {
    const offset = position;
    position += buffer.length;
    chunks.push(buffer);
    return offset;
  };
  const atom = (persistId: number, slideId: number) => {
    const body = Buffer.alloc(20);
    body.writeUInt32LE(persistId);
    body.writeUInt32LE(slideId, 12);
    return record(0x03f3, body);
  };
  const mapping = (entries: [number, number][]) =>
    record(
      0x1772,
      Buffer.concat(entries.flatMap(([id, offset]) => [number(0x100000 + id), number(offset)])),
    );
  const edit = (previous: number, directory: number) => {
    const body = Buffer.alloc(28);
    body.writeUInt32LE(previous, 8);
    body.writeUInt32LE(directory, 12);
    body.writeUInt32LE(1, 16);
    return record(0x0ff5, body);
  };
  const oldDocument = add(
    record(
      0x03e8,
      record(0x0ff0, Buffer.concat([atom(2, 256), text("HISTORICAL DELETED TEXT")]), 15),
      15,
    ),
  );
  const oldSlide = add(record(0x03ee, Buffer.alloc(0), 15));
  const oldDirectory = add(
    mapping([
      [1, oldDocument],
      [2, oldSlide],
    ]),
  );
  const oldEdit = add(edit(0, oldDirectory));
  const list = Buffer.concat([
    atom(2, 258),
    text("First visible"),
    atom(3, 259),
    atom(4, 257),
    text("Last visible"),
  ]);
  const document = add(record(0x03e8, record(0x0ff0, list, 15), 15));
  let liveBody = text(options.text ?? "Live textbox \u4e2d\u6587");
  if (options.records)
    liveBody = Buffer.concat(Array.from({ length: options.records }, () => record(0x0400)));
  for (let depth = 0; depth < (options.depth ?? 0); depth++)
    liveBody = record(0x040c, liveBody, 15);
  const first = add(record(0x03ee, liveBody, 15));
  const empty = add(record(0x03ee, Buffer.alloc(0), 15));
  const last = add(record(0x03ee, Buffer.alloc(0), 15));
  const directory = add(
    mapping([
      [1, document],
      [2, first],
      [3, empty],
      [4, last],
    ]),
  );
  const currentEdit = add(edit(oldEdit, directory));
  const data = Buffer.concat(chunks);
  if (options.cycle) data.writeUInt32LE(currentEdit, currentEdit + 16);
  if (options.badPersist) data.writeUInt32LE(data.length + 20, directory + 12);
  if (options.duplicatePersist) {
    data.writeUInt32LE(0, directory + 12);
    data.writeUInt32LE(0x100001, directory + 16);
    data.writeUInt32LE(document, directory + 20);
  }
  if (options.badLength) data.writeUInt32LE(0xffffffff, first + 4);
  const current = Buffer.alloc(24);
  current.writeUInt32LE(20);
  current.writeUInt32LE(options.encrypted ? 0xf3d1c4df : 0xe391c05f, 4);
  current.writeUInt32LE(currentEdit, 8);
  const container = CFB.utils.cfb_new();
  CFB.utils.cfb_add(container, "PowerPoint Document", data);
  CFB.utils.cfb_add(container, "Current User", record(0x0ff6, current));
  return Buffer.from(CFB.write(container, { type: "buffer" }));
}

describe("bounded isolated legacy PowerPoint preview", () => {
  it("preserves real Apache POI display order rather than physical record order", async () => {
    const bytes = await readFile(
      new URL("./__fixtures__/legacy-ppt/incorrect_slide_order.ppt", import.meta.url),
    );
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(
      "c9fcede64db56c68d7a2c34667800ee96eae6e4f36a07290c4b47793c7a8bb40",
    );
    expect(isDocumentPath("SLIDES.PPT")).toBe(true);
    const result = await preview(bytes);
    expect(result.document).toEqual({
      kind: "presentation",
      totalPages: 3,
      slides: [
        { page: 1, title: "Slide 1", paragraphs: ["Slide 1", "First slide I added"] },
        { page: 2, title: "Slide 2", paragraphs: ["Slide 2", "Third slide I added"] },
        { page: 3, title: "Slide 3", paragraphs: ["Slide 3", "Second slide I added"] },
      ],
    });
    expect(result.warnings.join(" ")).toContain("not original slide layout");
  });

  it("distinguishes an empty real presentation from a missing/failed parse", async () => {
    const bytes = await readFile(new URL("./__fixtures__/legacy-ppt/empty.ppt", import.meta.url));
    expect((await preview(bytes)).document).toEqual({
      kind: "presentation",
      totalPages: 0,
      slides: [],
    });
  });

  it("uses current-edit live mappings, retains an empty middle slide and excludes deleted history", async () => {
    const result = await preview(presentation());
    expect(result.document).toMatchObject({
      kind: "presentation",
      totalPages: 3,
      slides: [
        {
          page: 1,
          title: "First visible",
          paragraphs: ["First visible", "Live textbox \u4e2d\u6587"],
        },
        { page: 2, title: "Slide 2", paragraphs: [] },
        { page: 3, title: "Last visible", paragraphs: ["Last visible"] },
      ],
    });
    expect(JSON.stringify(result)).not.toContain("HISTORICAL");
  });

  it.each(["cycle", "badPersist", "duplicatePersist", "badLength", "encrypted"] as const)(
    "fails closed for %s instead of scanning raw historical records",
    async (key) => {
      await expect(preview(presentation({ [key]: true }))).rejects.toThrow(/legacy PPT/);
    },
  );

  it.each([{ depth: 40 }, { records: 100001 }, { text: "x".repeat(120001) }])(
    "bounds nested containers, records and extracted text",
    async (options) => {
      await expect(preview(presentation(options))).rejects.toThrow(/budget|depth/);
    },
  );

  it.each([
    ["DIFAT", (bytes: Buffer) => bytes.writeUInt32LE(1, 72)],
    ["major version", (bytes: Buffer) => bytes.writeUInt16LE(4, 26)],
    ["huge FAT count", (bytes: Buffer) => bytes.writeUInt32LE(0xffffffff, 44)],
    ["huge mini FAT count", (bytes: Buffer) => bytes.writeUInt32LE(0xffffffff, 64)],
    [
      "directory cycle",
      (bytes: Buffer) => bytes.writeUInt32LE(0, (bytes.readUInt32LE(48) + 1) * 512 + 76),
    ],
    [
      "huge stream declaration",
      (bytes: Buffer) => bytes.writeUInt32LE(0xffffffff, (bytes.readUInt32LE(48) + 1) * 512 + 120),
    ],
    [
      "FAT chain cycle",
      (bytes: Buffer) =>
        bytes.writeUInt32LE(
          bytes.readUInt32LE(48),
          (bytes.readUInt32LE(76) + 1) * 512 + bytes.readUInt32LE(48) * 4,
        ),
    ],
    [
      "mini stream cycle",
      (bytes: Buffer) => {
        const directory = (bytes.readUInt32LE(48) + 1) * 512;
        for (let offset = directory; offset < directory + 512; offset += 128) {
          const nameLength = bytes.readUInt16LE(offset + 64);
          if (bytes.toString("utf16le", offset, offset + nameLength - 2) !== "Current User")
            continue;
          const start = bytes.readUInt32LE(offset + 116);
          bytes.writeUInt32LE(start, (bytes.readUInt32LE(60) + 1) * 512 + start * 4);
          return;
        }
        throw new Error("Synthetic Current User fixture is missing");
      },
    ],
  ] as const)("validates CFB metadata before allocation: %s", async (_name, mutate) => {
    const bytes = presentation();
    mutate(bytes);
    await expect(preview(bytes)).rejects.toThrow(/OLE/);
  });

  it("rejects oversized legacy input before creating a worker", async () => {
    await expect(preview(Buffer.alloc(8 * 1024 * 1024 + 1))).rejects.toThrow("8 MiB");
  });
});
