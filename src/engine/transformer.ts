import type {
  CorrectionDisposition,
  CorrectionRecommendation,
  ParsedTable,
} from '../types/datasentinel';

export const MANUAL_VERIFICATION_SENTINEL = '[VERIFY WITH OWNER]';

export function isManualVerificationValue(value: string | undefined): boolean {
  return (value ?? '').trim().toUpperCase() === MANUAL_VERIFICATION_SENTINEL;
}

export function getCorrectionDisposition(
  correction: Pick<CorrectionRecommendation, 'reviewStatus' | 'proposedValue'>
): CorrectionDisposition {
  if (correction.reviewStatus === 'rejected') {
    return 'rejected';
  }
  if (correction.reviewStatus === 'pending') {
    return 'pending';
  }
  if (isManualVerificationValue(correction.proposedValue)) {
    return 'manually_verified';
  }
  return 'approved_fix';
}

export function buildPatchedRows(
  table: ParsedTable,
  corrections: CorrectionRecommendation[]
): { rows: Array<Record<string, string>>; patchedCellKeys: Set<string> } {
  const headerSet = new Set(table.headers);
  const patchedCellKeys = new Set<string>();
  const rowPatches = new Map<number, Record<string, string>>();

  for (const item of corrections) {
    if (getCorrectionDisposition(item) !== 'approved_fix') continue;
    if (item.rowIndex < 0 || item.rowIndex >= table.rows.length) continue;
    if (!headerSet.has(item.columnName)) continue;

    const existing = rowPatches.get(item.rowIndex) || {};
    existing[item.columnName] = item.proposedValue;
    rowPatches.set(item.rowIndex, existing);
    patchedCellKeys.add(`${item.rowIndex}::${item.columnName}`);
  }

  const rows = table.rows.map((row, idx) => {
    const patch = rowPatches.get(idx);
    return patch ? { ...row, ...patch } : { ...row };
  });

  return { rows, patchedCellKeys };
}

export function createPatchedTable(
  table: ParsedTable,
  corrections: CorrectionRecommendation[]
): { table: ParsedTable; patchedCellKeys: Set<string> } {
  const { rows, patchedCellKeys } = buildPatchedRows(table, corrections);
  return {
    table: {
      fileName: table.fileName,
      headers: [...table.headers],
      rows,
    },
    patchedCellKeys,
  };
}
