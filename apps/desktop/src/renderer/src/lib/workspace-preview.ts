export interface CsvPreview {
  rows: string[][];
  totalRows: number;
  totalColumns: number;
  truncated: boolean;
  incompleteQuote: boolean;
}

/** Preserve quoted commas, line breaks, empty cells and escaped quotes. */
export function parseCsvPreview(
  source: string,
  delimiter = ",",
  rowLimit = 200,
  columnLimit = 64,
): CsvPreview {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let totalRows = 0;
  let totalColumns = 0;
  let columns = 0;
  let clipped = false;
  const finishCell = () => {
    columns += 1;
    if (totalRows < rowLimit && row.length < columnLimit) row.push(cell);
    cell = "";
  };
  const finishRow = () => {
    finishCell();
    totalColumns = Math.max(totalColumns, columns);
    if (totalRows < rowLimit) rows.push(row);
    row = [];
    columns = 0;
    totalRows += 1;
  };
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    if (character === '"') {
      if (quoted && source[index + 1] === '"') {
        if (cell.length < 5000) cell += '"';
        else clipped = true;
        index += 1;
      } else if (quoted || cell.length === 0) quoted = !quoted;
      else if (cell.length < 5000) cell += character;
      else clipped = true;
    } else if (!quoted && character === delimiter) finishCell();
    else if (!quoted && (character === "\r" || character === "\n")) {
      finishRow();
      if (character === "\r" && source[index + 1] === "\n") index += 1;
    } else if (cell.length < 5000) cell += character;
    else clipped = true;
  }
  if (cell || columns || row.length || (source.length > 0 && !/[\r\n]$/.test(source))) finishRow();
  return {
    rows,
    totalRows,
    totalColumns,
    truncated: clipped || totalRows > rowLimit || totalColumns > columnLimit,
    incompleteQuote: quoted,
  };
}

/** HTML may read only child/sibling assets beside the selected workspace file. */
export function workspaceHtmlAssetPath(
  documentPath: string,
  reference: string,
  rootDocumentPath = documentPath,
): string | null {
  let value: string;
  try {
    value = decodeURIComponent(reference.trim().split(/[?#]/)[0] ?? "");
  } catch {
    return null;
  }
  if (
    !value ||
    /[:\\]/.test(value) ||
    [...value].some((character) => character.charCodeAt(0) < 32) ||
    value.startsWith("/")
  )
    return null;
  const parts = value.split("/");
  if (parts.some((part) => !part)) return null;
  const directory = documentPath.replaceAll("\\", "/").split("/").slice(0, -1);
  const boundary = rootDocumentPath.replaceAll("\\", "/").split("/").slice(0, -1);
  if (boundary.some((part, index) => directory[index] !== part)) return null;
  for (const part of parts) {
    if (part === ".") continue;
    if (part === "..") {
      if (directory.length <= boundary.length) return null;
      directory.pop();
    } else directory.push(part);
  }
  return directory.join("/");
}

export function spreadsheetColumnName(index: number): string {
  let value = Math.max(0, Math.floor(index)) + 1;
  let name = "";
  while (value > 0) {
    value -= 1;
    name = String.fromCharCode(65 + (value % 26)) + name;
    value = Math.floor(value / 26);
  }
  return name;
}
