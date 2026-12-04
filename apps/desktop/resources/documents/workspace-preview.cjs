const newline = String.fromCharCode(10);
const WORD = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const DRAWING = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const PRESENTATION = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const RELATIONSHIP = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const ODF_OFFICE = 'urn:oasis:names:tc:opendocument:xmlns:office:1.0';
const ODF_DRAWING = 'urn:oasis:names:tc:opendocument:xmlns:drawing:1.0';
const ODF_TEXT = 'urn:oasis:names:tc:opendocument:xmlns:text:1.0';
const ODF_PRESENTATION = 'urn:oasis:names:tc:opendocument:xmlns:presentation:1.0';
const MAX_TEXT = 120000;

function parseXml(xml, requireApp) {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw Error('Active XML declarations are not supported.');
  const { DOMParser } = requireApp('@xmldom/xmldom');
  return new DOMParser({ errorHandler: { warning() {}, error(message) { throw Error(message); }, fatalError(message) { throw Error(message); } } }).parseFromString(xml, 'text/xml');
}

function descendants(node, namespace, localName) {
  return Array.from(node.getElementsByTagNameNS(namespace, localName));
}

function children(node, namespace, localName) {
  return Array.from(node.childNodes || []).filter(child => child.namespaceURI === namespace && child.localName === localName);
}

function runs(node, namespace) {
  return descendants(node, namespace, 't').map(run => run.textContent || '').join('');
}

function wordPreview(bytes, requireApp, safeArchive) {
  const archive = safeArchive(bytes);
  if (!archive['word/document.xml']) throw Error('Invalid DOCX: word/document.xml is missing.');
  const source = parseXml(Buffer.from(archive['word/document.xml']).toString('utf8'), requireApp);
  const body = descendants(source, WORD, 'body')[0];
  if (!body) throw Error('Invalid DOCX: document body is missing.');
  const blocks = [];
  let remaining = MAX_TEXT, cells = 0, limited = false;
  const take = value => {
    const result = value.slice(0, Math.max(0, remaining));
    remaining -= result.length;
    if (result.length < value.length) limited = true;
    return result;
  };
  const visit = node => {
    for (const child of Array.from(node.childNodes || [])) {
      if (remaining <= 0 || blocks.length >= 500) { limited = true; break; }
      if (child.namespaceURI === WORD && child.localName === 'p') {
        blocks.push({ type: 'paragraph', text: take(runs(child, WORD)) });
      } else if (child.namespaceURI === WORD && child.localName === 'tbl') {
        const rows = [], sourceRows = children(child, WORD, 'tr');
        for (const row of sourceRows.slice(0, 200)) {
          if (remaining <= 0 || cells >= 10000) { limited = true; break; }
          const sourceCells = children(row, WORD, 'tc');
          if (sourceCells.length > 40) limited = true;
          rows.push(sourceCells.slice(0, 40).map(cell => {
            cells++;
            return take(descendants(cell, WORD, 'p').map(paragraph => runs(paragraph, WORD)).join(newline));
          }));
        }
        if (sourceRows.length > rows.length) limited = true;
        blocks.push({ type: 'table', rows });
      } else visit(child);
    }
  };
  visit(body);
  const text = blocks.map(block => block.type === 'paragraph' ? block.text : block.rows.map(row => row.join(String.fromCharCode(9))).join(newline)).join(newline);
  return {
    format: 'DOCX', text, document: { kind: 'word', blocks },
    warnings: [
      'Word preview preserves paragraph and table order, not pagination, images, merged-cell geometry, fields or equation layout.',
      ...(limited ? ['Word preview truncated at 500 blocks / 200 rows / 40 columns / 10,000 cells / 120,000 characters.'] : []),
    ],
  };
}

function openDocument(bytes, requireApp, safeArchive, kind) {
  const archive = safeArchive(bytes);
  if (!archive['content.xml']) throw Error('Invalid OpenDocument: content.xml is missing.');
  const document = parseXml(Buffer.from(archive['content.xml']).toString('utf8'), requireApp);
  const body = descendants(document, ODF_OFFICE, 'body')[0];
  const content = body && children(body, ODF_OFFICE, kind)[0];
  if (!content) throw Error(`Invalid OpenDocument: ${kind} content is missing.`);
  return content;
}

function spreadsheetPreview(bytes, extension, requireApp, safeArchive) {
  if (extension === '.ods') openDocument(bytes, requireApp, safeArchive, 'spreadsheet');
  const XLSX = requireApp('xlsx');
  const workbook = XLSX.read(bytes, { type: 'buffer' });
  const sheets = [];
  let remaining = MAX_TEXT, inspected = 0, limited = workbook.SheetNames.length > 20;
  for (const name of workbook.SheetNames.slice(0, 20)) {
    if (remaining <= 0 || inspected >= 10000) { limited = true; break; }
    const sheet = workbook.Sheets[name], reference = sheet?.['!ref'];
    const range = reference ? XLSX.utils.decode_range(reference) : { s: { r: 0, c: 0 }, e: { r: -1, c: -1 } };
    const endRow = Math.min(range.e.r, range.s.r + 199), endColumn = Math.min(range.e.c, range.s.c + 39);
    if (endRow < range.e.r || endColumn < range.e.c) limited = true;
    const rows = [];
    for (let row = range.s.r; row <= endRow && remaining > 0 && inspected < 10000; row++) {
      const values = [];
      for (let column = range.s.c; column <= endColumn && inspected < 10000; column++) {
        inspected++;
        const cell = sheet[XLSX.utils.encode_cell({ r: row, c: column })];
        const raw = cell ? String(cell.w ?? cell.v ?? (cell.f ? `=${cell.f}` : '')) : '';
        const value = raw.slice(0, Math.min(4000, remaining));
        if (value.length < raw.length) limited = true;
        remaining -= value.length;
        values.push(value);
      }
      rows.push(values);
    }
    if (rows.length < endRow - range.s.r + 1) limited = true;
    sheets.push({ name, startRow: range.s.r + 1, startColumn: range.s.c + 1, totalRows: range.e.r + 1, totalColumns: range.e.c + 1, rows });
  }
  return {
    format: extension.slice(1).toUpperCase(),
    text: sheets.map(sheet => `# ${sheet.name}${newline}${sheet.rows.map(row => row.join(String.fromCharCode(9))).join(newline)}`).join(newline).slice(0, MAX_TEXT),
    document: { kind: 'spreadsheet', sheets },
    warnings: [
      'Spreadsheet preview shows formatted or cached cell values and source coordinates; formulas are not recalculated and charts/merged-cell geometry are not reproduced.',
      ...(limited ? ['Spreadsheet preview truncated at 20 sheets / 200 rows per sheet / 40 columns / 10,000 cells / 120,000 characters.'] : []),
    ],
  };
}

function* openDocumentParagraphs(node) {
  if (node.namespaceURI === ODF_PRESENTATION && node.localName === 'notes') return;
  if (node.namespaceURI === ODF_TEXT && ['p', 'h'].includes(node.localName)) {
    yield node;
    return;
  }
  for (let child = node.firstChild; child; child = child.nextSibling) yield* openDocumentParagraphs(child);
}

function openDocumentText(node, limit) {
  let text = '';
  const append = value => { text += value.slice(0, Math.max(0, limit - text.length)); };
  const visit = current => {
    if (text.length >= limit) return;
    if (current.nodeType === 3 || current.nodeType === 4) { append(current.nodeValue || ''); return; }
    if (current.namespaceURI === ODF_TEXT) {
      if (current.localName === 's') {
        const count = Number(current.getAttributeNS(ODF_TEXT, 'c') || 1);
        append(' '.repeat(Math.min(limit - text.length, Number.isSafeInteger(count) && count > 0 ? count : 1)));
        return;
      }
      if (current.localName === 'tab') { append(String.fromCharCode(9)); return; }
      if (current.localName === 'line-break') { append(newline); return; }
    }
    for (let child = current.firstChild; child && text.length < limit; child = child.nextSibling) visit(child);
  };
  visit(node);
  return text;
}

function openPresentationPreview(bytes, requireApp, safeArchive) {
  const presentation = openDocument(bytes, requireApp, safeArchive, 'presentation');
  const pages = children(presentation, ODF_DRAWING, 'page');
  if (!pages.length) throw Error('Invalid ODP: no slides were found.');
  const slides = [];
  let remaining = MAX_TEXT, limited = pages.length > 200;
  for (const [index, page] of pages.slice(0, 200).entries()) {
    if (remaining <= 0) { limited = true; break; }
    const paragraphs = [];
    let count = 0;
    for (const paragraph of openDocumentParagraphs(page)) {
      if (count++ >= 1000 || remaining <= 0) { limited = true; break; }
      const text = openDocumentText(paragraph, remaining + 1);
      const value = text.slice(0, remaining);
      if (value.length < text.length) limited = true;
      remaining -= value.length;
      if (value) paragraphs.push(value);
    }
    const titleFrame = descendants(page, ODF_DRAWING, 'frame').find(frame => frame.getAttributeNS(ODF_PRESENTATION, 'class') === 'title');
    const title = titleFrame ? openDocumentText(titleFrame, 2000) : paragraphs[0]?.slice(0, 2000) || '';
    slides.push({ page: index + 1, title, paragraphs });
  }
  return {
    format: 'ODP', text: slides.map(slide => `# ${slide.page}: ${slide.title}${newline}${slide.paragraphs.join(newline)}`).join(newline).slice(0, MAX_TEXT),
    document: { kind: 'presentation', totalPages: pages.length, slides },
    warnings: [
      'Presentation preview preserves slide order, titles and paragraph text, not slide layout, images, charts or animations.',
      ...(limited ? ['Presentation preview truncated at 200 slides / 1,000 paragraphs per slide / 120,000 characters.'] : []),
    ],
  };
}

function presentationPreview(bytes, requireApp, safeArchive) {
  const archive = safeArchive(bytes);
  if (!archive['ppt/presentation.xml'] || !archive['ppt/_rels/presentation.xml.rels']) throw Error('Invalid PPTX: presentation or slide relationships are missing.');
  const presentation = parseXml(Buffer.from(archive['ppt/presentation.xml']).toString('utf8'), requireApp);
  const relationships = parseXml(Buffer.from(archive['ppt/_rels/presentation.xml.rels']).toString('utf8'), requireApp);
  const targets = new Map(Array.from(relationships.getElementsByTagName('Relationship')).filter(node => node.getAttribute('TargetMode') !== 'External').map(node => [node.getAttribute('Id'), node.getAttribute('Target')]));
  const { posix } = require('node:path');
  const names = descendants(presentation, PRESENTATION, 'sldId').map(node => {
    const target = targets.get(node.getAttributeNS(RELATIONSHIP, 'id'));
    if (!target || target.includes(String.fromCharCode(92)) || target.includes(':')) throw Error('Invalid presentation slide relationship.');
    const path = posix.resolve('/ppt', target);
    if (!path.startsWith('/ppt/slides/') || path.slice('/ppt/slides/'.length).includes('/') || !path.endsWith('.xml')) throw Error('Unsafe presentation slide relationship.');
    if (!archive[path.slice(1)]) throw Error('Presentation slide part is missing.');
    return path.slice(1);
  });
  if (!names.length) throw Error('Invalid PPTX: no slides were found.');
  const slides = [];
  let remaining = MAX_TEXT, limited = names.length > 200;
  for (const [index, name] of names.slice(0, 200).entries()) {
    if (remaining <= 0) { limited = true; break; }
    const document = parseXml(Buffer.from(archive[name]).toString('utf8'), requireApp);
    const sourceParagraphs = descendants(document, DRAWING, 'p');
    if (sourceParagraphs.length > 1000) limited = true;
    const paragraphs = sourceParagraphs.slice(0, 1000).map(paragraph => {
      const raw = runs(paragraph, DRAWING), text = raw.slice(0, remaining);
      remaining -= text.length;
      if (text.length < raw.length) limited = true;
      return text;
    }).filter(Boolean);
    const titleShape = descendants(document, PRESENTATION, 'sp').find(shape => descendants(shape, PRESENTATION, 'ph').some(placeholder => ['title', 'ctrTitle'].includes(placeholder.getAttribute('type'))));
    const title = titleShape ? runs(titleShape, DRAWING).slice(0, 2000) : paragraphs[0]?.slice(0, 2000) || '';
    slides.push({ page: index + 1, title, paragraphs });
  }
  return {
    format: 'PPTX', text: slides.map(slide => `# ${slide.page}: ${slide.title}${newline}${slide.paragraphs.join(newline)}`).join(newline).slice(0, MAX_TEXT),
    document: { kind: 'presentation', totalPages: names.length, slides },
    warnings: [
      'Presentation preview preserves slide order, titles and paragraph text, not slide layout, images, charts or animations.',
      ...(limited ? ['Presentation preview truncated at 200 slides / 1,000 paragraphs per slide / 120,000 characters.'] : []),
    ],
  };
}

function rtfPreview(bytes) {
  const source = bytes.toString('latin1').replace(/^\xef\xbb\xbf/, '');
  if (!/^\s*\{\\rtf1(?:[^0-9]|$)/.test(source)) throw Error('Invalid RTF document header.');
  const omitted = new Set(['fonttbl', 'colortbl', 'stylesheet', 'info', 'pict', 'object', 'objdata', 'field', 'fldinst', 'datastore', 'themedata', 'colorschememapping', 'xmlopen', 'xmlattrname', 'xmlattrvalue', 'htmltag', 'header', 'headerl', 'headerr', 'headerf', 'footer', 'footerl', 'footerr', 'footerf', 'footnote', 'annotation', 'listtable', 'listoverridetable', 'listtext', 'pntext', 'generator', 'filetbl', 'revtbl', 'rsidtbl']);
  const charsetPages = new Map([[77, 10000], [128, 932], [129, 949], [134, 936], [136, 950], [161, 1253], [162, 1254], [163, 1258], [177, 1255], [178, 1256], [186, 1257], [204, 1251], [222, 874], [238, 1250]]);
  const labels = new Map([[65001, 'utf-8'], [10000, 'macintosh'], [932, 'shift_jis'], [936, 'gbk'], [949, 'euc-kr'], [950, 'big5'], [874, 'windows-874'], [866, 'ibm866']]);
  const fonts = new Map(), decoders = new Map(), stack = [], parts = [], pending = [];
  let state = { skip: false, hidden: false, fontTable: false, font: 0, page: 1252, uc: 1 };
  let length = 0, fallback = 0, limited = false, closed = false, defaultFont = 0;
  let streamingDecoder;
  const append = value => {
    if (state.skip || state.hidden || !value) return;
    const remaining = MAX_TEXT - length;
    if (value.length > remaining) limited = true;
    if (remaining > 0) { const text = value.slice(0, remaining); parts.push(text); length += text.length; }
  };
  const flush = (final = true) => {
    if (!pending.length && !streamingDecoder) return;
    const page = fonts.get(state.font) ?? state.page;
    let decoder = decoders.get(page);
    if (!decoder) {
      const label = labels.get(page) ?? (page >= 1250 && page <= 1258 ? `windows-${page}` : null);
      if (!label) throw Error(`RTF code page ${page} is not supported; open this document in its system application.`);
      decoder = new TextDecoder(label, { fatal: true }); decoders.set(page, decoder);
    }
    try {
      streamingDecoder ??= decoder;
      append(streamingDecoder.decode(Uint8Array.from(pending), { stream: !final }));
      if (final) streamingDecoder = undefined;
    }
    catch { throw Error(`RTF text is invalid for code page ${page}.`); }
    pending.length = 0;
  };
  const byte = value => {
    if (fallback > 0) { fallback--; return; }
    if (state.skip || state.hidden) return;
    if (value < 32 && value !== 9) throw Error('RTF contains an unexpected control byte.');
    pending.push(value);
    if (pending.length >= 4096) flush(false);
  };
  const character = value => {
    flush();
    if (fallback > 0) { fallback--; return; }
    append(value);
  };
  let index = 0;
  while (index < source.length) {
    const char = source[index++];
    if (closed) { if (!/\s/.test(char)) throw Error('Unexpected content after the RTF document.'); continue; }
    if (char === '{') {
      flush();
      if (stack.length >= 256) throw Error('RTF nesting exceeds the 256-group limit.');
      stack.push(state); state = { ...state }; continue;
    }
    if (char === '}') {
      flush();
      if (!stack.length) throw Error('RTF has an unmatched closing group.');
      state = stack.pop(); if (!stack.length) closed = true; continue;
    }
    if (!stack.length) { if (!/\s/.test(char)) throw Error('Invalid content before the RTF document.'); continue; }
    if (char === '\r' || char === '\n') continue;
    if (char !== '\\') { byte(char.charCodeAt(0)); continue; }
    if (index >= source.length) throw Error('RTF ends in an incomplete escape.');
    const symbol = source[index++];
    if (symbol === "'") {
      const hex = source.slice(index, index + 2);
      if (!/^[0-9a-f]{2}$/i.test(hex)) throw Error('RTF contains an invalid hexadecimal escape.');
      index += 2; byte(Number.parseInt(hex, 16)); continue;
    }
    if (symbol === '\\' || symbol === '{' || symbol === '}') { byte(symbol.charCodeAt(0)); continue; }
    flush();
    if (symbol === '*') { state.skip = true; continue; }
    if (!/[a-z]/i.test(symbol)) {
      if (symbol === '~') character('\u00a0');
      else if (symbol === '_') character('\u2011');
      else if (symbol === '-') character('\u00ad');
      continue;
    }
    const start = index - 1;
    while (index < source.length && /[a-z]/i.test(source[index])) index++;
    if (index - start > 64) throw Error('RTF control word exceeds the supported limit.');
    const word = source.slice(start, index);
    const numberStart = index;
    if (source[index] === '-') index++;
    while (index < source.length && /[0-9]/.test(source[index])) index++;
    const parameter = source.slice(numberStart, index);
    if (parameter.length > 12 || parameter === '-') throw Error('RTF contains an invalid control parameter.');
    const value = parameter ? Number(parameter) : undefined;
    if (source[index] === ' ') index++;
    if (word === 'bin') {
      if (!Number.isSafeInteger(value) || value < 0 || value > source.length - index) throw Error('RTF contains invalid binary data length.');
      index += value; continue;
    }
    if (word === 'fonttbl') state.fontTable = true;
    if (omitted.has(word)) state.skip = true;
    if (word === 'f' && Number.isInteger(value) && value >= 0) state.font = value;
    if (state.fontTable) {
      if (word === 'fcharset' && charsetPages.has(value)) fonts.set(state.font, charsetPages.get(value));
      if (word === 'cpg' && Number.isInteger(value)) fonts.set(state.font, value);
      continue;
    }
    if (state.skip) continue;
    if (word === 'deff' && Number.isInteger(value) && value >= 0) { defaultFont = value; state.font = value; }
    else if (word === 'ansicpg' && Number.isInteger(value)) state.page = value;
    else if (word === 'mac') state.page = 10000;
    else if (word === 'pc' || word === 'pca') throw Error('Legacy DOS RTF code pages are not supported.');
    else if (word === 'plain') { state.font = defaultFont; state.hidden = false; }
    else if (word === 'v' || word === 'deleted') state.hidden = value !== 0;
    else if (word === 'uc') {
      if (!Number.isInteger(value) || value < 0 || value > 32) throw Error('RTF Unicode fallback exceeds the supported limit.');
      state.uc = value;
    } else if (word === 'u') {
      if (!Number.isInteger(value) || value < -32768 || value > 65535) throw Error('RTF contains an invalid Unicode escape.');
      append(String.fromCharCode(value < 0 ? value + 65536 : value)); fallback = state.uc;
    } else if (word === 'par' || word === 'line' || word === 'row') character('\n');
    else if (word === 'tab' || word === 'cell') character('\t');
    else {
      const special = { emdash: '\u2014', endash: '\u2013', bullet: '\u2022', lquote: '\u2018', rquote: '\u2019', ldblquote: '\u201c', rdblquote: '\u201d' }[word];
      if (special) character(special);
    }
  }
  if (!closed || stack.length) throw Error('RTF document contains an unclosed group.');
  const text = parts.join('').replace(/\n$/, '');
  const paragraphs = text.split('\n');
  return {
    format: 'RTF', text, document: { kind: 'word', blocks: paragraphs.slice(0, 500).map(text => ({ type: 'paragraph', text })) },
    warnings: [
      'RTF preview is read-only paragraph text, not pagination, formatting, images, embedded objects, fields, headers or footnotes. Embedded content is not executed.',
      ...(limited || paragraphs.length > 500 ? ['RTF preview truncated at 500 paragraphs / 120,000 characters.'] : []),
    ],
  };
}

module.exports = function extractWorkspacePreview(bytes, extension, requireApp, safeArchive) {
  if (extension === '.rtf') return rtfPreview(bytes);
  if (extension === '.docx') return wordPreview(bytes, requireApp, safeArchive);
  if (extension === '.xlsx' || extension === '.xls' || extension === '.ods') return spreadsheetPreview(bytes, extension, requireApp, safeArchive);
  if (extension === '.pptx') return presentationPreview(bytes, requireApp, safeArchive);
  if (extension === '.odp') return openPresentationPreview(bytes, requireApp, safeArchive);
  throw Error('Unsupported structured document preview.');
};
