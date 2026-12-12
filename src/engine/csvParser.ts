import type { ParsedTable } from '../types/datasentinel';

export interface CsvParseResult {
  table?: ParsedTable;
  error?: string;
  warnings: string[];
}

export function parseCsvContent(rawText: string, fileName: string): CsvParseResult {
  const warnings: string[] = [];
  if (!rawText || !rawText.trim()) {
    return { error: `File "${fileName}" is empty.`, warnings };
  }

  // Strip UTF-8 BOM if present
  const text = rawText.charCodeAt(0) === 0xfeff ? rawText.slice(1) : rawText;

  const matrix: string[][] = [];
  let currentRow: string[] = [];
  let currentField = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    const nextChar = text[i + 1];

    if (inQuotes) {
      if (char === '"' && nextChar === '"') {
        currentField += '"';
        i += 1;
      } else if (char === '"') {
        inQuotes = false;
      } else {
        currentField += char;
      }
    } else if (char === '"') {
      inQuotes = true;
    } else if (char === ',') {
      currentRow.push(currentField.trim());
      currentField = '';
    } else if (char === '\r' && nextChar === '\n') {
      currentRow.push(currentField.trim());
      matrix.push(currentRow);
      currentRow = [];
      currentField = '';
      i += 1;
    } else if (char === '\n' || char === '\r') {
      currentRow.push(currentField.trim());
      matrix.push(currentRow);
      currentRow = [];
      currentField = '';
    } else {
      currentField += char;
    }
  }

  if (inQuotes) {
    warnings.push('Detected an unclosed quote near end of file; closed automatically.');
  }

  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField.trim());
    matrix.push(currentRow);
  }

  // Filter completely blank lines
  const nonEmptyRows = matrix.filter((row) => row.some((cell) => cell !== ''));
  if (nonEmptyRows.length < 2) {
    return {
      error: `File "${fileName}" must contain a header row and at least one data row.`,
      warnings,
    };
  }

  const rawHeaders = nonEmptyRows[0];
  const seenHeaders = new Map<string, number>();
  const headers = rawHeaders.map((h, idx) => {
    const base = h.trim() || `column_${idx + 1}`;
    const count = seenHeaders.get(base) || 0;
    seenHeaders.set(base, count + 1);
    if (count > 0) {
      warnings.push(`Duplicate header "${base}" renamed to "${base}_${count + 1}".`);
      return `${base}_${count + 1}`;
    }
    return base;
  });

  if (headers.length > 80) {
    return {
      error: `Dataset has ${headers.length} columns. Maximum supported columns for profiling is 80.`,
      warnings,
    };
  }

  const rows: Array<Record<string, string>> = [];
  let raggedCount = 0;

  for (let r = 1; r < nonEmptyRows.length; r += 1) {
    const rawRow = nonEmptyRows[r];
    if (rawRow.length !== headers.length) {
      raggedCount += 1;
    }
    const rowObj: Record<string, string> = {};
    for (let c = 0; c < headers.length; c += 1) {
      rowObj[headers[c]] = rawRow[c] !== undefined ? rawRow[c] : '';
    }
    rows.push(rowObj);
  }

  if (raggedCount > 0) {
    warnings.push(`${raggedCount} row(s) had a different column count than the header row and were normalized.`);
  }

  return {
    table: {
      fileName,
      headers,
      rows,
    },
    warnings,
  };
}

function escapeCsvCell(value: string): string {
  if (value.includes('"') || value.includes(',') || value.includes('\n') || value.includes('\r')) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

export function serializeTableToCsv(
  headers: string[],
  rows: Array<Record<string, string>>
): string {
  const headerLine = headers.map(escapeCsvCell).join(',');
  const dataLines = rows.map((row) =>
    headers.map((h) => escapeCsvCell(row[h] ?? '')).join(',')
  );
  return [headerLine, ...dataLines].join('\n');
}
