import type {
  ColumnProfile,
  CorrectionRecommendation,
  DimensionAssessment,
  IssueResolutionMetrics,
  IssueResolutionState,
  ParsedTable,
  QualityDimensions,
  QualityIssue,
  QualityScoreBreakdown,
} from '../types/datasentinel';
import {
  isMissingValue,
  parseFlexibleDate,
  parseNumericValue,
  profileTable,
} from './profiler';
import { createPatchedTable, getCorrectionDisposition } from './transformer';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export const DIMENSION_WEIGHTS = {
  completeness: 0.25,
  validity: 0.25,
  uniqueness: 0.15,
  consistency: 0.2,
  anomalyStability: 0.15,
} as const;

export interface DetectionMeta {
  totalRows: number;
  totalCols: number;
  totalCells: number;
  missingCells: number;
  validatableColumns: string[];
  validatableCells: number;
  skippedUnvalidatableCells: number;
  invalidValidityCells: Set<string>;
  consistencyChecks: string[];
  anomalyChecks: string[];
}

export interface DetectionOutput {
  issues: QualityIssue[];
  corrections: CorrectionRecommendation[];
  scorecard: QualityScoreBreakdown;
  detectedJoinKey?: string;
  meta: DetectionMeta;
}

function makeIssueId(index: number): string {
  return `iss_${String(index).padStart(3, '0')}`;
}

function makeIssueCode(index: number): string {
  return `ISS-${String(index).padStart(3, '0')}`;
}

export function detectJoinKey(primary: ParsedTable, reference?: ParsedTable): string | undefined {
  if (!reference) return undefined;
  const refLower = new Map(reference.headers.map((h) => [h.toLowerCase(), h]));
  const preferred = primary.headers.find(
    (h) => refLower.has(h.toLowerCase()) && /id$|code$|key$/i.test(h)
  );
  if (preferred) return preferred;
  return primary.headers.find((h) => refLower.has(h.toLowerCase()));
}

function issueRuleSignature(issue: Pick<QualityIssue, 'category' | 'affectedColumn' | 'title'>): string {
  // Normalize dynamic suffixes (e.g. parenthetical entity IDs or reference file names) for stable issue matching
  const baseTitle = issue.title
    .replace(/\s*\([^)]*\)\s*$/g, '')
    .replace(/^Activity recorded for .* master entity$/i, 'Activity recorded for inactive master entity')
    .trim()
    .toLowerCase();
  return `${issue.category}::${issue.affectedColumn.toLowerCase()}::${baseTitle}`;
}

function computeWeightedOverallScore(
  assessments: Record<keyof QualityDimensions, DimensionAssessment>
): { overall: number; assessedWeightRatio: number } {
  const entries = Object.values(assessments);
  const assessed = entries.filter((d) => d.score !== null);
  const totalWeight = assessed.reduce((acc, d) => acc + d.weight, 0);
  if (totalWeight <= 0) {
    return { overall: 0, assessedWeightRatio: 0 };
  }
  const weightedSum = assessed.reduce((acc, d) => acc + (d.score ?? 0) * d.weight, 0);
  return {
    overall: Number((weightedSum / totalWeight).toFixed(1)),
    assessedWeightRatio: Number(totalWeight.toFixed(2)),
  };
}

function getScoreBand(score: number): 'Healthy' | 'Needs Review' | 'High Risk' {
  return score >= 90 ? 'Healthy' : score >= 75 ? 'Needs Review' : 'High Risk';
}

function countUniqueRowsForCategories(
  issues: QualityIssue[],
  categories: Set<string>,
  totalRows: number,
  waivedRowCheck?: (issue: QualityIssue, rowIndex: number) => boolean
): number {
  const rowSet = new Set<number>();
  for (const issue of issues) {
    if (!categories.has(issue.category)) continue;
    for (const rIdx of issue.affectedRowIndices) {
      if (waivedRowCheck && waivedRowCheck(issue, rIdx)) continue;
      rowSet.add(rIdx);
    }
  }
  return Math.min(totalRows, rowSet.size);
}

function buildScoreSnapshotFromMeta(params: {
  meta: DetectionMeta;
  issues: QualityIssue[];
  missingCellsOverride?: number;
  invalidValidityCellsCountOverride?: number;
  waivedRowCheck?: (issue: QualityIssue, rowIndex: number) => boolean;
}): {
  score: number;
  assessedWeightRatio: number;
  dimensions: QualityDimensions;
  assessments: Record<keyof QualityDimensions, DimensionAssessment>;
  dupRows: number;
  consistencyRows: number;
  anomalyRows: number;
  formatAndRangeErrors: number;
  missingCells: number;
} {
  const { meta, issues, waivedRowCheck } = params;
  const totalRows = meta.totalRows;
  const totalCells = meta.totalCells;
  const missingCells = Math.max(0, params.missingCellsOverride ?? meta.missingCells);
  const formatAndRangeErrors = Math.max(
    0,
    params.invalidValidityCellsCountOverride ?? meta.invalidValidityCells.size
  );

  const dupRows =
    totalRows >= 2
      ? countUniqueRowsForCategories(issues, new Set(['duplicate_records']), totalRows, waivedRowCheck)
      : 0;
  const consistencyRows =
    meta.consistencyChecks.length > 0
      ? countUniqueRowsForCategories(
          issues,
          new Set(['inconsistent_categories', 'cross_column_contradiction', 'suspicious_relationship']),
          totalRows,
          waivedRowCheck
        )
      : 0;
  const anomalyRows =
    totalRows >= 5 && meta.anomalyChecks.length > 0
      ? countUniqueRowsForCategories(
          issues,
          new Set(['statistical_anomaly', 'pattern_shift']),
          totalRows,
          waivedRowCheck
        )
      : 0;

  const completenessAssessment: DimensionAssessment =
    totalRows > 0 && totalCells > 0
      ? {
          score: Number(Math.max(0, Math.min(100, 100 * (1 - missingCells / totalCells))).toFixed(1)),
          status: 'assessed',
          weight: DIMENSION_WEIGHTS.completeness,
          applicableChecks: ['non_empty_and_sentinel_scan'],
          reason: `${missingCells} missing of ${totalCells} cells.`,
        }
      : {
          score: null,
          status: 'insufficient_evidence',
          weight: DIMENSION_WEIGHTS.completeness,
          applicableChecks: [],
          reason: 'Dataset has no data cells to evaluate completeness.',
        };

  const validityAssessment: DimensionAssessment =
    meta.validatableCells > 0
      ? {
          score: Number(
            Math.max(0, Math.min(100, 100 * (1 - formatAndRangeErrors / meta.validatableCells))).toFixed(1)
          ),
          status: 'assessed',
          weight: DIMENSION_WEIGHTS.validity,
          applicableChecks: meta.validatableColumns.map((c) => `validate:${c}`),
          reason: `${formatAndRangeErrors} failing cells across ${meta.validatableCells} rule-checked cells (${meta.validatableColumns.length} column(s)).`,
        }
      : {
          score: null,
          status: 'not_applicable',
          weight: DIMENSION_WEIGHTS.validity,
          applicableChecks: [],
          reason: 'No email, date, numeric, or currency columns with non-missing values to validate.',
        };

  const uniquenessAssessment: DimensionAssessment =
    totalRows >= 2
      ? {
          score: Number(Math.max(0, Math.min(100, 100 * (1 - dupRows / totalRows))).toFixed(1)),
          status: 'assessed',
          weight: DIMENSION_WEIGHTS.uniqueness,
          applicableChecks: ['exact_row_duplicates', 'primary_id_conflicts'],
          reason: `${dupRows} duplicate or conflicting-ID row(s) out of ${totalRows} rows.`,
        }
      : {
          score: null,
          status: 'insufficient_evidence',
          weight: DIMENSION_WEIGHTS.uniqueness,
          applicableChecks: [],
          reason: 'Requires at least 2 records to evaluate duplicate rows.',
        };

  const consistencyAssessment: DimensionAssessment =
    meta.consistencyChecks.length > 0 && totalRows > 0
      ? {
          score: Number(Math.max(0, Math.min(100, 100 * (1 - consistencyRows / totalRows))).toFixed(1)),
          status: 'assessed',
          weight: DIMENSION_WEIGHTS.consistency,
          applicableChecks: meta.consistencyChecks,
          reason: `${consistencyRows} row(s) flagged across ${meta.consistencyChecks.length} applicable consistency check(s).`,
        }
      : {
          score: null,
          status: totalRows < 2 ? 'insufficient_evidence' : 'not_applicable',
          weight: DIMENSION_WEIGHTS.consistency,
          applicableChecks: [],
          reason:
            totalRows < 2
              ? 'Insufficient rows and schema relationships to assess consistency.'
              : 'No category, cross-column, arithmetic, or reference-table consistency rules apply to this dataset.',
        };

  const anomalyAssessment: DimensionAssessment =
    totalRows >= 5 && meta.anomalyChecks.length > 0
      ? {
          score: Number(
            Math.max(0, Math.min(100, 100 - (anomalyRows / totalRows) * 250)).toFixed(1)
          ),
          status: 'assessed',
          weight: DIMENSION_WEIGHTS.anomalyStability,
          applicableChecks: meta.anomalyChecks,
          reason: `${anomalyRows} statistical anomaly row(s) across ${totalRows} records.`,
        }
      : {
          score: null,
          status: 'insufficient_evidence',
          weight: DIMENSION_WEIGHTS.anomalyStability,
          applicableChecks: [],
          reason:
            totalRows < 5
              ? `Requires at least 5 records to evaluate statistical anomalies (found ${totalRows}).`
              : 'No numeric columns with non-zero variance or >= 3 monthly time buckets available for statistical assessment.',
        };

  const assessments: Record<keyof QualityDimensions, DimensionAssessment> = {
    completeness: completenessAssessment,
    validity: validityAssessment,
    uniqueness: uniquenessAssessment,
    consistency: consistencyAssessment,
    anomalyStability: anomalyAssessment,
  };

  const dimensions: QualityDimensions = {
    completeness: completenessAssessment.score,
    validity: validityAssessment.score,
    uniqueness: uniquenessAssessment.score,
    consistency: consistencyAssessment.score,
    anomalyStability: anomalyAssessment.score,
  };

  const { overall, assessedWeightRatio } = computeWeightedOverallScore(assessments);

  return {
    score: overall,
    assessedWeightRatio,
    dimensions,
    assessments,
    dupRows,
    consistencyRows,
    anomalyRows,
    formatAndRangeErrors,
    missingCells,
  };
}

function isReferenceDependentIssue(issue: Pick<QualityIssue, 'category' | 'title'>): boolean {
  if (issue.category !== 'suspicious_relationship') return false;
  return /^(Orphan foreign key in |Activity recorded for |Cross-table mismatch in )/i.test(issue.title);
}

export function isIssueUnresolved(
  issue: QualityIssue,
  scorecard: Pick<QualityScoreBreakdown, 'issueResolutions'> | undefined,
  corrections: CorrectionRecommendation[] = []
): boolean {
  if (issue.status === 'dismissed') return false;
  const res = scorecard?.issueResolutions?.[issue.id];
  if (res) {
    return res.resolutionState !== 'resolved' && res.resolutionState !== 'dismissed';
  }

  // Safe fallback when issueResolutions is missing or stale
  const issueCorrs = corrections.filter((c) => c.issueId === issue.id);
  let hasApprovedFix = false;
  for (const corr of issueCorrs) {
    const disposition = getCorrectionDisposition(corr);
    if (
      disposition === 'manually_verified' ||
      disposition === 'rejected' ||
      disposition === 'pending'
    ) {
      return true;
    }
    if (disposition === 'approved_fix') {
      hasApprovedFix = true;
    }
  }

  if (issue.status === 'resolved' && hasApprovedFix) {
    return false;
  }
  return true;
}

export function recalculateQualityScore(
  table: ParsedTable,
  issues: QualityIssue[],
  corrections: CorrectionRecommendation[],
  reference?: ParsedTable,
  explicitJoinKey?: string,
  baseProfiles?: ColumnProfile[],
  baseMeta?: DetectionMeta
): QualityScoreBreakdown {
  const effectiveJoinKey = explicitJoinKey || detectJoinKey(table, reference);
  const resolvedProfiles = baseProfiles ?? profileTable(table);
  const resolvedBaseOutput = baseMeta
    ? null
    : runDetectionEngine(table, resolvedProfiles, reference, effectiveJoinKey, { skipProjection: true });
  const resolvedBaseMeta = baseMeta ?? resolvedBaseOutput!.meta;

  // 1. Current Score (original uploaded dataset, untouched)
  const currentSnapshot = buildScoreSnapshotFromMeta({
    meta: resolvedBaseMeta,
    issues,
  });

  // Partition corrections strictly by disposition
  let concreteFixCount = 0;
  let manuallyVerifiedCount = 0;
  let rejectedCount = 0;
  const verifiedRowsByOrigIssue = new Map<string, Set<number>>();
  const manualVerifiedCellsByOrigIssue = new Map<string, Array<{ rowIndex: number; columnName: string }>>();

  for (const corr of corrections) {
    const disposition = getCorrectionDisposition(corr);
    if (disposition === 'approved_fix') {
      concreteFixCount += 1;
    } else if (disposition === 'manually_verified') {
      manuallyVerifiedCount += 1;
      const rSet = verifiedRowsByOrigIssue.get(corr.issueId) ?? new Set<number>();
      rSet.add(corr.rowIndex);
      verifiedRowsByOrigIssue.set(corr.issueId, rSet);

      const list = manualVerifiedCellsByOrigIssue.get(corr.issueId) ?? [];
      list.push({ rowIndex: corr.rowIndex, columnName: corr.columnName });
      manualVerifiedCellsByOrigIssue.set(corr.issueId, list);
    } else if (disposition === 'rejected') {
      rejectedCount += 1;
    }
  }

  // 2. Verified Score (strict deterministic validation of actual patched/exported dataset — zero waivers)
  let patchedTable = table;
  let patchedCellKeys = new Set<string>();
  let patchedIssues = issues;
  let patchedMeta = resolvedBaseMeta;

  if (concreteFixCount > 0) {
    const patched = createPatchedTable(table, corrections);
    patchedTable = patched.table;
    patchedCellKeys = patched.patchedCellKeys;
    const patchedProfiles = profileTable(patchedTable);
    const patchedRun = runDetectionEngine(patchedTable, patchedProfiles, reference, effectiveJoinKey, {
      skipProjection: true,
    });
    patchedIssues = patchedRun.issues;
    patchedMeta = patchedRun.meta;
  }

  const verifiedSnapshot = buildScoreSnapshotFromMeta({
    meta: patchedMeta,
    issues: patchedIssues,
  });

  // 3. Issue resolution metrics from deterministic remaining findings on patchedTable
  const patchedBySig = new Map<string, QualityIssue[]>();
  for (const pIss of patchedIssues) {
    const sig = issueRuleSignature(pIss);
    const list = patchedBySig.get(sig) ?? [];
    list.push(pIss);
    patchedBySig.set(sig, list);
  }

  const origIssuesBySig = new Map<string, QualityIssue[]>();
  for (const oIss of issues) {
    const sig = issueRuleSignature(oIss);
    const list = origIssuesBySig.get(sig) ?? [];
    list.push(oIss);
    origIssuesBySig.set(sig, list);
  }

  // Track newly introduced issues or newly failing rows created by concrete patches
  let newlyIntroducedIssueCount = 0;
  if (concreteFixCount > 0) {
    for (const pIss of patchedIssues) {
      const sig = issueRuleSignature(pIss);
      const matchingOrig = origIssuesBySig.get(sig);
      if (!matchingOrig || matchingOrig.length === 0) {
        newlyIntroducedIssueCount += 1;
      } else {
        const origRowUnion = new Set(matchingOrig.flatMap((o) => o.affectedRowIndices));
        const hasNewRow = pIss.affectedRowIndices.some((r) => !origRowUnion.has(r));
        if (hasNewRow) newlyIntroducedIssueCount += 1;
      }
    }
  }

  const issueResolutions: Record<string, IssueResolutionMetrics> = {};
  let resolvedIssueCount = 0;
  let partiallyResolvedIssueCount = 0;

  for (const origIssue of issues) {
    const sig = issueRuleSignature(origIssue);
    const matchingPatched = patchedBySig.get(sig) ?? [];
    const remainingPatchedRows = new Set<number>(matchingPatched.flatMap((p) => p.affectedRowIndices));

    let remainingAffectedRowCount: number;
    if (
      concreteFixCount > 0 &&
      isReferenceDependentIssue(origIssue) &&
      (!reference || !effectiveJoinKey)
    ) {
      // Reference context unavailable during revalidation: never mark unpatched rows resolved
      remainingAffectedRowCount =
        origIssue.affectedRowIndices.length > 0
          ? origIssue.affectedRowIndices.filter(
              (r) => !patchedCellKeys.has(`${r}::${origIssue.affectedColumn}`)
            ).length
          : origIssue.affectedRowCount;
    } else {
      remainingAffectedRowCount =
        origIssue.affectedRowIndices.length > 0
          ? origIssue.affectedRowIndices.filter((r) => remainingPatchedRows.has(r)).length
          : remainingPatchedRows.size > 0
            ? origIssue.affectedRowCount
            : 0;
    }

    const issueCorrs = corrections.filter((c) => c.issueId === origIssue.id);
    let approvedFixesForIssue = 0;
    let manualVerifiedForIssue = 0;
    let rejectedForIssue = 0;
    let pendingForIssue = 0;

    for (const c of issueCorrs) {
      const d = getCorrectionDisposition(c);
      if (d === 'approved_fix') approvedFixesForIssue += 1;
      else if (d === 'manually_verified') manualVerifiedForIssue += 1;
      else if (d === 'rejected') rejectedForIssue += 1;
      else pendingForIssue += 1;
    }

    let resolutionState: IssueResolutionState;
    if (origIssue.status === 'dismissed') {
      resolutionState = 'dismissed';
    } else if (remainingAffectedRowCount === 0) {
      resolutionState = 'resolved';
      resolvedIssueCount += 1;
    } else if (remainingAffectedRowCount < origIssue.affectedRowCount) {
      resolutionState = 'partially_resolved';
      partiallyResolvedIssueCount += 1;
    } else if (manualVerifiedForIssue > 0 && pendingForIssue === 0) {
      resolutionState = 'manually_verified';
    } else if (
      rejectedForIssue > 0 &&
      approvedFixesForIssue === 0 &&
      manualVerifiedForIssue === 0 &&
      pendingForIssue === 0
    ) {
      resolutionState = 'rejected';
    } else {
      resolutionState = 'unresolved';
    }

    issueResolutions[origIssue.id] = {
      issueId: origIssue.id,
      originalAffectedRowCount: origIssue.affectedRowCount,
      remainingAffectedRowCount,
      approvedFixCount: approvedFixesForIssue,
      manuallyVerifiedCount: manualVerifiedForIssue,
      rejectedCount: rejectedForIssue,
      pendingCount: pendingForIssue,
      resolutionState,
    };
  }

  // 4. Projected Score (patchedTable + explicitly human-verified non-patch reviews or dismissed issues; never pending/rejected)
  const waivedMissingCellKeys = new Set<string>();
  const waivedValidityCellKeys = new Set<string>();

  for (const origIssue of issues) {
    const sig = issueRuleSignature(origIssue);
    const matchingPatched = patchedBySig.get(sig) ?? [];

    if (origIssue.status === 'dismissed') {
      if (origIssue.category === 'missing_values') {
        for (const rIdx of origIssue.affectedRowIndices) {
          const val = patchedTable.rows[rIdx]?.[origIssue.affectedColumn];
          if (rIdx >= 0 && rIdx < patchedTable.rows.length && isMissingValue(val)) {
            waivedMissingCellKeys.add(`${rIdx}::${origIssue.affectedColumn}`);
          }
        }
      } else if (origIssue.category === 'invalid_formats' || origIssue.category === 'out_of_range') {
        for (const pIss of matchingPatched) {
          for (const rIdx of pIss.affectedRowIndices) {
            const key = `${rIdx}::${pIss.affectedColumn}`;
            if (patchedMeta.invalidValidityCells.has(key)) waivedValidityCellKeys.add(key);
          }
        }
      }
      continue;
    }

    const manualCells = manualVerifiedCellsByOrigIssue.get(origIssue.id) ?? [];
    if (origIssue.category === 'missing_values') {
      for (const cell of manualCells) {
        const val = patchedTable.rows[cell.rowIndex]?.[cell.columnName];
        if (cell.rowIndex >= 0 && cell.rowIndex < patchedTable.rows.length && isMissingValue(val)) {
          waivedMissingCellKeys.add(`${cell.rowIndex}::${cell.columnName}`);
        }
      }
    } else if (origIssue.category === 'invalid_formats' || origIssue.category === 'out_of_range') {
      for (const cell of manualCells) {
        const key = `${cell.rowIndex}::${cell.columnName}`;
        if (patchedMeta.invalidValidityCells.has(key)) {
          waivedValidityCellKeys.add(key);
        }
      }
    }
  }

  const waivedRowCheckForProjected = (patchedIssue: QualityIssue, rowIndex: number): boolean => {
    const sig = issueRuleSignature(patchedIssue);
    const matchingOrig = origIssuesBySig.get(sig) ?? [];
    if (matchingOrig.length === 0) return false;
    return matchingOrig.some((oIss) => {
      if (oIss.status === 'dismissed') return true;
      return verifiedRowsByOrigIssue.get(oIss.id)?.has(rowIndex) ?? false;
    });
  };

  const projectedSnapshot = buildScoreSnapshotFromMeta({
    meta: patchedMeta,
    issues: patchedIssues,
    missingCellsOverride: Math.max(0, patchedMeta.missingCells - waivedMissingCellKeys.size),
    invalidValidityCellsCountOverride: Math.max(
      0,
      patchedMeta.invalidValidityCells.size - waivedValidityCellKeys.size
    ),
    waivedRowCheck: waivedRowCheckForProjected,
  });

  return {
    overallScore: currentSnapshot.score,
    projectedScore: projectedSnapshot.score,
    verifiedScore: verifiedSnapshot.score,
    band: getScoreBand(currentSnapshot.score),
    assessedWeightRatio: currentSnapshot.assessedWeightRatio,
    dimensions: currentSnapshot.dimensions,
    projectedDimensions: projectedSnapshot.dimensions,
    verifiedDimensions: verifiedSnapshot.dimensions,
    dimensionAssessments: currentSnapshot.assessments,
    issueResolutions,
    revalidationSummary: {
      patchedCellCount: patchedCellKeys.size,
      manuallyVerifiedCount,
      rejectedCount,
      resolvedIssueCount,
      partiallyResolvedIssueCount,
      newlyIntroducedIssueCount,
    },
    formulaInputs: {
      totalCells: resolvedBaseMeta.totalCells,
      missingCells: currentSnapshot.missingCells,
      validatableCells: resolvedBaseMeta.validatableCells,
      skippedUnvalidatableCells: resolvedBaseMeta.skippedUnvalidatableCells,
      validatableColumns: resolvedBaseMeta.validatableColumns,
      formatAndRangeErrors: currentSnapshot.formatAndRangeErrors,
      totalRows: resolvedBaseMeta.totalRows,
      duplicateRows: currentSnapshot.dupRows,
      consistencyAffectedRows: currentSnapshot.consistencyRows,
      statisticalAnomalyRows: currentSnapshot.anomalyRows,
    },
  };
}

export function runDetectionEngine(
  primary: ParsedTable,
  profiles: ColumnProfile[],
  reference?: ParsedTable,
  explicitJoinKey?: string,
  options?: { skipProjection?: boolean }
): DetectionOutput {
  const issues: QualityIssue[] = [];
  const corrections: CorrectionRecommendation[] = [];
  let issueCounter = 1;
  let corrCounter = 1;

  const pushIssue = (partial: Omit<QualityIssue, 'id' | 'issueCode'>): string => {
    const id = makeIssueId(issueCounter);
    const issueCode = makeIssueCode(issueCounter);
    issueCounter += 1;
    issues.push({ id, issueCode, ...partial });
    return id;
  };

  const pushCorrection = (partial: Omit<CorrectionRecommendation, 'id' | 'updatedAt'>) => {
    const id = `cor_${String(corrCounter).padStart(3, '0')}`;
    corrCounter += 1;
    corrections.push({
      id,
      updatedAt: new Date().toISOString(),
      ...partial,
    });
  };

  const rows = primary.rows;
  const totalRows = rows.length;
  const totalCols = primary.headers.length;
  const totalCells = totalRows * totalCols;
  const detectedJoinKey = explicitJoinKey || detectJoinKey(primary, reference);

  const validatableProfileSet = new Set(['email', 'date', 'number', 'currency']);
  const validatableColumns = profiles
    .filter((p) => validatableProfileSet.has(p.inferredType))
    .map((p) => p.name);
  const validatableColSet = new Set(validatableColumns);

  let missingCells = 0;
  let validatableCells = 0;
  let skippedUnvalidatableCells = 0;
  for (const row of rows) {
    for (const h of primary.headers) {
      if (isMissingValue(row[h])) {
        missingCells += 1;
      } else if (validatableColSet.has(h)) {
        validatableCells += 1;
      } else {
        skippedUnvalidatableCells += 1;
      }
    }
  }

  const invalidValidityCells = new Set<string>();
  const consistencyChecksSet = new Set<string>();
  const anomalyChecksSet = new Set<string>();

  const rowSignature = (row: Record<string, string>): string =>
    primary.headers.map((h) => (row[h] ?? '').trim()).join('||');

  // 1. MISSING VALUES
  for (const col of profiles) {
    if (col.missingCount === 0) continue;
    const affectedRows: number[] = [];
    const sentinels = new Set<string>();
    rows.forEach((row, idx) => {
      const raw = row[col.name] ?? '';
      if (isMissingValue(raw)) {
        affectedRows.push(idx);
        sentinels.add(raw.trim() === '' ? '(blank)' : raw.trim());
      }
    });
    const pct = ((col.missingCount / Math.max(1, rows.length)) * 100).toFixed(1);
    const severity =
      col.inferredType === 'id' || Number(pct) >= 15
        ? 'critical'
        : Number(pct) >= 5
          ? 'high'
          : 'medium';

    const issueId = pushIssue({
      title: `Missing values in "${col.name}"`,
      category: 'missing_values',
      nature: 'verified_failure',
      severity,
      affectedColumn: col.name,
      affectedRowIndices: affectedRows,
      affectedRowCount: affectedRows.length,
      observedValue: `${col.missingCount} missing (${Array.from(sentinels).slice(0, 3).join(', ')})`,
      expectedCondition: `Non-empty valid ${col.inferredType} value`,
      evidenceSummary: `${col.missingCount} of ${rows.length} rows (${pct}%) in column "${col.name}" are blank or contain null sentinel tokens.`,
      explanation: `Missing values in "${col.name}" can silently drop records during downstream joins, aggregations, or billing runs.`,
      status: 'open',
    });

    // Suggest deterministic imputation only when entity history has a single unambiguous value (e.g. email/segment)
    const entityCol = primary.headers.find((h) => /(customer|account|vendor|warehouse)_id$/i.test(h));
    for (const rIdx of affectedRows.slice(0, 5)) {
      let proposed = '[VERIFY WITH OWNER]';
      let confidence: CorrectionRecommendation['confidence'] = 'manual_verification';
      let evidence = `Row ${rIdx + 1} has missing "${col.name}" (${rows[rIdx][col.name] || 'blank'}).`;

      if (entityCol && rows[rIdx][entityCol]) {
        const entityVal = rows[rIdx][entityCol].trim();
        const peerValues = Array.from(
          new Set(
            rows
              .filter((r, idx) => idx !== rIdx && r[entityCol]?.trim() === entityVal && !isMissingValue(r[col.name]))
              .map((r) => r[col.name].trim())
          )
        );
        if (peerValues.length === 1 && (col.inferredType === 'email' || col.inferredType === 'category')) {
          proposed = peerValues[0];
          confidence = 'medium';
          evidence = `Other records for ${entityCol}="${entityVal}" consistently record "${peerValues[0]}".`;
        }
      }

      pushCorrection({
        issueId,
        issueCode: makeIssueCode(issueCounter - 1),
        rowIndex: rIdx,
        columnName: col.name,
        originalValue: rows[rIdx][col.name] ?? '',
        proposedValue: proposed,
        reason:
          proposed === '[VERIFY WITH OWNER]'
            ? `Missing required ${col.inferredType} value cannot be safely guessed without source verification.`
            : `Fill missing "${col.name}" from consistent entity history.`,
        supportingEvidence: evidence,
        confidence,
        reviewStatus: 'pending',
        reviewerNote: '',
        source: 'deterministic',
      });
    }
  }

  // 2. DUPLICATE RECORDS (Exact rows + Primary-ID key conflicts)
  const exactMap = new Map<string, number[]>();
  rows.forEach((row, idx) => {
    const key = rowSignature(row);
    const list = exactMap.get(key) || [];
    list.push(idx);
    exactMap.set(key, list);
  });

  const exactDupIndices: number[] = [];
  for (const idxs of exactMap.values()) {
    if (idxs.length > 1) {
      exactDupIndices.push(...idxs);
    }
  }
  if (exactDupIndices.length > 0) {
    const idCol = primary.headers[0];
    pushIssue({
      title: `Exact duplicate rows detected`,
      category: 'duplicate_records',
      nature: 'verified_failure',
      severity: 'high',
      affectedColumn: idCol,
      affectedRowIndices: exactDupIndices,
      affectedRowCount: exactDupIndices.length,
      observedValue: `${exactDupIndices.length} rows participate in exact duplicates`,
      expectedCondition: 'Each record row should be unique',
      evidenceSummary: `Found identical full-row repeats at rows ${exactDupIndices.slice(0, 6).map((i) => i + 1).join(', ')}.`,
      explanation: 'Duplicate records inflate financial totals, shipment counts, and subscriber metrics downstream.',
      status: 'open',
    });
  }

  // Primary-key ID duplicates with conflicting values
  const primaryIdCol = primary.headers.find((h) =>
    /^(transaction|order|invoice|shipment|tracking|subscription|record)_id$/i.test(h)
  );
  if (primaryIdCol) {
    const idGroups = new Map<string, number[]>();
    rows.forEach((row, idx) => {
      const idVal = (row[primaryIdCol] || '').trim();
      if (!isMissingValue(idVal)) {
        const list = idGroups.get(idVal) || [];
        list.push(idx);
        idGroups.set(idVal, list);
      }
    });

    const conflictingGroups: Array<{ idVal: string; indices: number[] }> = [];
    for (const [idVal, indices] of idGroups.entries()) {
      if (indices.length > 1) {
        const serializedSet = new Set(
          indices.map((i) => primary.headers.map((h) => rows[i][h] ?? '').join('|'))
        );
        if (serializedSet.size > 1) {
          conflictingGroups.push({ idVal, indices });
        }
      }
    }

    if (conflictingGroups.length > 0) {
      const allConflictIndices = conflictingGroups.flatMap((g) => g.indices);
      const first = conflictingGroups[0];
      const issueId = pushIssue({
        title: `Conflicting duplicate "${primaryIdCol}" identifiers`,
        category: 'duplicate_records',
        nature: 'verified_failure',
        severity: 'critical',
        affectedColumn: primaryIdCol,
        affectedRowIndices: allConflictIndices,
        affectedRowCount: allConflictIndices.length,
        entityKeyColumn: primaryIdCol,
        entityKeyValue: first.idVal,
        observedValue: `${conflictingGroups.length} ID(s) appear multiple times with differing field values (e.g. ${first.idVal})`,
        expectedCondition: `Unique "${primaryIdCol}" per distinct record`,
        evidenceSummary: `Identifier "${first.idVal}" appears at rows ${first.indices.map((i) => i + 1).join(' & ')} with conflicting attributes.`,
        explanation: 'Duplicate primary keys with different payloads indicate a retry/merge collision that corrupts ledger state.',
        status: 'open',
      });

      for (const grp of conflictingGroups.slice(0, 3)) {
        pushCorrection({
          issueId,
          issueCode: makeIssueCode(issueCounter - 1),
          rowIndex: grp.indices[1],
          columnName: primaryIdCol,
          originalValue: grp.idVal,
          proposedValue: '[VERIFY WITH OWNER]',
          reason: `Conflicting duplicate record for ${primaryIdCol}="${grp.idVal}" requires reconciliation before deduplication.`,
          supportingEvidence: `Rows ${grp.indices.map((i) => i + 1).join(' and ')} share "${grp.idVal}" but have different field values.`,
          confidence: 'manual_verification',
          reviewStatus: 'pending',
          reviewerNote: '',
          source: 'deterministic',
        });
      }
    }
  }

  // 3. INVALID FORMATS (Emails, Mixed Date Formats, Malformed Numerics)
  for (const col of profiles) {
    if (col.inferredType === 'email') {
      const badRows: number[] = [];
      rows.forEach((row, idx) => {
        const val = (row[col.name] || '').trim();
        if (!isMissingValue(val) && !EMAIL_REGEX.test(val)) {
          badRows.push(idx);
          invalidValidityCells.add(`${idx}::${col.name}`);
        }
      });
      if (badRows.length > 0) {
        const issueId = pushIssue({
          title: `Malformed email addresses in "${col.name}"`,
          category: 'invalid_formats',
          nature: 'verified_failure',
          severity: 'high',
          affectedColumn: col.name,
          affectedRowIndices: badRows,
          affectedRowCount: badRows.length,
          observedValue: rows[badRows[0]][col.name],
          expectedCondition: 'Valid RFC-style email address (user@domain.tld)',
          evidenceSummary: `${badRows.length} non-empty value(s) in "${col.name}" fail email syntax validation (e.g., "${rows[badRows[0]][col.name]}").`,
          explanation: 'Invalid email formats cause notification bounces, CRM sync failures, and customer lookup misses.',
          status: 'open',
        });
        for (const rIdx of badRows.slice(0, 5)) {
          const orig = rows[rIdx][col.name].trim();
          const fixedSpace = orig.replace(/\s+/g, '');
          const canAutoFix = fixedSpace !== orig && EMAIL_REGEX.test(fixedSpace);
          pushCorrection({
            issueId,
            issueCode: makeIssueCode(issueCounter - 1),
            rowIndex: rIdx,
            columnName: col.name,
            originalValue: orig,
            proposedValue: canAutoFix ? fixedSpace : '[VERIFY WITH OWNER]',
            reason: canAutoFix ? 'Remove stray whitespace in email address.' : 'Invalid email syntax requires manual correction.',
            supportingEvidence: `Row ${rIdx + 1} value "${orig}" fails standard email format check.`,
            confidence: canAutoFix ? 'high' : 'manual_verification',
            reviewStatus: 'pending',
            reviewerNote: '',
            source: 'deterministic',
          });
        }
      }
    }

    if (col.inferredType === 'date') {
      const styleCounts = new Map<string, number>();
      const badDateRows: number[] = [];
      const nonIsoRows: Array<{ idx: number; raw: string; iso: string }> = [];

      rows.forEach((row, idx) => {
        const raw = (row[col.name] || '').trim();
        if (isMissingValue(raw)) return;
        const parsed = parseFlexibleDate(raw);
        if (!parsed) {
          badDateRows.push(idx);
          invalidValidityCells.add(`${idx}::${col.name}`);
        } else {
          styleCounts.set(parsed.formatStyle, (styleCounts.get(parsed.formatStyle) || 0) + 1);
          if (parsed.formatStyle !== 'ISO_YYYY_MM_DD' && parsed.formatStyle !== 'ISO_TIMESTAMP') {
            nonIsoRows.push({ idx, raw, iso: parsed.iso });
          }
        }
      });

      if (badDateRows.length > 0) {
        pushIssue({
          title: `Unparseable dates in "${col.name}"`,
          category: 'invalid_formats',
          nature: 'verified_failure',
          severity: 'high',
          affectedColumn: col.name,
          affectedRowIndices: badDateRows,
          affectedRowCount: badDateRows.length,
          observedValue: rows[badDateRows[0]][col.name],
          expectedCondition: 'Valid ISO date (YYYY-MM-DD)',
          evidenceSummary: `${badDateRows.length} value(s) in "${col.name}" cannot be parsed as a calendar date.`,
          explanation: 'Unparseable dates break chronological sorting, billing cycles, and warehouse date partitions.',
          status: 'open',
        });
      }

      if (styleCounts.size > 1 && nonIsoRows.length > 0) {
        for (const item of nonIsoRows) {
          invalidValidityCells.add(`${item.idx}::${col.name}`);
        }
        const issueId = pushIssue({
          title: `Inconsistent date formats in "${col.name}"`,
          category: 'invalid_formats',
          nature: 'verified_failure',
          severity: 'medium',
          affectedColumn: col.name,
          affectedRowIndices: nonIsoRows.map((x) => x.idx),
          affectedRowCount: nonIsoRows.length,
          observedValue: `${styleCounts.size} mixed formats (e.g. "${nonIsoRows[0].raw}")`,
          expectedCondition: 'Standardized ISO-8601 format (YYYY-MM-DD)',
          evidenceSummary: `Detected ${nonIsoRows.length} non-ISO date entries mixed alongside ISO dates in "${col.name}".`,
          explanation: 'Mixing US slash dates (MM/DD/YYYY) and ISO dates causes month/day swaps in ETL pipelines.',
          status: 'open',
        });

        for (const item of nonIsoRows.slice(0, 8)) {
          pushCorrection({
            issueId,
            issueCode: makeIssueCode(issueCounter - 1),
            rowIndex: item.idx,
            columnName: col.name,
            originalValue: item.raw,
            proposedValue: item.iso,
            reason: `Standardize date representation to ISO-8601 (YYYY-MM-DD).`,
            supportingEvidence: `Parsed "${item.raw}" unambiguously to canonical ISO date "${item.iso}".`,
            confidence: 'high',
            reviewStatus: 'pending',
            reviewerNote: '',
            source: 'deterministic',
          });
        }
      }
    }

    if (col.inferredType === 'number' || col.inferredType === 'currency') {
      const badNumericRows: number[] = [];
      rows.forEach((row, idx) => {
        const raw = (row[col.name] || '').trim();
        if (!isMissingValue(raw) && parseNumericValue(raw) === null) {
          badNumericRows.push(idx);
          invalidValidityCells.add(`${idx}::${col.name}`);
        }
      });
      if (badNumericRows.length > 0) {
        pushIssue({
          title: `Non-numeric text in numeric column "${col.name}"`,
          category: 'invalid_formats',
          nature: 'verified_failure',
          severity: 'high',
          affectedColumn: col.name,
          affectedRowIndices: badNumericRows,
          affectedRowCount: badNumericRows.length,
          observedValue: rows[badNumericRows[0]][col.name],
          expectedCondition: `Valid numeric ${col.inferredType}`,
          evidenceSummary: `${badNumericRows.length} row(s) contain non-numeric characters in "${col.name}" (e.g. "${rows[badNumericRows[0]][col.name]}").`,
          explanation: 'Text values in numeric columns cause type-cast exceptions or silent zeroing during aggregation.',
          status: 'open',
        });
      }
    }
  }

  // 4. OUT-OF-RANGE VALUES
  for (const col of profiles) {
    if (col.inferredType !== 'number' && col.inferredType !== 'currency') continue;
    const isNonNegativeField = /amount|price|total|cost|qty|quantity|seats|weight|fee|transit|days|mrr|discount/i.test(
      col.name
    );
    const isPercentField = /discount_pct|percent|rate|pct/i.test(col.name);

    const outOfRangeRows: number[] = [];
    rows.forEach((row, idx) => {
      const num = parseNumericValue(row[col.name] ?? '');
      if (num === null) return;
      if (isNonNegativeField && num < 0) {
        outOfRangeRows.push(idx);
        invalidValidityCells.add(`${idx}::${col.name}`);
      } else if (/qty|quantity|seats|weight_kg/i.test(col.name) && num <= 0) {
        outOfRangeRows.push(idx);
        invalidValidityCells.add(`${idx}::${col.name}`);
      } else if (isPercentField && (num < 0 || num > 100)) {
        outOfRangeRows.push(idx);
        invalidValidityCells.add(`${idx}::${col.name}`);
      }
    });

    if (outOfRangeRows.length > 0) {
      const sampleVal = rows[outOfRangeRows[0]][col.name];
      const issueId = pushIssue({
        title: `Out-of-range values in "${col.name}"`,
        category: 'out_of_range',
        nature: 'verified_failure',
        severity: 'critical',
        affectedColumn: col.name,
        affectedRowIndices: outOfRangeRows,
        affectedRowCount: outOfRangeRows.length,
        observedValue: sampleVal,
        expectedCondition: isPercentField ? '0 <= value <= 100' : 'Positive non-negative value (> 0)',
        evidenceSummary: `${outOfRangeRows.length} row(s) violate physical/business bounds in "${col.name}" (e.g. "${sampleVal}" at row ${outOfRangeRows[0] + 1}).`,
        explanation: 'Impossible negative quantities, weights, or out-of-bounds percentages distort revenue and operational SLAs.',
        status: 'open',
      });

      for (const rIdx of outOfRangeRows.slice(0, 5)) {
        pushCorrection({
          issueId,
          issueCode: makeIssueCode(issueCounter - 1),
          rowIndex: rIdx,
          columnName: col.name,
          originalValue: rows[rIdx][col.name],
          proposedValue: '[VERIFY WITH OWNER]',
          reason: `Value "${rows[rIdx][col.name]}" violates valid range for "${col.name}".`,
          supportingEvidence: `Row ${rIdx + 1} has out-of-range value "${rows[rIdx][col.name]}".`,
          confidence: 'manual_verification',
          reviewStatus: 'pending',
          reviewerNote: '',
          source: 'deterministic',
        });
      }
    }
  }

  // 5. INCONSISTENT CATEGORIES
  for (const col of profiles) {
    if (col.inferredType !== 'category') continue;
    if (col.nonEmptyCount >= 2) {
      consistencyChecksSet.add('category_drift');
    }
    const canonicalGroups = new Map<string, Map<string, number[]>>();

    rows.forEach((row, idx) => {
      const raw = (row[col.name] || '').trim();
      if (isMissingValue(raw)) return;
      const canonical = raw.toLowerCase().replace(/[\s_-]+/g, '');
      const variantMap = canonicalGroups.get(canonical) || new Map<string, number[]>();
      const list = variantMap.get(raw) || [];
      list.push(idx);
      variantMap.set(raw, list);
      canonicalGroups.set(canonical, variantMap);
    });

    const driftedRows: number[] = [];
    const variantPairs: Array<{ canonical: string; dominant: string; variants: Array<{ val: string; rows: number[] }> }> = [];

    for (const [canonical, variantMap] of canonicalGroups.entries()) {
      if (variantMap.size > 1) {
        const sorted = Array.from(variantMap.entries()).sort((a, b) => b[1].length - a[1].length);
        const dominant = sorted[0][0];
        const nonDominant = sorted.slice(1).map(([val, rIdxs]) => ({ val, rows: rIdxs }));
        for (const nd of nonDominant) driftedRows.push(...nd.rows);
        variantPairs.push({ canonical, dominant, variants: nonDominant });
      }
    }

    if (driftedRows.length > 0 && variantPairs.length > 0) {
      const firstPair = variantPairs[0];
      const issueId = pushIssue({
        title: `Inconsistent category labels in "${col.name}"`,
        category: 'inconsistent_categories',
        nature: 'verified_failure',
        severity: 'medium',
        affectedColumn: col.name,
        affectedRowIndices: driftedRows,
        affectedRowCount: driftedRows.length,
        observedValue: `${firstPair.dominant} vs ${firstPair.variants.map((v) => v.val).join(', ')}`,
        expectedCondition: `Consistent canonical label (e.g. "${firstPair.dominant}")`,
        evidenceSummary: `Found ${driftedRows.length} row(s) with case/separator drift in "${col.name}" (e.g., "${firstPair.variants[0].val}" instead of "${firstPair.dominant}").`,
        explanation: 'Inconsistent category spelling fragments group-by aggregations, cohort dashboards, and routing rules.',
        status: 'open',
      });

      let added = 0;
      for (const pair of variantPairs) {
        for (const variant of pair.variants) {
          for (const rIdx of variant.rows) {
            if (added >= 8) break;
            pushCorrection({
              issueId,
              issueCode: makeIssueCode(issueCounter - 1),
              rowIndex: rIdx,
              columnName: col.name,
              originalValue: variant.val,
              proposedValue: pair.dominant,
              reason: `Normalize category label "${variant.val}" to dominant form "${pair.dominant}".`,
              supportingEvidence: `"${pair.dominant}" is the dominant canonical label in "${col.name}" while "${variant.val}" differs only by casing/separators.`,
              confidence: 'high',
              reviewStatus: 'pending',
              reviewerNote: '',
              source: 'deterministic',
            });
            added += 1;
          }
        }
      }
    }
  }

  // 6. CROSS-COLUMN CONTRADICTIONS
  // 6a. Chronological pairs (order_date vs ship_date / delivery_date, contract_start vs renewal_date)
  const datePairs: Array<[RegExp, RegExp, string]> = [
    [/order_date|start_date|contract_start|dispatch_date/i, /ship_date|delivery_date|end_date|renewal_date/i, 'End/delivery date precedes start/order date'],
  ];

  for (const [startRe, endRe, label] of datePairs) {
    const startCol = primary.headers.find((h) => startRe.test(h));
    const endCol = primary.headers.find((h) => endRe.test(h) && h !== startCol);
    if (startCol && endCol) {
      const badRows: number[] = [];
      let comparableDatePairs = 0;
      rows.forEach((row, idx) => {
        const d1 = parseFlexibleDate(row[startCol] || '');
        const d2 = parseFlexibleDate(row[endCol] || '');
        if (d1 && d2) {
          comparableDatePairs += 1;
          if (d2.timestamp < d1.timestamp) {
            badRows.push(idx);
          }
        }
      });
      if (comparableDatePairs >= 1) {
        consistencyChecksSet.add('date_order');
      }
      if (badRows.length > 0) {
        const r0 = badRows[0];
        pushIssue({
          title: `Date contradiction: "${endCol}" precedes "${startCol}"`,
          category: 'cross_column_contradiction',
          nature: 'verified_failure',
          severity: 'critical',
          affectedColumn: `${startCol} / ${endCol}`,
          affectedRowIndices: badRows,
          affectedRowCount: badRows.length,
          observedValue: `${endCol}=${rows[r0][endCol]} < ${startCol}=${rows[r0][startCol]}`,
          expectedCondition: `${endCol} >= ${startCol}`,
          evidenceSummary: `${badRows.length} record(s) have "${endCol}" earlier than "${startCol}" (first at row ${r0 + 1}).`,
          explanation: `${label}, indicating swapped columns, backdated edits, or timezone/entry errors.`,
          status: 'open',
        });
      }
    }
  }

  // 6b. Arithmetic check: quantity/seats * unit_price == total_amount (with optional discount_pct)
  const qtyCol = primary.headers.find((h) => /^(quantity|qty|seats|units)$/i.test(h));
  const unitCol = primary.headers.find((h) => /^(unit_price|price_per_seat|rate)$/i.test(h));
  const totalCol = primary.headers.find((h) => /^(total_amount|invoice_total|amount|total_cost)$/i.test(h));
  const discCol = primary.headers.find((h) => /discount_pct/i.test(h));

  if (qtyCol && unitCol && totalCol) {
    const mismatchRows: Array<{ idx: number; observed: number; expected: number }> = [];
    let comparableArithmeticRows = 0;
    rows.forEach((row, idx) => {
      const q = parseNumericValue(row[qtyCol] || '');
      const u = parseNumericValue(row[unitCol] || '');
      const t = parseNumericValue(row[totalCol] || '');
      const d = discCol ? parseNumericValue(row[discCol] || '') ?? 0 : 0;
      if (q !== null && u !== null && t !== null && q > 0 && u >= 0) {
        comparableArithmeticRows += 1;
        const expected = Number((q * u * (1 - d / 100)).toFixed(2));
        if (Math.abs(t - expected) > Math.max(1.0, expected * 0.02)) {
          mismatchRows.push({ idx, observed: t, expected });
        }
      }
    });
    if (comparableArithmeticRows >= 1) {
      consistencyChecksSet.add('arithmetic_line_item');
    }

    if (mismatchRows.length > 0) {
      const first = mismatchRows[0];
      const issueId = pushIssue({
        title: `Arithmetic mismatch in "${totalCol}"`,
        category: 'cross_column_contradiction',
        nature: 'verified_failure',
        severity: 'critical',
        affectedColumn: totalCol,
        affectedRowIndices: mismatchRows.map((m) => m.idx),
        affectedRowCount: mismatchRows.length,
        observedValue: `${totalCol}=${first.observed} (row ${first.idx + 1})`,
        expectedCondition: `${qtyCol} × ${unitCol}${discCol ? ` × (1 - ${discCol}/100)` : ''} ≈ ${first.expected}`,
        evidenceSummary: `${mismatchRows.length} row(s) fail line-item arithmetic check (row ${first.idx + 1}: observed ${first.observed}, expected ${first.expected}).`,
        explanation: 'Line-item billing totals contradict unit price and seat/quantity multipliers.',
        status: 'open',
      });

      for (const m of mismatchRows.slice(0, 5)) {
        pushCorrection({
          issueId,
          issueCode: makeIssueCode(issueCounter - 1),
          rowIndex: m.idx,
          columnName: totalCol,
          originalValue: rows[m.idx][totalCol],
          proposedValue: String(m.expected),
          reason: `Align "${totalCol}" with ${qtyCol} × ${unitCol} arithmetic.`,
          supportingEvidence: `Row ${m.idx + 1}: ${rows[m.idx][qtyCol]} × ${rows[m.idx][unitCol]} = ${m.expected} (observed ${m.observed}).`,
          confidence: 'medium',
          reviewStatus: 'pending',
          reviewerNote: '',
          source: 'deterministic',
        });
      }
    }
  }

  // 6c. Status vs Amount contradiction (Cancelled/Refunded with positive un-refunded charge or Paid with 0)
  const statusCol = primary.headers.find((h) => /^(status|payment_status|order_status)$/i.test(h));
  const amountCol = totalCol || primary.headers.find((h) => /amount|total|revenue|mrr/i.test(h));
  if (statusCol && amountCol) {
    const statusMismatchRows: number[] = [];
    let comparableStatusRows = 0;
    rows.forEach((row, idx) => {
      const st = (row[statusCol] || '').trim().toLowerCase();
      const amt = parseNumericValue(row[amountCol] || '');
      if (!isMissingValue(st) && amt !== null) {
        comparableStatusRows += 1;
        if ((st === 'cancelled' || st === 'void' || st === 'failed') && amt > 0) {
          statusMismatchRows.push(idx);
        }
      }
    });
    if (comparableStatusRows >= 1) {
      consistencyChecksSet.add('status_vs_amount');
    }
    if (statusMismatchRows.length > 0) {
      const r0 = statusMismatchRows[0];
      pushIssue({
        title: `Status contradiction: "${statusCol}" vs "${amountCol}"`,
        category: 'cross_column_contradiction',
        nature: 'verified_failure',
        severity: 'high',
        affectedColumn: `${statusCol} / ${amountCol}`,
        affectedRowIndices: statusMismatchRows,
        affectedRowCount: statusMismatchRows.length,
        observedValue: `${statusCol}="${rows[r0][statusCol]}", ${amountCol}=${rows[r0][amountCol]}`,
        expectedCondition: `Cancelled/void records should have ${amountCol} = 0 or settlement reversal`,
        evidenceSummary: `${statusMismatchRows.length} cancelled/failed record(s) still carry a positive ${amountCol}.`,
        explanation: 'Counting positive revenue or payouts on cancelled records overstates recognized financials.',
        status: 'open',
      });
    }
  }

  // 7. SUSPICIOUS RELATIONSHIPS (Reference CSV Join + Intra-CSV Entity Grouping)
  const entityCol =
    detectedJoinKey ||
    primary.headers.find((h) => /(customer|account|client|vendor|warehouse)_id$/i.test(h));

  if (reference && detectedJoinKey) {
    const refJoinCol =
      reference.headers.find((h) => h.toLowerCase() === detectedJoinKey.toLowerCase()) ||
      reference.headers[0];
    const refMap = new Map<string, Record<string, string>>();
    for (const rRow of reference.rows) {
      const key = (rRow[refJoinCol] || '').trim();
      if (key) refMap.set(key.toLowerCase(), rRow);
    }

    const orphanRows: number[] = [];
    const inactiveEntityRows: number[] = [];
    const attrMismatchRows: Array<{ idx: number; col: string; primaryVal: string; refVal: string }> = [];

    const refStatusCol = reference.headers.find((h) => /status|state/i.test(h));
    const sharedCheckCols = primary.headers.filter((h) => {
      const lower = h.toLowerCase();
      if (lower === detectedJoinKey.toLowerCase()) return false;
      return (
        /(tier|plan|region|country|segment|currency|warehouse_region)$/i.test(lower) &&
        reference.headers.some((rh) => rh.toLowerCase() === lower)
      );
    });

    let joinableRowsCount = 0;
    rows.forEach((row, idx) => {
      const keyVal = (row[detectedJoinKey] || '').trim();
      if (isMissingValue(keyVal)) return;
      joinableRowsCount += 1;
      const refRow = refMap.get(keyVal.toLowerCase());
      if (!refRow) {
        orphanRows.push(idx);
        return;
      }

      if (refStatusCol) {
        const refSt = (refRow[refStatusCol] || '').trim().toLowerCase();
        if (['inactive', 'closed', 'suspended', 'decommissioned', 'churned'].includes(refSt)) {
          inactiveEntityRows.push(idx);
        }
      }

      for (const sCol of sharedCheckCols) {
        const refMatchCol = reference.headers.find((rh) => rh.toLowerCase() === sCol.toLowerCase());
        if (!refMatchCol) continue;
        const pVal = (row[sCol] || '').trim();
        const rVal = (refRow[refMatchCol] || '').trim();
        if (pVal && rVal && pVal.toLowerCase().replace(/[\s_-]+/g, '') !== rVal.toLowerCase().replace(/[\s_-]+/g, '')) {
          attrMismatchRows.push({ idx, col: sCol, primaryVal: pVal, refVal: rVal });
        }
      }
    });
    if (joinableRowsCount >= 1) {
      consistencyChecksSet.add('reference_join');
    }

    if (orphanRows.length > 0) {
      const r0 = orphanRows[0];
      pushIssue({
        title: `Orphan foreign key in "${detectedJoinKey}"`,
        category: 'suspicious_relationship',
        nature: 'verified_failure',
        severity: 'critical',
        affectedColumn: detectedJoinKey,
        affectedRowIndices: orphanRows,
        affectedRowCount: orphanRows.length,
        entityKeyColumn: detectedJoinKey,
        entityKeyValue: rows[r0][detectedJoinKey],
        observedValue: `${rows[r0][detectedJoinKey]} (not found in ${reference.fileName})`,
        expectedCondition: `Valid "${detectedJoinKey}" present in ${reference.fileName}`,
        evidenceSummary: `${orphanRows.length} row(s) reference a "${detectedJoinKey}" absent from "${reference.fileName}".`,
        explanation: 'Orphan keys break relational joins and indicate unsynced master records or fabricated IDs.',
        status: 'open',
      });
    }

    if (inactiveEntityRows.length > 0) {
      const r0 = inactiveEntityRows[0];
      const entityVal = rows[r0][detectedJoinKey];
      const refRow = refMap.get(entityVal.toLowerCase());
      const refSt = refStatusCol && refRow ? refRow[refStatusCol] : 'inactive';
      const issueId = pushIssue({
        title: `Activity recorded for ${refSt} master entity (${entityVal})`,
        category: 'suspicious_relationship',
        nature: 'verified_failure',
        severity: 'critical',
        affectedColumn: detectedJoinKey,
        affectedRowIndices: inactiveEntityRows,
        affectedRowCount: inactiveEntityRows.length,
        entityKeyColumn: detectedJoinKey,
        entityKeyValue: entityVal,
        observedValue: `${detectedJoinKey}=${entityVal} has ${refStatusCol}="${refSt}" in ${reference.fileName}`,
        expectedCondition: `Active entity status in ${reference.fileName}`,
        evidenceSummary: `All field checks on row ${r0 + 1} pass individually, yet ${detectedJoinKey}="${entityVal}" is marked "${refSt}" in "${reference.fileName}".`,
        explanation: 'Transactions or shipments linked to closed/inactive accounts signal stale webhooks, unauthorized reuse, or missed offboarding.',
        status: 'open',
      });

      for (const rIdx of inactiveEntityRows.slice(0, 4)) {
        pushCorrection({
          issueId,
          issueCode: makeIssueCode(issueCounter - 1),
          rowIndex: rIdx,
          columnName: detectedJoinKey,
          originalValue: rows[rIdx][detectedJoinKey],
          proposedValue: '[VERIFY WITH OWNER]',
          reason: `Referenced entity "${rows[rIdx][detectedJoinKey]}" is ${refSt} in ${reference.fileName}.`,
          supportingEvidence: `Cross-table lookup on ${detectedJoinKey}="${rows[rIdx][detectedJoinKey]}" matched ${refStatusCol}="${refSt}".`,
          confidence: 'manual_verification',
          reviewStatus: 'pending',
          reviewerNote: '',
          source: 'deterministic',
        });
      }
    }

    if (attrMismatchRows.length > 0) {
      const first = attrMismatchRows[0];
      const issueId = pushIssue({
        title: `Cross-table mismatch in "${first.col}" against ${reference.fileName}`,
        category: 'suspicious_relationship',
        nature: 'verified_failure',
        severity: 'high',
        affectedColumn: first.col,
        affectedRowIndices: attrMismatchRows.map((m) => m.idx),
        affectedRowCount: attrMismatchRows.length,
        entityKeyColumn: detectedJoinKey,
        entityKeyValue: rows[first.idx][detectedJoinKey],
        observedValue: `${first.col}="${first.primaryVal}" vs reference "${first.refVal}"`,
        expectedCondition: `Attribute "${first.col}" matches master table "${reference.fileName}"`,
        evidenceSummary: `${attrMismatchRows.length} record(s) carry "${first.col}" values contradicting the master record in "${reference.fileName}".`,
        explanation: 'Divergent tier, region, or plan attributes cause wrong pricing discounts and misrouted fulfillment.',
        status: 'open',
      });

      for (const m of attrMismatchRows.slice(0, 5)) {
        pushCorrection({
          issueId,
          issueCode: makeIssueCode(issueCounter - 1),
          rowIndex: m.idx,
          columnName: m.col,
          originalValue: m.primaryVal,
          proposedValue: m.refVal,
          reason: `Align "${m.col}" with authoritative master table "${reference.fileName}".`,
          supportingEvidence: `Master record for ${detectedJoinKey}="${rows[m.idx][detectedJoinKey]}" specifies "${m.refVal}".`,
          confidence: 'medium',
          reviewStatus: 'pending',
          reviewerNote: '',
          source: 'deterministic',
        });
      }
    }
  }

  // Intra-CSV suspicious rapid split / entity contradiction (exclude exact duplicate full-row clones)
  if (entityCol && amountCol) {
    const dateCol = primary.headers.find((h) => profiles.find((p) => p.name === h)?.inferredType === 'date');
    if (dateCol) {
      const bucketMap = new Map<string, number[]>();
      const distinctCandidateSigs = new Set<string>();
      rows.forEach((row, idx) => {
        const eVal = (row[entityCol] || '').trim();
        const dParsed = parseFlexibleDate(row[dateCol] || '');
        const amt = parseNumericValue(row[amountCol] || '');
        if (!isMissingValue(eVal) && dParsed && amt !== null && amt > 0) {
          distinctCandidateSigs.add(rowSignature(row));
          const key = `${eVal.toLowerCase()}::${dParsed.iso}::${amt.toFixed(2)}`;
          const list = bucketMap.get(key) || [];
          list.push(idx);
          bucketMap.set(key, list);
        }
      });

      if (distinctCandidateSigs.size >= 2) {
        consistencyChecksSet.add('intra_entity_cadence');
      }

      const splitIndices: number[] = [];
      for (const idxs of bucketMap.values()) {
        if (idxs.length <= 1) continue;
        // Collapse exact full-row duplicates to one representative per distinct payload
        const seenSigs = new Set<string>();
        const distinctReps: number[] = [];
        for (const rIdx of idxs) {
          const sig = rowSignature(rows[rIdx]);
          if (!seenSigs.has(sig)) {
            seenSigs.add(sig);
            distinctReps.push(rIdx);
          }
        }
        // Only flag when >= 2 genuinely distinct records share entity, date, and amount
        if (distinctReps.length > 1) {
          splitIndices.push(...distinctReps);
        }
      }

      if (splitIndices.length > 0) {
        pushIssue({
          title: `Repeated identical-amount activity for same entity on same day`,
          category: 'suspicious_relationship',
          nature: 'statistical_anomaly',
          severity: 'high',
          affectedColumn: `${entityCol} / ${amountCol}`,
          affectedRowIndices: splitIndices,
          affectedRowCount: splitIndices.length,
          entityKeyColumn: entityCol,
          entityKeyValue: rows[splitIndices[0]][entityCol],
          observedValue: `${splitIndices.length} distinct records share identical ${entityCol}, date, and ${amountCol}`,
          expectedCondition: 'Distinct transaction cadence per entity per day',
          evidenceSummary: `Entity "${rows[splitIndices[0]][entityCol]}" recorded multiple distinct ${amountCol} entries on the same date (rows ${splitIndices.slice(0, 4).map((i) => i + 1).join(', ')}).`,
          explanation: 'Identical same-day charges or shipments across separate IDs for one entity often represent double-posted retries rather than separate events.',
          status: 'open',
        });
      }
    }
  }

  // 8. STATISTICAL ANOMALIES (Global IQR/Z-score + Entity-Specific Baseline Spike)
  for (const col of profiles) {
    if (col.inferredType !== 'number' && col.inferredType !== 'currency') continue;
    if (col.iqrHigh === undefined || col.mean === undefined || col.stdDev === undefined) continue;

    if (totalRows >= 5 && col.nonEmptyCount >= 5 && col.stdDev > 0) {
      anomalyChecksSet.add('numeric_distribution');
    }

    // Entity-contextual baseline spikes first
    if (entityCol && /amount|total|cost|revenue|spend|mrr|weight/i.test(col.name)) {
      const entitySeries = new Map<string, Array<{ idx: number; val: number }>>();
      rows.forEach((row, idx) => {
        const eVal = (row[entityCol] || '').trim();
        const num = parseNumericValue(row[col.name] || '');
        if (!isMissingValue(eVal) && num !== null && num > 0) {
          const arr = entitySeries.get(eVal) || [];
          arr.push({ idx, val: num });
          entitySeries.set(eVal, arr);
        }
      });

      const contextualSpikes: Array<{ idx: number; entity: string; val: number; baselineMedian: number }> = [];
      let hasEligibleSeries = false;
      for (const [entity, series] of entitySeries.entries()) {
        if (series.length < 3) continue;
        hasEligibleSeries = true;
        const sorted = [...series].sort((a, b) => a.val - b.val);
        const medianVal = sorted[Math.floor((sorted.length - 1) / 2)].val;
        if (medianVal <= 0) continue;
        for (const pt of series) {
          if (pt.val >= medianVal * 4.5 && pt.val - medianVal > 100) {
            contextualSpikes.push({ idx: pt.idx, entity, val: pt.val, baselineMedian: medianVal });
          }
        }
      }
      if (totalRows >= 5 && hasEligibleSeries) {
        anomalyChecksSet.add('entity_baseline');
      }

      if (contextualSpikes.length > 0) {
        const first = contextualSpikes[0];
        pushIssue({
          title: `Contextual entity spike in "${col.name}" (${first.entity})`,
          category: 'statistical_anomaly',
          nature: 'statistical_anomaly',
          severity: 'high',
          affectedColumn: col.name,
          affectedRowIndices: contextualSpikes.map((s) => s.idx),
          affectedRowCount: contextualSpikes.length,
          entityKeyColumn: entityCol,
          entityKeyValue: first.entity,
          observedValue: `${col.name}=${first.val} vs entity median ${first.baselineMedian}`,
          expectedCondition: `Consistent with ${first.entity} historical baseline (~${first.baselineMedian})`,
          evidenceSummary: `All single-field checks pass, but row ${first.idx + 1} records ${first.val} for ${entityCol}="${first.entity}", which is ${(first.val / first.baselineMedian).toFixed(1)}× higher than that entity's historical median (${first.baselineMedian}).`,
          explanation: 'Contextual anomalies reveal compromised accounts, decimal-shift typos, or extraordinary unapproved orders that pass global bounds.',
          status: 'open',
        });
      }
    }

    // Global IQR / Z-score outliers
    const upperFence = Math.max(col.iqrHigh, (col.mean || 0) + 3.0 * (col.stdDev || 0));
    const outlierRows: number[] = [];
    rows.forEach((row, idx) => {
      const num = parseNumericValue(row[col.name] || '');
      if (num !== null && num > 0 && num > upperFence && col.stdDev! > 0) {
        outlierRows.push(idx);
      }
    });

    if (outlierRows.length > 0 && outlierRows.length <= Math.max(5, Math.floor(rows.length * 0.1))) {
      pushIssue({
        title: `Global statistical outlier in "${col.name}"`,
        category: 'statistical_anomaly',
        nature: 'statistical_anomaly',
        severity: 'medium',
        affectedColumn: col.name,
        affectedRowIndices: outlierRows,
        affectedRowCount: outlierRows.length,
        observedValue: rows[outlierRows[0]][col.name],
        expectedCondition: `Typical distribution upper fence <= ${upperFence.toFixed(2)} (mean ${col.mean}, median ${col.median})`,
        evidenceSummary: `${outlierRows.length} value(s) exceed upper statistical fence (${upperFence.toFixed(2)}) in "${col.name}".`,
        explanation: 'Statistical outliers require human verification to confirm whether they represent valid large transactions or unit/decimal errors.',
        status: 'open',
      });
    }
  }

  // 9. UNEXPECTED PATTERN SHIFTS (Temporal bucket volume or null-rate spikes)
  const primaryDateCol = profiles.find((p) => p.inferredType === 'date')?.name;
  if (primaryDateCol) {
    const monthBuckets = new Map<string, number[]>();
    rows.forEach((row, idx) => {
      const d = parseFlexibleDate(row[primaryDateCol] || '');
      if (d) {
        const ym = d.iso.slice(0, 7);
        const list = monthBuckets.get(ym) || [];
        list.push(idx);
        monthBuckets.set(ym, list);
      }
    });

    if (monthBuckets.size >= 3) {
      if (totalRows >= 5) {
        anomalyChecksSet.add('temporal_volume');
      }
      const counts = Array.from(monthBuckets.entries()).map(([ym, idxs]) => ({ ym, idxs, count: idxs.length }));
      const sortedCounts = [...counts].sort((a, b) => a.count - b.count);
      const medianBucketCount = sortedCounts[Math.floor(sortedCounts.length / 2)].count;
      const spikeBucket = counts.find((c) => c.count >= Math.max(4, medianBucketCount * 2.4));

      if (spikeBucket) {
        pushIssue({
          title: `Unexpected volume surge in period ${spikeBucket.ym}`,
          category: 'pattern_shift',
          nature: 'statistical_anomaly',
          severity: 'medium',
          affectedColumn: primaryDateCol,
          affectedRowIndices: spikeBucket.idxs,
          affectedRowCount: spikeBucket.count,
          observedValue: `${spikeBucket.count} records in ${spikeBucket.ym} (median ${medianBucketCount}/month)`,
          expectedCondition: `Stable monthly volume near ~${medianBucketCount} records`,
          evidenceSummary: `Period ${spikeBucket.ym} exhibits ${(spikeBucket.count / Math.max(1, medianBucketCount)).toFixed(1)}× the median monthly record volume.`,
          explanation: 'Sudden temporal volume shifts often indicate batch backfill replays, migration duplicates, or seasonal events.',
          status: 'open',
        });
      }
    }
  }

  const meta: DetectionMeta = {
    totalRows,
    totalCols,
    totalCells,
    missingCells,
    validatableColumns,
    validatableCells,
    skippedUnvalidatableCells,
    invalidValidityCells,
    consistencyChecks: Array.from(consistencyChecksSet),
    anomalyChecks: Array.from(anomalyChecksSet),
  };

  let scorecard: QualityScoreBreakdown;
  if (options?.skipProjection) {
    const snap = buildScoreSnapshotFromMeta({ meta, issues });
    scorecard = {
      overallScore: snap.score,
      projectedScore: snap.score,
      verifiedScore: snap.score,
      band: getScoreBand(snap.score),
      assessedWeightRatio: snap.assessedWeightRatio,
      dimensions: snap.dimensions,
      projectedDimensions: snap.dimensions,
      verifiedDimensions: snap.dimensions,
      dimensionAssessments: snap.assessments,
      issueResolutions: {},
      revalidationSummary: {
        patchedCellCount: 0,
        manuallyVerifiedCount: 0,
        rejectedCount: 0,
        resolvedIssueCount: 0,
        partiallyResolvedIssueCount: 0,
        newlyIntroducedIssueCount: 0,
      },
      formulaInputs: {
        totalCells: meta.totalCells,
        missingCells: snap.missingCells,
        validatableCells: meta.validatableCells,
        skippedUnvalidatableCells: meta.skippedUnvalidatableCells,
        validatableColumns: meta.validatableColumns,
        formatAndRangeErrors: snap.formatAndRangeErrors,
        totalRows: meta.totalRows,
        duplicateRows: snap.dupRows,
        consistencyAffectedRows: snap.consistencyRows,
        statisticalAnomalyRows: snap.anomalyRows,
      },
    };
  } else {
    scorecard = recalculateQualityScore(
      primary,
      issues,
      corrections,
      reference,
      detectedJoinKey,
      profiles,
      meta
    );
  }

  return {
    issues,
    corrections,
    scorecard,
    detectedJoinKey,
    meta,
  };
}
