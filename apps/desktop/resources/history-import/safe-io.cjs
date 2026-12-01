const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { Readable } = require('node:stream');
const { finished } = require('node:stream/promises');
const { pathToFileURL } = require('node:url');
const { TextDecoder } = require('node:util');

const FILE_LIMIT = 32 * 1024 * 1024;
const DATABASE_LIMIT = 128 * 1024 * 1024;
const SCAN_LIMIT = 10 * 1024 * 1024 * 1024;
const ENTRY_LIMIT = 1_000_000;
const ZSTD_FRAME_LIMIT = 50_000_000;
const SNAPSHOT_LIMIT = 10 * 1024 * 1024 * 1024;
const FILE_LINE_LIMIT = 50_000_000;
const SOURCE_LINE_LIMIT = 50_000_000;
const LEGACY_TEXT_LINE_LIMIT = 100_000;
const MAX_LINE_BYTES = 8 * 1024 * 1024;
const SNAPSHOT_COUNT_LIMIT = 64;
const SNAPSHOT_COPY_LIMIT = 10 * 1024 * 1024 * 1024;

function historyError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function zstdFrameEnd(buffer, start) {
  let offset = start;
  const requireBytes = count => {
    if (count > buffer.length - offset) throw new Error('Incomplete Zstandard history frame.');
  };
  requireBytes(4);
  const magic = buffer.readUInt32LE(offset);
  offset += 4;
  if (magic >= 0x184d2a50 && magic <= 0x184d2a5f) {
    requireBytes(4);
    const size = buffer.readUInt32LE(offset);
    offset += 4;
    requireBytes(size);
    return { end: offset + size, skippable: true };
  }
  if (magic !== 0xfd2fb528) throw new Error('Invalid Zstandard history frame.');
  requireBytes(1);
  const descriptor = buffer[offset++];
  if (descriptor & 0x18) throw new Error('Invalid Zstandard history header.');
  const singleSegment = (descriptor & 0x20) !== 0;
  const checksum = (descriptor & 0x04) !== 0;
  const dictionaryFlag = descriptor & 0x03;
  const dictionaryBytes = dictionaryFlag === 3 ? 4 : dictionaryFlag;
  const contentSizeFlag = descriptor >>> 6;
  const contentSizeBytes = contentSizeFlag === 0 ? (singleSegment ? 1 : 0) : 1 << contentSizeFlag;
  const headerBytes = (singleSegment ? 0 : 1) + dictionaryBytes + contentSizeBytes;
  requireBytes(headerBytes);
  offset += headerBytes;
  for (;;) {
    requireBytes(3);
    const block = buffer.readUIntLE(offset, 3);
    offset += 3;
    const type = (block >>> 1) & 0x03;
    if (type === 3) throw new Error('Invalid Zstandard history block.');
    const size = type === 1 ? 1 : block >>> 3;
    requireBytes(size);
    offset += size;
    if (block & 1) break;
  }
  if (checksum) { requireBytes(4); offset += 4; }
  return { end: offset, skippable: false };
}

function validPath(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 4096 || value.includes('\0') || !path.isAbsolute(value)) return false;
  if (process.platform !== 'win32') return !value.startsWith('//');
  if (!/^[A-Za-z]:[\\/]/.test(value)) return false;
  if (/^[\\/]{2}/.test(value) || /^[\\/](?:\?\?|Device|GLOBALROOT|DosDevices)[\\/]/i.test(value)) return false;
  const rest = /^[A-Za-z]:/.test(value) ? value.slice(2) : value;
  return !rest.includes(':') && !rest.split(/[\\/]/).some(part => /^(?:con|prn|aux|nul|com[1-9\u00b9\u00b2\u00b3]|lpt[1-9\u00b9\u00b2\u00b3])(?:\.|$)/i.test(part.replace(/[ .]+$/, '')));
}

function sameFile(left, right) {
  return !!left && !!right && left.dev === right.dev && left.ino === right.ino && left.size === right.size && left.mtimeMs === right.mtimeMs && left.ctimeMs === right.ctimeMs;
}

function inspect(file, limit = Number.MAX_SAFE_INTEGER) {
  if (!validPath(file)) throw new Error('Unsupported history path.');
  const absolute = path.resolve(file);
  const ancestors = [];
  for (let current = absolute;; current = path.dirname(current)) {
    ancestors.push(current);
    if (path.dirname(current) === current) break;
  }
  ancestors.reverse();
  for (let index = 0; index < ancestors.length; index++) {
    let info;
    try { info = fs.lstatSync(ancestors[index]); }
    catch (error) { if (error.code === 'ENOENT') return null; throw historyError('HISTORY_PATH_UNREADABLE', 'History path is unreadable.'); }
    if (info.isSymbolicLink() || (index < ancestors.length - 1 && !info.isDirectory())) throw historyError('HISTORY_PATH_LINKED', 'Linked history paths are not supported.');
    if (index === ancestors.length - 1) {
      if (!info.isFile() && !info.isDirectory()) throw new Error('Unsupported history file.');
      if (info.isFile() && info.nlink > 1) throw historyError('HISTORY_PATH_LINKED', 'History file exceeds limits or is linked.');
      if (info.isFile() && info.size > limit) throw historyError('HISTORY_FILE_TOO_LARGE', 'History file exceeds limits or is linked.');
      return info;
    }
  }
  return null;
}

function createSafeIo(options = {}) {
  const readLimit = options.readLimit ?? SCAN_LIMIT;
  const entryLimit = options.entryLimit ?? ENTRY_LIMIT;
  const sourceLineLimit = options.sourceLineLimit ?? SOURCE_LINE_LIMIT;
  const snapshotLimit = options.snapshotLimit ?? SNAPSHOT_COUNT_LIMIT;
  if (!Number.isSafeInteger(readLimit) || readLimit < 0 || readLimit > SCAN_LIMIT ||
      !Number.isSafeInteger(entryLimit) || entryLimit < 0 || entryLimit > ENTRY_LIMIT ||
      !Number.isSafeInteger(sourceLineLimit) || sourceLineLimit < 0 || sourceLineLimit > SOURCE_LINE_LIMIT ||
      (options.onProgress !== undefined && typeof options.onProgress !== 'function') ||
      !Number.isSafeInteger(snapshotLimit) || snapshotLimit < 0 || snapshotLimit > SNAPSHOT_COUNT_LIMIT) {
    throw new Error('Unsupported history scan budget.');
  }
  let bytesRead = 0;
  let entriesRead = 0;
  let byteLimitReached = false;
  let entryLimitReached = false;
  let linesReadTotal = 0;
  let lineLimitReached = false;
  let copiedBytes = 0;
  let lastProgressAt = 0;
  let lastProgressStage = '';
  const snapshots = [];
  let snapshotCount = 0;
  const snapshotBudget = options.snapshotBudget ?? { remainingBytes: SNAPSHOT_LIMIT };
  if (snapshotBudget.remainingCopyBytes === undefined) snapshotBudget.remainingCopyBytes = SNAPSHOT_COPY_LIMIT;
  if (!Number.isSafeInteger(snapshotBudget.remainingBytes) || snapshotBudget.remainingBytes < 0 || snapshotBudget.remainingBytes > SNAPSHOT_LIMIT ||
      !Number.isSafeInteger(snapshotBudget.remainingCopyBytes) || snapshotBudget.remainingCopyBytes < 0 || snapshotBudget.remainingCopyBytes > SNAPSHOT_COPY_LIMIT) {
    throw new Error('Unsupported history snapshot budget.');
  }
  const limits = {
    sessions: options.sessions ?? 100_000,
    messages: options.messages ?? 5_000_000,
    outputBytes: options.outputBytes ?? 64 * 1024 * 1024,
    readBytes: readLimit,
    entries: entryLimit,
  };
  const progress = stage => {
    if (!options.onProgress) return;
    const now = Date.now();
    if (stage === lastProgressStage && now - lastProgressAt < 100) return;
    lastProgressAt = now;
    lastProgressStage = stage;
    try { options.onProgress({ stage, bytesRead, entriesRead, copiedBytes }); }
    catch { /* Progress is advisory and cannot alter the scan. */ }
  };
  const charge = bytes => {
    if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > readLimit - bytesRead) {
      byteLimitReached = true;
      throw historyError('HISTORY_READ_BUDGET', 'History scan exceeds its read budget.');
    }
    bytesRead += bytes;
    progress('parse');
  };
  const readBytes = (file, maximum = readLimit) => {
    const before = inspect(file, FILE_LIMIT);
    if (!before?.isFile()) throw new Error('History file is missing.');
    if (before.size > maximum) throw historyError('HISTORY_READ_BUDGET', 'History file exceeds its allocated read budget.');
    charge(before.size);
    let descriptor;
    try {
      descriptor = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
      if (!sameFile(before, fs.fstatSync(descriptor))) throw new Error('History file changed.');
      const buffer = Buffer.alloc(before.size + 1);
      let length = 0;
      while (length < buffer.length) {
        const count = fs.readSync(descriptor, buffer, length, buffer.length - length, length);
        if (count === 0) break;
        length += count;
      }
      if (length !== before.size || !sameFile(before, fs.fstatSync(descriptor)) || !sameFile(before, inspect(file, FILE_LIMIT))) throw new Error('History file changed.');
      return buffer.subarray(0, length);
    } finally { if (descriptor !== undefined) fs.closeSync(descriptor); }
  };
  const decode = buffer => new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  const verifySnapshots = () => {
    for (const snapshot of snapshots) {
      for (const item of snapshot) {
        const after = inspect(item.file);
        if (Boolean(item.stat) !== Boolean(after) || (after && !sameFile(item.stat, after))) {
          throw historyError('HISTORY_SOURCE_CHANGED', 'History database changed between related snapshots.');
        }
      }
    }
  };
  const chargeRow = row => {
    if (row !== undefined) charge(Buffer.byteLength(JSON.stringify(row, (_key, value) => typeof value === 'bigint' ? value.toString() : value)));
    return row;
  };
  const meteredDatabase = database => new Proxy(database, {
    get(target, property) {
      if (property === 'prepare') return sql => {
        const statement = target.prepare(sql);
        return new Proxy(statement, {
          get(prepared, member) {
            if (member === 'get') return (...args) => chargeRow(prepared.get(...args));
            if (member === 'iterate') return function* (...args) {
              for (const row of prepared.iterate(...args)) yield chargeRow(row);
            };
            if (member === 'all') return (...args) => {
              const rows = [];
              for (const row of prepared.iterate(...args)) rows.push(chargeRow(row));
              return rows;
            };
            const value = Reflect.get(prepared, member, prepared);
            return typeof value === 'function' ? value.bind(prepared) : value;
          },
        });
      };
      const value = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  return {
    usage() { return { bytesRead, entriesRead, copiedBytes, byteLimitReached, entryLimitReached, lineLimitReached }; },
    limits() { return { ...limits }; },
    remaining() { return { readBytes: readLimit - bytesRead, entries: entryLimit - entriesRead }; },
    verifySnapshots,
    async exists(file) { return inspect(file) !== null; },
    async statPath(file) { const info = inspect(file); return info?.isFile() ? 'file' : info?.isDirectory() ? 'directory' : null; },
    async fileInfo(file) {
      const info = inspect(file);
      return info?.isFile() ? { size: info.size, mtimeMs: info.mtimeMs } : null;
    },
    async readText(file) { return decode(readBytes(file)); },
    async readJsonLines(file, onLine, settings = {}) {
      if (typeof onLine !== 'function') throw new Error('Invalid history line reader.');
      const before = inspect(file, SNAPSHOT_LIMIT);
      if (!before?.isFile()) throw historyError('HISTORY_FILE_MISSING', 'History file is missing.');
      const maxLineBytes = settings.maxLineBytes ?? MAX_LINE_BYTES;
      const requested = settings.maxBytes ?? readLimit;
      const requestedLines = settings.maxLines ?? FILE_LINE_LIMIT;
      if (!Number.isSafeInteger(maxLineBytes) || maxLineBytes < 1 || maxLineBytes > MAX_LINE_BYTES ||
          !Number.isSafeInteger(requested) || requested < 0 || requested > SCAN_LIMIT ||
          !Number.isSafeInteger(requestedLines) || requestedLines < 1 || requestedLines > FILE_LINE_LIMIT) throw new Error('Invalid history line budget.');
      const available = readLimit - bytesRead;
      const maxBytes = Math.min(requested, available, before.size);
      const maxLines = Math.min(requestedLines, sourceLineLimit - linesReadTotal);
      let descriptor;
      let offset = 0;
      let consumed = 0;
      let linesRead = 0;
      let skippedLines = 0;
      let lineSize = 0;
      let pieces = [];
      let skipping = false;
      let stopped = false;
      const deliver = async terminated => {
        linesRead++;
        linesReadTotal++;
        if (skipping) skippedLines++;
        else {
          const text = decode(Buffer.concat(pieces, lineSize)).replace(/\r$/, '');
          if (await onLine(text, linesRead, { terminated }) === false) stopped = true;
        }
        if (linesRead >= maxLines) stopped = true;
        pieces = [];
        lineSize = 0;
        skipping = false;
      };
      try {
        descriptor = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
        if (!sameFile(before, fs.fstatSync(descriptor))) throw historyError('HISTORY_SOURCE_CHANGED', 'History file changed.');
        while (offset < maxBytes && !stopped && maxLines > 0) {
          const chunk = Buffer.allocUnsafe(Math.min(64 * 1024, maxBytes - offset));
          const count = fs.readSync(descriptor, chunk, 0, chunk.length, offset);
          if (!count) throw historyError('HISTORY_SOURCE_CHANGED', 'History file changed.');
          charge(count);
          offset += count;
          let start = 0;
          while (start < count && !stopped) {
            const newline = chunk.indexOf(10, start);
            const end = newline >= 0 && newline < count ? newline : count;
            lineSize += end - start;
            if (lineSize > maxLineBytes) { skipping = true; pieces = []; }
            else if (!skipping) pieces.push(chunk.subarray(start, end));
            if (end < count) {
              consumed = offset - count + end + 1;
              await deliver(true);
            }
            start = end + 1;
          }
        }
        if (!stopped && maxLines > 0 && offset === before.size && (lineSize || skipping)) {
          consumed = offset;
          await deliver(false);
        }
        if (!sameFile(before, fs.fstatSync(descriptor)) || !sameFile(before, inspect(file))) throw historyError('HISTORY_SOURCE_CHANGED', 'History file changed.');
        const truncated = offset < before.size || (stopped && consumed < before.size);
        if (truncated && linesRead >= maxLines) lineLimitReached = true;
        if (truncated && maxBytes === available && offset >= maxBytes) byteLimitReached = true;
        return { bytesRead: offset, linesRead, skippedLines, truncated };
      } finally { if (descriptor !== undefined) fs.closeSync(descriptor); }
    },
    async readZstdLines(file, onLine, settings = {}) {
      if (typeof onLine !== 'function') throw new Error('Invalid history line reader.');
      const zlib = require('node:zlib');
      if (typeof zlib.createZstdDecompress !== 'function') throw new Error('This runtime cannot read compressed history.');
      const before = inspect(file, SNAPSHOT_LIMIT);
      if (!before?.isFile()) throw historyError('HISTORY_FILE_MISSING', 'History file is missing.');
      const maxLineBytes = settings.maxLineBytes ?? MAX_LINE_BYTES;
      const requested = settings.maxBytes ?? readLimit;
      const requestedLines = settings.maxLines ?? FILE_LINE_LIMIT;
      if (!Number.isSafeInteger(maxLineBytes) || maxLineBytes < 1 || maxLineBytes > MAX_LINE_BYTES ||
          !Number.isSafeInteger(requested) || requested < 0 || requested > SCAN_LIMIT ||
          !Number.isSafeInteger(requestedLines) || requestedLines < 1 || requestedLines > FILE_LINE_LIMIT) throw new Error('Invalid history line budget.');
      const startBytes = bytesRead;
      const maxBytes = Math.min(requested, readLimit - bytesRead);
      const maxLines = Math.min(requestedLines, sourceLineLimit - linesReadTotal);
      let descriptor;
      let source;
      let decoder;
      let offset = 0;
      let linesRead = 0;
      let skippedLines = 0;
      let lineSize = 0;
      let pieces = [];
      let skipping = false;
      let stopped = false;
      let budgetStopped = false;
      let completed = false;
      const remaining = () => Math.max(0, maxBytes - (bytesRead - startBytes));
      const deliver = async terminated => {
        linesRead++;
        linesReadTotal++;
        if (skipping) skippedLines++;
        else {
          const text = decode(Buffer.concat(pieces, lineSize)).replace(/\r$/, '');
          if (await onLine(text, linesRead, { terminated }) === false) stopped = true;
        }
        if (linesRead >= maxLines) stopped = true;
        pieces = [];
        lineSize = 0;
        skipping = false;
      };
      const consume = async chunk => {
        let start = 0;
        while (start < chunk.length && !stopped) {
          const newline = chunk.indexOf(10, start);
          const end = newline < 0 ? chunk.length : newline;
          lineSize += end - start;
          if (lineSize > maxLineBytes) { skipping = true; pieces = []; }
          else if (!skipping) pieces.push(chunk.subarray(start, end));
          if (end < chunk.length) await deliver(true);
          start = end + 1;
        }
      };
      try {
        descriptor = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
        if (!sameFile(before, fs.fstatSync(descriptor))) throw historyError('HISTORY_SOURCE_CHANGED', 'History file changed.');
        if (!maxLines && before.size) {
          lineLimitReached = true;
          return { bytesRead: 0, linesRead: 0, skippedLines: 0, truncated: true };
        }
        const budgetStop = new Error('Compressed history read budget exhausted.');
        const readExact = size => {
          if (size > before.size - offset) throw new Error('Incomplete Zstandard history frame.');
          if (size > remaining()) { budgetStopped = true; throw budgetStop; }
          const data = Buffer.allocUnsafe(size);
          for (let read = 0; read < size;) {
            const count = fs.readSync(descriptor, data, read, size - read, offset);
            if (!count) throw historyError('HISTORY_SOURCE_CHANGED', 'History file changed.');
            offset += count;
            read += count;
            charge(count);
          }
          return data;
        };
        function* frameChunks(magic) {
          yield magic;
          const field = readExact(1);
          yield field;
          const descriptor = field[0];
          if (descriptor & 0x18) throw new Error('Invalid Zstandard history header.');
          const singleSegment = (descriptor & 0x20) !== 0;
          const dictionaryFlag = descriptor & 0x03;
          const dictionaryBytes = dictionaryFlag === 3 ? 4 : dictionaryFlag;
          const contentSizeFlag = descriptor >>> 6;
          const contentSizeBytes = contentSizeFlag === 0 ? (singleSegment ? 1 : 0) : 1 << contentSizeFlag;
          const headerBytes = (singleSegment ? 0 : 1) + dictionaryBytes + contentSizeBytes;
          if (headerBytes) yield readExact(headerBytes);
          for (;;) {
            const blockHeader = readExact(3);
            yield blockHeader;
            const block = blockHeader.readUIntLE(0, 3);
            const type = (block >>> 1) & 0x03;
            if (type === 3) throw new Error('Invalid Zstandard history block.');
            let size = type === 1 ? 1 : block >>> 3;
            while (size) {
              const count = Math.min(size, 64 * 1024);
              yield readExact(count);
              size -= count;
            }
            if (block & 1) break;
          }
          if (descriptor & 0x04) yield readExact(4);
        }
        const windowParam = zlib.constants.ZSTD_d_windowLogMax;
        try {
          let frames = 0;
          let decodedFrames = 0;
          while (offset < before.size && !stopped && !budgetStopped) {
            if (++frames > ZSTD_FRAME_LIMIT) throw new Error('Compressed history exceeds its frame budget.');
            const magic = readExact(4);
            const value = magic.readUInt32LE(0);
            if (value >= 0x184d2a50 && value <= 0x184d2a5f) {
              let size = readExact(4).readUInt32LE(0);
              while (size) {
                const count = Math.min(size, 64 * 1024);
                readExact(count);
                size -= count;
              }
              continue;
            }
            if (value !== 0xfd2fb528) throw new Error('Invalid Zstandard history frame.');
            source = Readable.from(frameChunks(magic), { objectMode: false, highWaterMark: 64 * 1024 });
            decoder = zlib.createZstdDecompress({
              chunkSize: 64 * 1024,
              ...(typeof windowParam === 'number' ? { params: { [windowParam]: 27 } } : {}),
            });
            const currentDecoder = decoder;
            source.on('error', error => currentDecoder.destroy(error));
            source.pipe(decoder);
            try {
              for await (const chunk of decoder) {
                const count = Math.min(chunk.length, remaining());
                if (count) {
                  charge(count);
                  await consume(chunk.subarray(0, count));
                }
                if (count < chunk.length) { budgetStopped = true; break; }
                if (stopped) break;
              }
              if (!budgetStopped && !stopped) {
                await finished(source);
                decodedFrames++;
              }
            } finally {
              source.destroy();
              decoder.destroy();
              await Promise.allSettled([finished(source), finished(decoder)]);
              source = undefined;
              decoder = undefined;
            }
          }
          completed = !budgetStopped && !stopped && offset === before.size;
          if (completed && !decodedFrames) throw new Error('Compressed history contains no data frames.');
        } catch (error) {
          if (error !== budgetStop) throw error;
          budgetStopped = true;
        }
        if (completed && (lineSize || skipping)) await deliver(false);
        const truncated = budgetStopped || !completed || stopped && !completed;
        if (truncated && linesRead >= maxLines) lineLimitReached = true;
        if (truncated && budgetStopped && maxBytes === readLimit - startBytes) byteLimitReached = true;
        return { bytesRead: offset, linesRead, skippedLines, truncated };
      } finally {
        if (source) source.destroy();
        if (decoder) decoder.destroy();
        await Promise.allSettled([source && finished(source), decoder && finished(decoder)].filter(Boolean));
        try {
          if (descriptor !== undefined && (!sameFile(before, fs.fstatSync(descriptor)) || !sameFile(before, inspect(file)))) {
            throw historyError('HISTORY_SOURCE_CHANGED', 'History file changed.');
          }
        } finally { if (descriptor !== undefined) fs.closeSync(descriptor); }
      }
    },
    async readZstdText(file, settings = {}) {
      const zlib = require('node:zlib');
      if (typeof zlib.zstdDecompressSync !== 'function') throw new Error('This runtime cannot read compressed history.');
      const maximum = settings.maxBytes ?? readLimit;
      if (!Number.isSafeInteger(maximum) || maximum < 0 || maximum > SCAN_LIMIT) throw new Error('Invalid compressed history budget.');
      const available = Math.min(maximum, readLimit - bytesRead);
      const input = readBytes(file, available);
      const parts = [];
      let offset = 0;
      let frames = 0;
      let outputBytes = 0;
      let decodedFrames = 0;
      while (offset < input.length) {
        if (++frames > ZSTD_FRAME_LIMIT) throw new Error('Compressed history exceeds its frame budget.');
        const frame = zstdFrameEnd(input, offset);
        if (frame.end <= offset) throw new Error('Invalid Zstandard history frame.');
        if (!frame.skippable) {
          const part = zlib.zstdDecompressSync(input.subarray(offset, frame.end), {
            maxOutputLength: Math.min(FILE_LIMIT - outputBytes + 1, available - input.length - outputBytes + 1),
          });
          outputBytes += part.length;
          if (outputBytes > FILE_LIMIT) throw new Error('Compressed history exceeds its output budget.');
          if (input.length + outputBytes > available) throw historyError('HISTORY_READ_BUDGET', 'Compressed history exceeds its allocated read budget.');
          charge(part.length);
          parts.push(part);
          decodedFrames++;
        }
        offset = frame.end;
      }
      if (!decodedFrames) throw new Error('Compressed history contains no data frames.');
      const text = decode(Buffer.concat(parts, outputBytes));
      let count = 0;
      for (let offset = 0; offset < text.length;) {
        count++;
        if (count > LEGACY_TEXT_LINE_LIMIT || linesReadTotal >= sourceLineLimit) {
          lineLimitReached = true;
          throw historyError('HISTORY_LINE_BUDGET', 'Compressed history exceeds its record budget.');
        }
        linesReadTotal++;
        const newline = text.indexOf('\n', offset);
        offset = newline < 0 ? text.length : newline + 1;
      }
      return text;
    },
    async listFiles(directory, options = {}) {
      const maxDepth = options.depth ?? 0;
      if (!Number.isInteger(maxDepth) || maxDepth < 0 || maxDepth > 8) throw new Error('Unsupported history scan depth.');
      const onSkipped = typeof options.onSkipped === 'function' ? options.onSkipped : null;
      const result = [];
      let stopped = false;
      const visit = (current, depth) => {
        const before = inspect(current);
        if (!before) return;
        if (!before.isDirectory()) throw new Error('History directory is invalid.');
        const entries = [];
        const directory = fs.opendirSync(current);
        try {
          for (let entry; (entry = directory.readSync()) !== null;) {
            if (entriesRead >= entryLimit) {
              entryLimitReached = true;
              if (!onSkipped) throw new Error('History directory exceeds its entry budget.');
              onSkipped('entry_budget', current);
              stopped = true;
              break;
            }
            entriesRead++;
            progress('discover');
            entries.push(entry);
          }
        } finally { directory.closeSync(); }
        entries.sort((a, b) => a.name.localeCompare(b.name) * (options.order === 'desc' ? -1 : 1));
        for (const entry of entries) {
          const file = path.join(current, entry.name);
          const accepted = (!options.extensions || options.extensions.some(extension => entry.name.toLowerCase().endsWith(extension.toLowerCase()))) && (!options.names || options.names.includes(entry.name));
          if (entry.isSymbolicLink()) {
            if (!onSkipped) throw new Error('Linked history paths are not supported.');
            if (accepted || depth < maxDepth) onSkipped('link', file);
          }
          else if (entry.isDirectory() && depth < maxDepth && !stopped) {
            const previousLength = result.length;
            try { visit(file, depth + 1); }
            catch (error) {
              if (!onSkipped || !['EACCES', 'EPERM', 'ENOENT'].includes(error?.code) && error?.message !== 'History path is unreadable.' && error?.message !== 'Linked history paths are not supported.') throw error;
              result.length = previousLength;
              onSkipped('unsafe', file);
            }
          }
          else if (entry.isFile() && accepted) {
            try {
              if (!inspect(file)?.isFile()) throw new Error('History file changed.');
              result.push(file);
            } catch (error) {
              if (!onSkipped) throw error;
              onSkipped('unsafe', file);
            }
          } else if (!entry.isDirectory() && accepted) {
            if (!onSkipped) throw new Error('Unsupported history file.');
            onSkipped('unsafe', file);
          }
        }
        if (!sameFile(before, inspect(current))) throw new Error('History directory changed during scanning.');
      };
      visit(directory, 0);
      return result.sort((a, b) => a.localeCompare(b) * (options.order === 'desc' ? -1 : 1));
    },
    async readDatabase(file, callback) {
      const original = inspect(file, DATABASE_LIMIT);
      if (!original?.isFile()) throw new Error('History database is missing.');
      const sidecars = ['-wal', '-journal', '-shm'].map(suffix => ({ file: `${file}${suffix}`, stat: inspect(`${file}${suffix}`) }));
      if (sidecars[0].stat?.size || sidecars[1].stat?.size) throw new Error('Close the source Agent before importing its active history database.');
      charge(original.size + sidecars.reduce((sum, item) => sum + (item.stat?.size ?? 0), 0));
      const uri = pathToFileURL(file);
      uri.searchParams.set('immutable', '1');
      const { DatabaseSync } = require('node:sqlite');
      const database = new DatabaseSync(uri.href, { readOnly: true, allowExtension: false });
      try {
        database.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA busy_timeout=1000;');
        // Parsers provide fixed, bounded queries against verified ordinary tables.
        const value = await callback(database);
        if (!sameFile(original, inspect(file))) throw new Error('History database changed during scanning.');
        for (const sidecar of sidecars) {
          const after = inspect(sidecar.file);
          if (Boolean(sidecar.stat) !== Boolean(after) || (after && !sameFile(sidecar.stat, after))) throw new Error('History database journal changed during scanning.');
        }
        return value;
      } finally { database.close(); }
    },
    async readDatabaseSnapshot(file, callback) {
      if (snapshotCount >= snapshotLimit) throw historyError('HISTORY_SNAPSHOT_COUNT', 'History database snapshot count exceeds its budget.');
      snapshotCount++;
      verifySnapshots();
      const original = inspect(file, SNAPSHOT_LIMIT);
      if (!original?.isFile()) throw historyError('HISTORY_FILE_MISSING', 'History database is missing.');
      const journal = inspect(`${file}-journal`);
      if (journal?.size) throw historyError('HISTORY_DATABASE_JOURNAL', 'Close the source Agent before importing its active rollback journal.');
      inspect(`${file}-shm`);
      const parent = options.snapshotRoot ?? os.tmpdir();
      if (!inspect(parent)?.isDirectory()) throw new Error('Invalid history snapshot directory.');
      const directory = fs.mkdtempSync(path.join(parent, 'mingshen-history-snapshot-'));
      const copy = path.join(directory, 'history.db');
      let reservedBytes = 0;
      const copyStable = (source, destination, before) => {
        if (before.size > snapshotBudget.remainingBytes) throw historyError('HISTORY_SNAPSHOT_BUDGET', 'History database snapshot exceeds its disk budget.');
        if (before.size > snapshotBudget.remainingCopyBytes) throw historyError('HISTORY_SNAPSHOT_COPY_BUDGET', 'History database snapshots exceed their cumulative copy budget.');
        snapshotBudget.remainingBytes -= before.size;
        snapshotBudget.remainingCopyBytes -= before.size;
        reservedBytes += before.size;
        let input;
        let output;
        try {
          input = fs.openSync(source, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
          if (!sameFile(before, fs.fstatSync(input))) throw historyError('HISTORY_SOURCE_CHANGED', 'History database changed during snapshot.');
          output = fs.openSync(destination, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, 0o600);
          const buffer = Buffer.allocUnsafe(2 * 1024 * 1024);
          for (let offset = 0; offset < before.size;) {
            const count = fs.readSync(input, buffer, 0, Math.min(buffer.length, before.size - offset), offset);
            if (!count) throw historyError('HISTORY_SOURCE_CHANGED', 'History database changed during snapshot.');
            for (let written = 0; written < count;) {
              const countWritten = fs.writeSync(output, buffer, written, count - written);
              if (!countWritten) throw new Error('Unable to write history snapshot.');
              written += countWritten;
              copiedBytes += countWritten;
              progress('copy');
            }
            offset += count;
          }
          if (!sameFile(before, fs.fstatSync(input)) || !sameFile(before, inspect(source))) throw historyError('HISTORY_SOURCE_CHANGED', 'History database changed during snapshot.');
        } finally {
          if (output !== undefined) fs.closeSync(output);
          if (input !== undefined) fs.closeSync(input);
        }
      };
      let database;
      try {
        copyStable(file, copy, original);
        let wal;
        for (let attempt = 0; attempt < 2; attempt++) {
          wal = inspect(`${file}-wal`, SNAPSHOT_LIMIT);
          const reservationBeforeWal = reservedBytes;
          try {
            if (wal?.size) copyStable(`${file}-wal`, `${copy}-wal`, wal);
            if (!sameFile(original, inspect(file))) throw historyError('HISTORY_SOURCE_CHANGED', 'History database changed during snapshot.');
            const afterWal = inspect(`${file}-wal`);
            if (Boolean(wal) !== Boolean(afterWal) || (wal && !sameFile(wal, afterWal))) throw historyError('HISTORY_SOURCE_CHANGED', 'History database journal changed during snapshot.');
            break;
          } catch (error) {
            if (attempt || error.code !== 'HISTORY_SOURCE_CHANGED' || !sameFile(original, inspect(file))) throw error;
            try { fs.unlinkSync(`${copy}-wal`); }
            catch (cleanupError) { if (cleanupError.code !== 'ENOENT') throw cleanupError; }
            snapshotBudget.remainingBytes += reservedBytes - reservationBeforeWal;
            reservedBytes = reservationBeforeWal;
          }
        }
        const observed = [
          { file, stat: original },
          { file: `${file}-wal`, stat: wal },
          { file: `${file}-journal`, stat: journal },
        ];
        snapshots.push(observed);
        verifySnapshots();
        const { DatabaseSync } = require('node:sqlite');
        database = new DatabaseSync(copy, { readOnly: true, allowExtension: false });
        database.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA busy_timeout=1000; PRAGMA cache_size=-8192; PRAGMA mmap_size=0; BEGIN;');
        const value = await callback(meteredDatabase(database));
        verifySnapshots();
        return value;
      } finally {
        try { if (database) database.close(); }
        finally {
          const relative = path.relative(path.resolve(parent), directory);
          if (!relative || relative.startsWith('..') || path.isAbsolute(relative) || !path.basename(directory).startsWith('mingshen-history-snapshot-')) throw new Error('Unsafe history snapshot cleanup.');
          try {
            fs.rmSync(directory, { recursive: true, force: true, maxRetries: 0 });
            snapshotBudget.remainingBytes += reservedBytes;
          }
          catch (error) { if (!['EBUSY', 'EPERM', 'EACCES', 'ENOTEMPTY'].includes(error.code)) throw error; }
        }
      }
    },
  };
}

module.exports = { createSafeIo, validPath };
