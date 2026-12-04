// Narrow read-only MS-CFB / MS-PPT parser. Never scans historical stream text.
// Unsupported layouts, containers and encryption fail closed in the document worker.
const MAX_BYTES = 8 * 1024 * 1024;
const MAX_TEXT = 120000;
const END = 0xfffffffe, FREE = 0xffffffff, FAT = 0xfffffffd;
const fail = reason => { throw Error(`Unsupported or malformed legacy PPT: ${reason}. Open this document in its system application.`); };

function powerpointStreams(bytes) {
  if (bytes.length < 512 || bytes.length > MAX_BYTES || bytes.length % 512 || !bytes.subarray(0, 8).equals(Buffer.from('d0cf11e0a1b11ae1', 'hex'))) fail('OLE signature or 8 MiB size limit');
  if (bytes.readUInt16LE(26) !== 3 || bytes.readUInt16LE(28) !== 0xfffe || bytes.readUInt16LE(30) !== 9 || bytes.readUInt16LE(32) !== 6 || bytes.readUInt32LE(40) || bytes.readUInt32LE(56) !== 4096) fail('unsupported OLE header');
  if (bytes.readUInt32LE(72) || ![END, FREE].includes(bytes.readUInt32LE(68))) fail('extended OLE DIFAT is not supported');
  const sectorCount = bytes.length / 512 - 1, fatCount = bytes.readUInt32LE(44);
  if (!fatCount || fatCount > Math.min(109, Math.ceil(sectorCount / 128))) fail('OLE FAT count');
  const sector = id => {
    if (!Number.isInteger(id) || id < 0 || id >= sectorCount) fail('OLE sector address');
    return bytes.subarray((id + 1) * 512, (id + 2) * 512);
  };
  const fat = [], occupied = new Set(), fatIds = [];
  for (let index = 0; index < 109; index++) {
    const id = bytes.readUInt32LE(76 + index * 4);
    if (index >= fatCount) { if (id !== FREE) fail('unexpected OLE FAT reference'); continue; }
    if (occupied.has(id)) fail('duplicate OLE FAT sector');
    const body = sector(id); occupied.add(id); fatIds.push(id);
    for (let offset = 0; offset < 512; offset += 4) fat.push(body.readUInt32LE(offset));
  }
  if (fat.length < sectorCount || fatIds.some(id => fat[id] !== FAT)) fail('OLE FAT capacity or marker');
  for (const id of fat.slice(0, sectorCount)) if (id >= sectorCount && ![FREE, END, FAT].includes(id)) fail('OLE FAT address');
  const chain = (start, maximum, label) => {
    const ids = [], seen = new Set();
    for (let id = start; id !== END;) {
      if (id === FREE || id >= sectorCount || seen.has(id) || occupied.has(id) || ids.length >= maximum) fail(`${label} chain`);
      seen.add(id); ids.push(id); id = fat[id];
    }
    for (const id of ids) occupied.add(id);
    return ids;
  };
  const materialize = (ids, size) => {
    const result = Buffer.alloc(size);
    for (let index = 0; index < ids.length && index * 512 < size; index++) sector(ids[index]).copy(result, index * 512, 0, Math.min(512, size - index * 512));
    return result;
  };
  const directoryIds = chain(bytes.readUInt32LE(48), 1024, 'OLE directory');
  if (!directoryIds.length) fail('missing OLE directory');
  const directory = materialize(directoryIds, directoryIds.length * 512), entries = [];
  for (let offset = 0; offset < directory.length; offset += 128) {
    const type = directory[offset + 66], nameLength = directory.readUInt16LE(offset + 64);
    if (!type) { entries.push(null); continue; }
    if (![1, 2, 5].includes(type) || nameLength < 2 || nameLength > 64 || nameLength % 2 || directory.readUInt16LE(offset + nameLength - 2)) fail('OLE directory entry');
    const size = directory.readUInt32LE(offset + 120);
    if (directory.readUInt32LE(offset + 124) || size > MAX_BYTES) fail('OLE stream size');
    entries.push({ type, name: directory.toString('utf16le', offset, offset + nameLength - 2), size, start: directory.readUInt32LE(offset + 116), left: directory.readUInt32LE(offset + 68), right: directory.readUInt32LE(offset + 72), child: directory.readUInt32LE(offset + 76) });
  }
  const root = entries[0];
  if (!root || root.type !== 5 || entries.slice(1).some(entry => entry?.type === 5)) fail('OLE root entry');
  const visited = new Set([0]), rootChildren = [];
  const visit = (id, depth, topLevel) => {
    if (id === FREE) return;
    if (depth > 64 || !entries[id] || visited.has(id)) fail('OLE directory graph');
    const entry = entries[id]; visited.add(id);
    visit(entry.left, depth + 1, topLevel);
    if (topLevel) rootChildren.push(entry);
    if (entry.type === 2 && entry.child !== FREE) fail('OLE stream child');
    if (entry.type === 1) visit(entry.child, depth + 1, false);
    visit(entry.right, depth + 1, topLevel);
  };
  if (root.left !== FREE || root.right !== FREE) fail('OLE root siblings');
  visit(root.child, 0, true);
  if (entries.some((entry, id) => entry && !visited.has(id))) fail('unreachable OLE directory entry');
  const regular = entry => {
    if (!entry.size) { if (![END, FREE].includes(entry.start)) fail('empty OLE stream chain'); return []; }
    const expected = Math.ceil(entry.size / 512), ids = chain(entry.start, expected, 'OLE stream');
    if (ids.length !== expected) fail('truncated OLE stream');
    return ids;
  };
  const rootIds = regular(root), miniCount = Math.ceil(root.size / 64), miniFatCount = bytes.readUInt32LE(64);
  if (miniFatCount > Math.ceil(miniCount / 128)) fail('OLE mini FAT count');
  const miniFatStart = bytes.readUInt32LE(60);
  const miniFatIds = miniFatCount ? chain(miniFatStart, miniFatCount, 'OLE mini FAT') : [];
  if ((!miniFatCount && ![END, FREE].includes(miniFatStart)) || miniFatIds.length !== miniFatCount) fail('OLE mini FAT chain length');
  const miniFat = [], miniUsed = new Set(), regularPlans = new Map(), miniPlans = new Map();
  for (const id of miniFatIds) { const body = sector(id); for (let offset = 0; offset < 512; offset += 4) miniFat.push(body.readUInt32LE(offset)); }
  for (const entry of entries) {
    if (entry?.type !== 2) continue;
    if (entry.size >= 4096 || !entry.size) { regularPlans.set(entry, regular(entry)); continue; }
    const expected = Math.ceil(entry.size / 64), ids = [];
    for (let id = entry.start; id !== END;) {
      if (id >= miniCount || id >= miniFat.length || miniUsed.has(id) || ids.length >= expected) fail('OLE mini stream chain');
      miniUsed.add(id); ids.push(id); id = miniFat[id];
    }
    if (ids.length !== expected) fail('truncated OLE mini stream');
    miniPlans.set(entry, ids);
  }
  // Only the two required streams are allocated, after every chain and directory is bounded.
  let miniStream;
  const read = name => {
    const matches = rootChildren.filter(entry => entry.type === 2 && entry.name.toLowerCase() === name.toLowerCase());
    if (matches.length !== 1) fail(`missing or ambiguous ${name}`);
    const entry = matches[0];
    if (regularPlans.has(entry)) return materialize(regularPlans.get(entry), entry.size);
    miniStream ??= materialize(rootIds, root.size);
    const result = Buffer.alloc(entry.size);
    for (const [index, id] of miniPlans.get(entry).entries()) {
      const length = Math.min(64, entry.size - index * 64);
      if (id * 64 + length > miniStream.length) fail('truncated OLE mini stream storage');
      miniStream.copy(result, index * 64, id * 64, id * 64 + length);
    }
    return result;
  };
  return { data: read('PowerPoint Document'), current: read('Current User') };
}

module.exports = function legacyPowerpointPreview(bytes) {
  const { data, current } = powerpointStreams(bytes);
  let count = 0, totalText = 0;
  const record = (buffer, offset, end = buffer.length) => {
    if (++count > 100000) fail('record budget');
    if (!Number.isSafeInteger(offset) || offset < 0 || offset + 8 > end) fail('record header');
    const header = buffer.readUInt16LE(offset), type = buffer.readUInt16LE(offset + 2), length = buffer.readUInt32LE(offset + 4);
    if (length > end - offset - 8) fail('record length');
    if (type === 0x2f14) fail('encrypted record');
    return { version: header & 15, instance: header >>> 4, type, body: buffer.subarray(offset + 8, offset + 8 + length), end: offset + 8 + length };
  };
  const children = function* (body) { for (let offset = 0; offset < body.length;) { const item = record(body, offset); yield item; offset = item.end; } };
  const u32 = (body, offset) => { if (offset + 4 > body.length) fail('short atom'); return body.readUInt32LE(offset); };
  const user = record(current, 0);
  if (user.type !== 0x0ff6 || user.version || user.instance || user.body.length < 24 || u32(user.body, 0) !== 20 || u32(user.body, 4) !== 0xe391c05f) fail('CurrentUserAtom or encryption');
  const persist = new Map(), seenEdits = new Set();
  let offset = u32(user.body, 8), documentId;
  if (!offset) fail('missing current edit');
  while (offset) {
    if (seenEdits.has(offset) || seenEdits.size >= 128) fail('edit cycle or budget');
    seenEdits.add(offset);
    const edit = record(data, offset);
    if (edit.type !== 0x0ff5 || edit.version || ![28, 32].includes(edit.body.length)) fail('UserEditAtom');
    if (edit.body.length === 32 && u32(edit.body, 28)) fail('encrypted edit');
    documentId ??= u32(edit.body, 16);
    const directory = record(data, u32(edit.body, 12));
    if (directory.type !== 0x1772 || directory.version || directory.instance) fail('PersistDirectoryAtom');
    const directoryIds = new Set();
    for (let position = 0; position < directory.body.length;) {
      const head = u32(directory.body, position), first = head & 0xfffff, size = head >>> 20; position += 4;
      if (!first || !size || first + size > 0x100000 || position + size * 4 > directory.body.length) fail('persist range');
      for (let n = 0; n < size; n++, position += 4) { const id = first + n, address = u32(directory.body, position); if (directoryIds.has(id)) fail('duplicate persist id'); if (directoryIds.size >= 20000) fail('directory persist budget'); directoryIds.add(id); if (address + 8 > data.length) fail('persist address'); if (!persist.has(id)) persist.set(id, address); }
      if (persist.size > 20000) fail('persist count');
    }
    const previous = u32(edit.body, 8);
    if (previous && previous >= offset) fail('nonhistorical edit link');
    offset = previous;
  }
  const live = (id, type) => { if (!persist.has(id)) fail('unresolved live persist'); const value = record(data, persist.get(id)); if (value.type !== type || value.version !== 15) fail('wrong live container'); return value; };
  const document = live(documentId, 0x03e8);
  let slideList;
  for (const child of children(document.body)) if (child.type === 0x0ff0 && child.instance === 0) { if (slideList || child.version !== 15) fail('ambiguous slide list'); slideList = child; }
  const slides = [], ids = new Set();
  let slide, pending;
  const flush = () => {
    if (!pending || !slide) return;
    const paragraphs = pending.text.replace(/\u0000+$/g, '').split(/[\r\v]/).filter(text => text.length);
    if ((pending.type === 0 || pending.type === 6) && paragraphs.length && !slide.title) slide.title = paragraphs[0];
    if (slide.paragraphs.length + paragraphs.length > 10000) fail('paragraph budget');
    slide.paragraphs.push(...paragraphs); pending = undefined;
  };
  const textAtom = item => {
    if (item.type === 0x0f9f) { flush(); pending = { type: u32(item.body, 0), text: '' }; }
    else if (item.type === 0x0fa0 || item.type === 0x0fa8) {
      if (item.type === 0x0fa0 && item.body.length % 2) fail('odd Unicode text');
      const text = item.body.toString(item.type === 0x0fa0 ? 'utf16le' : 'latin1');
      totalText += text.length; if (totalText > MAX_TEXT) fail('text budget');
      pending ??= { type: 1, text: '' }; pending.text += text;
    }
  };
  const walk = (body, depth) => {
    if (depth > 32) fail('container depth');
    for (const item of children(body)) {
      if ([0x03f0, 0x03f8, 0x0fc9, 0x1011, 0x1015].includes(item.type)) continue;
      if (item.version === 15) walk(item.body, depth + 1); else textAtom(item);
    }
  };
  const finish = () => { if (!slide) return; flush(); const container = live(slide.persistId, 0x03ee); walk(container.body, 0); flush(); slide.title ||= slide.paragraphs[0] || `Slide ${slide.page}`; delete slide.persistId; slides.push(slide); };
  if (slideList) for (const item of children(slideList.body)) {
    if (item.type === 0x03f3) {
      finish();
      if (item.body.length !== 20 || slides.length >= 200) fail('slide count or atom');
      const id = u32(item.body, 12); if (!id || ids.has(id)) fail('duplicate slide id'); ids.add(id);
      slide = { page: slides.length + 1, persistId: u32(item.body, 0), title: '', paragraphs: [] };
    } else { if (!slide && [0x0f9f, 0x0fa0, 0x0fa8].includes(item.type)) fail('orphan text'); if (slide) textAtom(item); }
  }
  finish();
  return {
    format: 'PPT', text: slides.map(slide => `# ${slide.page}: ${slide.title}\n${slide.paragraphs.join('\n')}`).join('\n').slice(0, MAX_TEXT),
    document: { kind: 'presentation', totalPages: slides.length, slides },
    warnings: ['Legacy PPT preview is read-only active-slide text and page order, not original slide layout, images, charts, tables, notes, animation or embedded objects. Only bounded unencrypted OLE v3 files up to 8 MiB are supported; unsupported documents require their system application.'],
  };
};
