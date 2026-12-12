import assert from 'node:assert/strict';
import test from 'node:test';
import { BUNDLED_DATASETS } from '../../data/sampleDatasets';
import { hydrateWorkspaceScorecard } from '../../lib/workspaceStorage';
import type { CorrectionRecommendation, DatasetWorkspace } from '../../types/datasentinel';
import { parseCsvContent, serializeTableToCsv } from '../csvParser';
import {
  DIMENSION_WEIGHTS,
  isIssueUnresolved,
  recalculateQualityScore,
  runDetectionEngine,
} from '../detector';
import { isMissingValue, profileTable } from '../profiler';
import { createPatchedTable, getCorrectionDisposition } from '../transformer';

function analyzeCsv(primaryCsv: string, refCsv?: string, joinKey?: string) {
  const p = parseCsvContent(primaryCsv, 'primary.csv');
  assert.ok(p.table, p.error || 'Failed to parse primary CSV');
  const r = refCsv ? parseCsvContent(refCsv, 'reference.csv') : undefined;
  const profiles = profileTable(p.table);
  const detection = runDetectionEngine(p.table, profiles, r?.table, joinKey);
  return { table: p.table, refTable: r?.table, profiles, ...detection };
}

test('1. Missing values recognize blank cells, sentinels, and legacy (blank) cleanly', () => {
  const missingTokens = ['', '   ', 'NULL', 'na', 'N/A', 'none', 'NaN', '-', '--', 'unknown', 'TBD', 'undefined', '(blank)'];
  for (const tok of missingTokens) {
    assert.equal(isMissingValue(tok), true, `Expected "${tok}" to be missing`);
  }
  assert.equal(isMissingValue('0'), false);
  assert.equal(isMissingValue('false'), false);
  assert.equal(isMissingValue('alice@example.com'), false);

  const csv = [
    'order_id,customer_id,email',
    'ORD-1,C-1,alice@example.com',
    'ORD-2,C-1,',
    'ORD-3,C-2,NULL',
    'ORD-4,C-2,bob@example.com',
  ].join('\n');

  const { table, profiles, issues, corrections, scorecard } = analyzeCsv(csv);
  const missingIssue = issues.find((i) => i.category === 'missing_values' && i.affectedColumn === 'email');
  assert.ok(missingIssue);
  assert.equal(missingIssue.affectedRowCount, 2);

  // Blank cell stores raw empty string rather than '(blank)'
  const blankCorr = corrections.find((c) => c.issueId === missingIssue.id && c.rowIndex === 1);
  assert.ok(blankCorr);
  assert.equal(blankCorr.originalValue, '');
  assert.equal(blankCorr.proposedValue, 'alice@example.com');

  const beforeCompleteness = scorecard.dimensions.completeness!;
  const approvedBlank = corrections.map((c) =>
    c.id === blankCorr.id ? { ...c, reviewStatus: 'approved' as const } : c
  );
  const next = recalculateQualityScore(table, issues, approvedBlank, undefined, undefined, profiles);

  assert.equal(next.overallScore, scorecard.overallScore);
  assert.ok(next.verifiedDimensions.completeness! > beforeCompleteness);
  assert.equal(next.verifiedScore, next.projectedScore);
  assert.equal(next.issueResolutions[missingIssue.id].remainingAffectedRowCount, 1);
  assert.equal(next.issueResolutions[missingIssue.id].resolutionState, 'partially_resolved');
});

test('2. Rejected corrections never improve any score and never resolve parent issues', () => {
  const csv = [
    'order_id,customer_id,email,order_date',
    'ORD-1,C-1,alice@example.com,2026-01-10',
    'ORD-2,C-1,,01/12/2026',
    'ORD-3,C-2,bad email,2026-01-15',
    'ORD-4,C-3,dave@example.com,2026-01-20',
    'ORD-5,C-4,eve@example.com,2026-01-25',
  ].join('\n');

  const { table, profiles, issues, corrections, scorecard } = analyzeCsv(csv);
  assert.ok(corrections.length > 0);

  const allRejected = corrections.map((c) => ({ ...c, reviewStatus: 'rejected' as const }));
  const next = recalculateQualityScore(table, issues, allRejected, undefined, undefined, profiles);

  assert.equal(next.overallScore, scorecard.overallScore);
  assert.equal(next.projectedScore, scorecard.overallScore);
  assert.equal(next.verifiedScore, scorecard.overallScore);
  assert.equal(next.revalidationSummary.patchedCellCount, 0);
  assert.equal(next.revalidationSummary.rejectedCount, allRejected.length);

  for (const iss of issues) {
    assert.notEqual(next.issueResolutions[iss.id].resolutionState, 'resolved');
  }
});

test('3. Current, Projected, and Verified remain strictly distinct between manual verification and concrete fixes', () => {
  const primaryCsv = [
    'transaction_id,customer_id,order_date,amount,channel',
    'TXN-1,C-100,2026-01-01,100,Web',
    'TXN-2,C-100,2026-01-05,120,Web',
    'TXN-3,C-100,01/10/2026,110,web',
    'TXN-4,C-999,2026-01-15,130,Web',
    'TXN-5,C-100,2026-01-20,140,Web',
  ].join('\n');
  const refCsv = [
    'customer_id,status',
    'C-100,active',
  ].join('\n');

  const { table, refTable, profiles, issues, corrections, detectedJoinKey, scorecard } = analyzeCsv(
    primaryCsv,
    refCsv,
    'customer_id'
  );
  const orphanIssue = issues.find(
    (i) => i.category === 'suspicious_relationship' && i.affectedColumn === 'customer_id'
  );
  assert.ok(orphanIssue);

  // Add a manual verification item simulating AI ISS-004 suggestion ([VERIFY WITH OWNER])
  const manualOrphanCorr: CorrectionRecommendation = {
    id: 'ai_iss_orphan_r3_customer_id',
    issueId: orphanIssue.id,
    issueCode: orphanIssue.issueCode,
    rowIndex: 3,
    columnName: 'customer_id',
    originalValue: 'C-999',
    proposedValue: '[VERIFY WITH OWNER]',
    reason: 'Orphan ID C-999 requires upstream master table check.',
    supportingEvidence: 'Row 4 customer_id=C-999 absent from reference CSV.',
    confidence: 'manual_verification',
    reviewStatus: 'approved',
    reviewerNote: 'Verified manually with account owner',
    source: 'ai_investigation',
    updatedAt: new Date().toISOString(),
  };

  const withManualOnly = recalculateQualityScore(
    table,
    issues,
    [...corrections, manualOrphanCorr],
    refTable,
    detectedJoinKey,
    profiles
  );

  // Verified score must NOT improve from manual verification alone (exported CSV still has C-999)
  assert.equal(withManualOnly.verifiedScore, scorecard.overallScore);
  // Projected score reflects the explicit human verification
  assert.ok(withManualOnly.projectedScore > withManualOnly.verifiedScore);
  assert.equal(withManualOnly.issueResolutions[orphanIssue.id].resolutionState, 'manually_verified');
  assert.equal(getCorrectionDisposition(manualOrphanCorr), 'manually_verified');

  // Now approve a concrete cell patch (ISO date fix)
  const dateFix = corrections.find((c) => c.columnName === 'order_date' && c.proposedValue === '2026-01-10');
  assert.ok(dateFix);
  const withConcreteAndManual = recalculateQualityScore(
    table,
    issues,
    [
      ...corrections.map((c) => (c.id === dateFix.id ? { ...c, reviewStatus: 'approved' as const } : c)),
      manualOrphanCorr,
    ],
    refTable,
    detectedJoinKey,
    profiles
  );

  assert.ok(withConcreteAndManual.verifiedScore > scorecard.overallScore);
  assert.ok(withConcreteAndManual.projectedScore > withConcreteAndManual.verifiedScore);
  // Original CSV row remains completely untouched
  assert.equal(table.rows[2].order_date, '01/10/2026');
  assert.equal(table.rows[3].customer_id, 'C-999');
});

test('4. Partial correction approvals under deterministic slice cap only credit repaired rows', () => {
  const rows = ['order_id,customer_id,email'];
  for (let i = 1; i <= 12; i += 1) {
    rows.push(`ORD-${i},C-1,`);
  }
  rows.push('ORD-13,C-1,team@example.com');
  const csv = rows.join('\n');

  const { table, profiles, issues, corrections } = analyzeCsv(csv);
  const missingIssue = issues.find((i) => i.category === 'missing_values' && i.affectedColumn === 'email');
  assert.ok(missingIssue);
  assert.equal(missingIssue.affectedRowCount, 12);

  // Deterministic engine caps missing suggestions at 5
  const emailCorrs = corrections.filter((c) => c.issueId === missingIssue.id);
  assert.equal(emailCorrs.length, 5);

  const approvedSample = corrections.map((c) =>
    c.issueId === missingIssue.id ? { ...c, reviewStatus: 'approved' as const } : c
  );
  const next = recalculateQualityScore(table, issues, approvedSample, undefined, undefined, profiles);

  // Remaining findings still detect 7 missing email rows!
  assert.equal(next.issueResolutions[missingIssue.id].remainingAffectedRowCount, 7);
  assert.equal(next.issueResolutions[missingIssue.id].resolutionState, 'partially_resolved');
  assert.ok(next.verifiedDimensions.completeness! < 100);
});

test('5. Deterministic post-patch revalidation catches secondary regressions introduced by a patch', () => {
  const csv = [
    'order_id,quantity,unit_price,total_amount',
    'ORD-1,2,50,100',
    'ORD-2,3,50,150',
    'ORD-3,4,50,200',
    'ORD-4,5,50,bad_num',
    'ORD-5,6,50,300',
  ].join('\n');

  const { table, profiles, issues } = analyzeCsv(csv);
  const nonNumIssue = issues.find((i) => i.category === 'invalid_formats' && i.affectedColumn === 'total_amount');
  assert.ok(nonNumIssue);

  // Suppose a patch replaces "bad_num" with "999" (valid number, but violates 5 * 50 = 250!)
  const badPatch: CorrectionRecommendation = {
    id: 'cor_custom_bad',
    issueId: nonNumIssue.id,
    issueCode: nonNumIssue.issueCode,
    rowIndex: 3,
    columnName: 'total_amount',
    originalValue: 'bad_num',
    proposedValue: '999',
    reason: 'Manual numeric patch',
    supportingEvidence: 'Test regression case',
    confidence: 'medium',
    reviewStatus: 'approved',
    reviewerNote: '',
    source: 'deterministic',
    updatedAt: new Date().toISOString(),
  };

  const next = recalculateQualityScore(table, issues, [badPatch], undefined, undefined, profiles);
  assert.equal(next.verifiedDimensions.validity, 100); // format fixed
  assert.ok(next.verifiedDimensions.consistency! < 100); // arithmetic contradiction newly caught!
  assert.ok(next.revalidationSummary.newlyIntroducedIssueCount >= 1);
});

test('6. Validity denominator scopes to rule-checked columns only and excludes unvalidated text columns', () => {
  const compactCsv = [
    'record_id,email',
    'R-1,alice@example.com',
    'R-2,bad_email',
    'R-3,carol@example.com',
    'R-4,dave@example.com',
  ].join('\n');

  const wideTextCsv = [
    'record_id,email,notes,address,comments,description',
    'R-1,alice@example.com,Alpha note text,123 Oak St,Some comment one,Long description A',
    'R-2,bad_email,Beta note text,456 Pine St,Some comment two,Long description B',
    'R-3,carol@example.com,Gamma note text,789 Elm St,Some comment three,Long description C',
    'R-4,dave@example.com,Delta note text,321 Maple St,Some comment four,Long description D',
  ].join('\n');

  const resCompact = analyzeCsv(compactCsv);
  const resWide = analyzeCsv(wideTextCsv);

  assert.equal(resCompact.scorecard.formulaInputs.validatableCells, 4);
  assert.equal(resWide.scorecard.formulaInputs.validatableCells, 4);
  assert.equal(resCompact.scorecard.dimensions.validity, 75);
  assert.equal(resWide.scorecard.dimensions.validity, 75);

  const textOnlyCsv = [
    'record_id,name,notes',
    'R-1,Alice Smith,Initial onboarding note',
    'R-2,Bob Jones,Second customer note',
  ].join('\n');
  const resTextOnly = analyzeCsv(textOnlyCsv);
  assert.equal(resTextOnly.scorecard.dimensionAssessments.validity.status, 'not_applicable');
  assert.equal(resTextOnly.scorecard.dimensions.validity, null);
});

test('7. Exact full-row duplicates are excluded from same-day Consistency, while distinct same-day records still flag', () => {
  const exactDupCsv = [
    'transaction_id,customer_id,order_date,amount,channel',
    'TXN-100,C-101,2026-02-01,250,Web',
    'TXN-100,C-101,2026-02-01,250,Web',
    'TXN-102,C-102,2026-02-02,120,Web',
    'TXN-103,C-103,2026-02-03,140,Mobile',
    'TXN-104,C-104,2026-02-04,160,Web',
  ].join('\n');

  const exactRes = analyzeCsv(exactDupCsv);
  assert.ok(exactRes.issues.some((i) => i.category === 'duplicate_records'));
  assert.equal(
    exactRes.issues.some((i) => i.category === 'suspicious_relationship'),
    false,
    'Exact duplicate rows must not also double-penalize Consistency via same-day identical-amount rule'
  );
  assert.equal(exactRes.scorecard.dimensions.consistency, 100);

  const distinctSameDayCsv = [
    'transaction_id,customer_id,order_date,amount,channel',
    'TXN-201,C-101,2026-02-01,250,Web',
    'TXN-202,C-101,2026-02-01,250,Web',
    'TXN-203,C-102,2026-02-02,120,Web',
    'TXN-204,C-103,2026-02-03,140,Mobile',
    'TXN-205,C-104,2026-02-04,160,Web',
  ].join('\n');

  const splitRes = analyzeCsv(distinctSameDayCsv);
  assert.equal(splitRes.scorecard.dimensions.uniqueness, 100);
  assert.ok(
    splitRes.issues.some((i) => i.category === 'suspicious_relationship'),
    'Distinct transactions sharing entity, date, and amount must still be detected'
  );
  assert.ok(splitRes.scorecard.dimensions.consistency! < 100);
});

test('8. Consistency & Anomaly Stability report applicability/evidence status and assessedWeightRatio accurately', () => {
  // Small 2-row text-only CSV
  const tinyCsv = [
    'record_id,name,notes',
    '1,Alice,Primary account holder note',
    '2,Bob,Secondary account holder note',
  ].join('\n');
  const tiny = analyzeCsv(tinyCsv);
  assert.equal(tiny.scorecard.dimensionAssessments.consistency.status, 'not_applicable');
  assert.equal(tiny.scorecard.dimensions.consistency, null);
  assert.equal(tiny.scorecard.dimensionAssessments.anomalyStability.status, 'insufficient_evidence');
  assert.equal(tiny.scorecard.dimensions.anomalyStability, null);
  assert.equal(tiny.scorecard.dimensionAssessments.validity.status, 'not_applicable');
  assert.equal(tiny.scorecard.dimensions.validity, null);
  // Only Completeness (0.25) + Uniqueness (0.15) assessed => 0.40
  assert.equal(tiny.scorecard.assessedWeightRatio, 0.4);
  assert.equal(tiny.scorecard.overallScore, 100);

  // Header-only 0-row table does not divide by zero or emit NaN
  const emptyTable = { fileName: 'empty.csv', headers: ['id', 'amount', 'email'], rows: [] };
  const emptyProfiles = profileTable(emptyTable);
  const empty = runDetectionEngine(emptyTable, emptyProfiles);
  assert.equal(Number.isNaN(empty.scorecard.overallScore), false);
  assert.equal(empty.scorecard.assessedWeightRatio, 0);
  assert.equal(empty.scorecard.dimensionAssessments.completeness.status, 'insufficient_evidence');

  // Verify base weights remain strictly unchanged
  const weightSum =
    DIMENSION_WEIGHTS.completeness +
    DIMENSION_WEIGHTS.validity +
    DIMENSION_WEIGHTS.uniqueness +
    DIMENSION_WEIGHTS.consistency +
    DIMENSION_WEIGHTS.anomalyStability;
  assert.equal(Number(weightSum.toFixed(2)), 1.0);
});

test('9. Regression checks across all 3 bundled datasets & legacy workspace hydration', () => {
  for (const spec of BUNDLED_DATASETS) {
    const p = parseCsvContent(spec.primaryCsv, spec.primaryFileName);
    const r = parseCsvContent(spec.referenceCsv, spec.referenceFileName);
    assert.ok(p.table && r.table, `Failed parsing bundled dataset ${spec.id}`);

    const profiles = profileTable(p.table);
    const out = runDetectionEngine(p.table, profiles, r.table, spec.joinKey);

    assert.equal(out.scorecard.assessedWeightRatio, 1);
    assert.ok(out.issues.length > 0, `Expected findings in ${spec.id}`);
    assert.ok(out.scorecard.overallScore < 100);
    assert.equal(out.scorecard.projectedScore, out.scorecard.overallScore);
    assert.equal(out.scorecard.verifiedScore, out.scorecard.overallScore);

    // Approve all high-confidence concrete suggestions and revalidate exported CSV
    const updatedCorrs = out.corrections.map((c) =>
      c.confidence === 'high' && c.proposedValue !== '[VERIFY WITH OWNER]'
        ? { ...c, reviewStatus: 'approved' as const }
        : c
    );
    const nextScore = recalculateQualityScore(
      p.table,
      out.issues,
      updatedCorrs,
      r.table,
      out.detectedJoinKey,
      profiles
    );
    assert.ok(nextScore.verifiedScore >= out.scorecard.overallScore);

    // Exported CSV parses cleanly and matches Verified Score
    const { table: patchedTable } = createPatchedTable(p.table, updatedCorrs);
    const csvString = serializeTableToCsv(patchedTable.headers, patchedTable.rows);
    const reparsed = parseCsvContent(csvString, spec.primaryFileName);
    assert.ok(reparsed.table);
    const reProfile = profileTable(reparsed.table);
    const reRun = runDetectionEngine(reparsed.table, reProfile, r.table, spec.joinKey);
    assert.equal(reRun.scorecard.overallScore, nextScore.verifiedScore);
  }

  // Verify orphan foreign key CUST-1099 specifically in BUNDLED_DATASETS[0]
  const ecom = BUNDLED_DATASETS[0];
  const eRes = analyzeCsv(ecom.primaryCsv, ecom.referenceCsv, ecom.joinKey);
  const orphanIssue = eRes.issues.find(
    (i) => i.category === 'suspicious_relationship' && i.entityKeyValue === 'CUST-1099'
  );
  assert.ok(orphanIssue, 'Expected orphan CUST-1099 in bundled dataset 0');

  // Verify hydration sanitizes legacy falsely 'resolved' rejected issue without losing review decisions
  const staleWs: DatasetWorkspace = {
    id: 'ds_legacy',
    name: 'Legacy',
    uploadedAt: '2026-01-01T00:00:00.000Z',
    storageMode: 'demo',
    primaryTable: eRes.table,
    referenceTable: eRes.refTable,
    joinKey: eRes.detectedJoinKey,
    profiles: eRes.profiles,
    issues: eRes.issues.map((i, idx) => (idx === 0 ? { ...i, status: 'resolved' } : i)),
    scorecard: eRes.scorecard,
    investigations: {},
    corrections: eRes.corrections.map((c) => ({ ...c, reviewStatus: 'rejected', reviewerNote: 'Keep original' })),
  };
  const hydrated = hydrateWorkspaceScorecard(staleWs);
  assert.notEqual(hydrated.issues[0].status, 'resolved');
  assert.equal(hydrated.corrections[0].reviewStatus, 'rejected');
  assert.equal(hydrated.corrections[0].reviewerNote, 'Keep original');
  assert.equal(hydrated.scorecard.verifiedScore, eRes.scorecard.overallScore);
});

test('10. Remaining Unresolved Problems visibility: manual verification, rejection, resolution, dismissal, and missing/stale issueResolutions', () => {
  const primaryCsv = [
    'transaction_id,customer_id,email,order_date,amount',
    'TXN-1,C-101,,2026-01-05,100',
    'TXN-2,C-101,a@example.com,01/06/2026,120',
    'TXN-3,C-102,b@example.com,2026-01-07,-50',
    'TXN-4,C-999,c@example.com,2026-01-08,150',
    'TXN-5,C-103,d@example.com,2026-01-09,180',
    'TXN-6,C-101,a@example.com,2026-01-10,110',
  ].join('\n');
  const refCsv = [
    'customer_id,status',
    'C-101,Active',
    'C-102,Active',
    'C-103,Active',
  ].join('\n');

  const { table, refTable, profiles, issues, corrections, detectedJoinKey } = analyzeCsv(
    primaryCsv,
    refCsv,
    'customer_id'
  );

  // Confirm expected issue layout: ISS-001 (missing), ISS-002 (date format), ISS-003 (out_of_range), ISS-004 (orphan C-999)
  const iss1 = issues.find((i) => i.issueCode === 'ISS-001')!;
  const iss2 = issues.find((i) => i.issueCode === 'ISS-002')!;
  const iss3 = issues.find((i) => i.issueCode === 'ISS-003')!;
  const iss4 = issues.find((i) => i.issueCode === 'ISS-004')!;
  assert.ok(iss1 && iss2 && iss3 && iss4);
  assert.equal(iss4.category, 'suspicious_relationship');
  assert.equal(iss4.entityKeyValue, 'C-999');

  // Manually verify ISS-001 (replace email suggestion with manual verification) and ISS-004 (AI C-999 manual verification),
  // approve ISS-002 concrete ISO date patch (genuinely resolved), and reject ISS-003.
  const updatedCorrs: CorrectionRecommendation[] = [
    ...corrections
      .filter((c) => c.issueId !== iss1.id)
      .map((c) => {
        if (c.issueId === iss2.id) return { ...c, reviewStatus: 'approved' as const };
        if (c.issueId === iss3.id) return { ...c, reviewStatus: 'rejected' as const };
        return c;
      }),
    {
      id: 'cor_iss1_manual',
      issueId: iss1.id,
      issueCode: iss1.issueCode,
      rowIndex: 0,
      columnName: 'email',
      originalValue: '',
      proposedValue: '[VERIFY WITH OWNER]',
      reason: 'Verify missing email with record owner.',
      supportingEvidence: 'Row 1 email is blank.',
      confidence: 'manual_verification',
      reviewStatus: 'approved',
      reviewerNote: 'Verified manually',
      source: 'deterministic',
      updatedAt: new Date().toISOString(),
    },
    {
      id: 'ai_iss_004_r3_customer_id',
      issueId: iss4.id,
      issueCode: iss4.issueCode,
      rowIndex: 3,
      columnName: 'customer_id',
      originalValue: 'C-999',
      proposedValue: '[VERIFY WITH OWNER]',
      reason: 'Orphan customer_id C-999 absent from reference CSV.',
      supportingEvidence: 'Row 4 customer_id=C-999 has no match.',
      confidence: 'manual_verification',
      reviewStatus: 'approved',
      reviewerNote: 'Verified manually',
      source: 'ai_investigation',
      updatedAt: new Date().toISOString(),
    },
  ];

  const sc = recalculateQualityScore(table, issues, updatedCorrs, refTable, detectedJoinKey, profiles);
  assert.equal(sc.issueResolutions[iss1.id].resolutionState, 'manually_verified');
  assert.equal(sc.issueResolutions[iss2.id].resolutionState, 'resolved');
  assert.equal(sc.issueResolutions[iss3.id].resolutionState, 'rejected');
  assert.equal(sc.issueResolutions[iss4.id].resolutionState, 'manually_verified');

  // 1) Manually verified ISS-001 and ISS-004 both remain visible; 2) Rejected ISS-003 remains visible; 3) Resolved ISS-002 disappears
  const visibleCodes = issues
    .filter((iss) => isIssueUnresolved(iss, sc, updatedCorrs))
    .map((iss) => iss.issueCode);
  assert.deepEqual(visibleCodes, ['ISS-001', 'ISS-003', 'ISS-004']);

  // Reference context omission during revalidation must NOT falsely mark ISS-004 resolved
  const scWithoutRef = recalculateQualityScore(table, issues, updatedCorrs, undefined, undefined, profiles);
  assert.equal(scWithoutRef.issueResolutions[iss4.id].resolutionState, 'manually_verified');
  assert.equal(isIssueUnresolved(iss4, scWithoutRef, updatedCorrs), true);

  // 4) Dismissed finding follows existing dismissal policy and is excluded
  const issuesWithDismissed = issues.map((iss) =>
    iss.id === iss3.id ? { ...iss, status: 'dismissed' as const } : iss
  );
  const scDismissed = recalculateQualityScore(
    table,
    issuesWithDismissed,
    updatedCorrs,
    refTable,
    detectedJoinKey,
    profiles
  );
  assert.equal(scDismissed.issueResolutions[iss3.id].resolutionState, 'dismissed');
  assert.deepEqual(
    issuesWithDismissed.filter((iss) => isIssueUnresolved(iss, scDismissed, updatedCorrs)).map((i) => i.issueCode),
    ['ISS-001', 'ISS-004']
  );

  // 5) Missing or stale issueResolutions entries (including legacy status='resolved' on manually verified ISS-004) are handled safely
  const staleWorkspace: DatasetWorkspace = {
    id: 'ds_stale_unresolved',
    name: 'Stale',
    uploadedAt: '2026-01-01T00:00:00.000Z',
    storageMode: 'demo',
    primaryTable: table,
    referenceTable: refTable,
    joinKey: undefined, // verify hydration recovers joinKey from referenceTable
    profiles,
    issues: issues.map((iss) =>
      iss.id === iss4.id ? { ...iss, status: 'resolved' as const } : iss
    ),
    scorecard: { ...sc, issueResolutions: {} }, // missing issueResolutions entries
    investigations: {
      [iss4.id]: {
        issueId: iss4.id,
        whatHappened: 'Orphan key C-999.',
        whyFlagged: 'Missing in master.',
        involvedRecords: 'Row 4',
        supportingEvidence: ['C-999 absent'],
        possibleCauses: ['Unsynced customer'],
        downstreamConsequences: ['Join failure'],
        nextChecks: ['Check CRM'],
        factVsHypothesisNote: 'Fact vs hypothesis.',
        generatedAt: '2026-01-01T00:00:00.000Z',
      },
    },
    corrections: updatedCorrs,
  };

  // Even BEFORE hydration, isIssueUnresolved safely retains manually verified ISS-004 & rejected ISS-003 when issueResolutions is empty
  assert.equal(
    isIssueUnresolved(staleWorkspace.issues.find((i) => i.id === iss4.id)!, staleWorkspace.scorecard, updatedCorrs),
    true
  );
  assert.equal(
    isIssueUnresolved(staleWorkspace.issues.find((i) => i.id === iss3.id)!, staleWorkspace.scorecard, updatedCorrs),
    true
  );
  // Genuinely resolved ISS-002 (status='resolved' + concrete approved_fix) is excluded safely even with empty issueResolutions
  assert.equal(
    isIssueUnresolved({ ...iss2, status: 'resolved' }, staleWorkspace.scorecard, updatedCorrs),
    false
  );

  // After hydration: joinKey is recovered, ISS-004 status is restored to 'investigated', and ISS-001/ISS-003/ISS-004 remain unresolved
  const hydratedStale = hydrateWorkspaceScorecard(staleWorkspace);
  assert.equal(hydratedStale.joinKey, 'customer_id');
  const hydratedIss4 = hydratedStale.issues.find((i) => i.id === iss4.id)!;
  assert.equal(hydratedIss4.status, 'investigated');
  assert.equal(hydratedStale.scorecard.issueResolutions[iss4.id].resolutionState, 'manually_verified');
  assert.deepEqual(
    hydratedStale.issues
      .filter((i) => isIssueUnresolved(i, hydratedStale.scorecard, hydratedStale.corrections))
      .map((i) => i.issueCode),
    ['ISS-001', 'ISS-003', 'ISS-004']
  );
});
