import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  where,
  serverTimestamp,
  setDoc,
  updateDoc,
  writeBatch,
  db,
  handleFirestoreError,
  OperationType,
} from './firebase';
import { detectJoinKey, recalculateQualityScore } from '../engine/detector';
import { getCorrectionDisposition } from '../engine/transformer';
import type {
  AiInvestigationResult,
  ConfidenceLevel,
  CorrectionRecommendation,
  DatasetHistorySummary,
  DatasetWorkspace,
  QualityIssue,
} from '../types/datasentinel';

const LOCAL_STORAGE_KEY = 'datasentinel_demo_workspaces_v1';

export function saveWorkspaceLocal(workspace: DatasetWorkspace): boolean {
  try {
    const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
    const list: DatasetWorkspace[] = raw ? JSON.parse(raw) : [];
    const filtered = list.filter((w) => w.id !== workspace.id);
    const updated = [workspace, ...filtered].slice(0, 8);
    localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(updated));
    return true;
  } catch {
    return false;
  }
}

export function hydrateWorkspaceScorecard(workspace: DatasetWorkspace): DatasetWorkspace {
  const effectiveJoinKey =
    workspace.joinKey || detectJoinKey(workspace.primaryTable, workspace.referenceTable);
  const scorecard = recalculateQualityScore(
    workspace.primaryTable,
    workspace.issues,
    workspace.corrections,
    workspace.referenceTable,
    effectiveJoinKey,
    workspace.profiles
  );

  // Sanitize any stale/legacy issue statuses against recalculated deterministic resolutions
  const normalizedIssues = workspace.issues.map((iss) => {
    if (iss.status === 'dismissed') return iss;
    const res = scorecard.issueResolutions[iss.id];
    if (res) {
      if (res.resolutionState === 'resolved' && iss.status !== 'resolved') {
        return { ...iss, status: 'resolved' as const };
      }
      if (iss.status === 'resolved' && res.resolutionState !== 'resolved') {
        const fallbackStatus = workspace.investigations?.[iss.id] ? 'investigated' : 'open';
        return { ...iss, status: fallbackStatus as QualityIssue['status'] };
      }
    }
    return iss;
  });

  return {
    ...workspace,
    joinKey: effectiveJoinKey,
    issues: normalizedIssues,
    scorecard,
  };
}

export function loadLocalWorkspaces(): DatasetWorkspace[] {
  try {
    const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return (parsed as DatasetWorkspace[]).map((ws) => {
      try {
        return hydrateWorkspaceScorecard(ws);
      } catch {
        return ws;
      }
    });
  } catch {
    return [];
  }
}

export function toHistorySummary(
  workspace: DatasetWorkspace,
  source: 'cloud' | 'local'
): DatasetHistorySummary {
  return {
    id: workspace.id,
    name: workspace.name,
    referenceName: workspace.referenceTable?.fileName,
    joinKey: workspace.joinKey,
    rowCount: workspace.primaryTable.rows.length,
    columnCount: workspace.primaryTable.headers.length,
    overallScore: workspace.scorecard.overallScore,
    projectedScore: workspace.scorecard.projectedScore,
    verifiedScore: workspace.scorecard.verifiedScore,
    assessedWeightRatio: workspace.scorecard.assessedWeightRatio,
    completenessScore: workspace.scorecard.dimensions.completeness,
    validityScore: workspace.scorecard.dimensions.validity,
    uniquenessScore: workspace.scorecard.dimensions.uniqueness,
    consistencyScore: workspace.scorecard.dimensions.consistency,
    anomalyScore: workspace.scorecard.dimensions.anomalyStability,
    issueCount: workspace.issues.length,
    criticalCount: workspace.issues.filter((i) => i.severity === 'critical').length,
    anomalyCount: workspace.issues.filter((i) => i.nature === 'statistical_anomaly').length,
    resolvedCount: workspace.corrections.filter(
      (c) => getCorrectionDisposition(c) === 'approved_fix'
    ).length,
    createdAt: workspace.uploadedAt,
    source,
  };
}

export function sanitizeId(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120) || 'item_1';
}

export function buildAiCorrectionId(
  issueId: string,
  rowIndex: number,
  columnName: string
): string {
  const safeIssue = sanitizeId(issueId).slice(0, 48);
  const safeRow = Math.max(0, Math.floor(Number(rowIndex) || 0));
  const safeCol = sanitizeId(columnName).slice(0, 48);
  return `ai_${safeIssue}_r${safeRow}_${safeCol}`.slice(0, 120);
}

export function extractReadableFirestoreError(error: unknown): string {
  if (!(error instanceof Error)) {
    return 'Cloud Firestore persistence failed.';
  }
  try {
    const parsed = JSON.parse(error.message) as { error?: string; operationType?: string };
    if (parsed && typeof parsed.error === 'string') {
      const msg = parsed.error;
      if (msg.includes('PERMISSION_DENIED') || msg.includes('Missing or insufficient permissions')) {
        return 'Cloud Firestore rejected the write due to security rules or authentication state. Your changes remain saved locally.';
      }
      if (msg.includes('offline') || msg.includes('Failed to get document')) {
        return 'Cloud Firestore appears offline or unreachable. Your changes remain saved locally.';
      }
      return `${msg} (Your changes remain saved locally.)`;
    }
  } catch {
    // Message is not JSON from handleFirestoreError
  }
  return error.message || 'Cloud Firestore persistence failed.';
}

function nonEmpty(value: unknown, fallback: string, maxLen: number): string {
  const str = String(value ?? '').trim();
  if (!str) return fallback.slice(0, maxLen);
  return str.slice(0, maxLen);
}

function boundedStringList(arr: unknown, maxItems: number, maxItemLen: number): string[] {
  if (!Array.isArray(arr)) return [];
  return arr
    .map((item) => String(item ?? '').trim())
    .filter((item) => item.length > 0)
    .slice(0, maxItems)
    .map((item) => item.slice(0, maxItemLen));
}

function normalizeConfidence(value: unknown): ConfidenceLevel {
  if (value === 'high' || value === 'medium' || value === 'manual_verification') {
    return value;
  }
  return 'manual_verification';
}

function buildIssuePayload(userId: string, datasetId: string, issue: QualityIssue) {
  return {
    ownerId: userId,
    datasetId,
    issueCode: nonEmpty(issue.issueCode, 'ISS-000', 32),
    category: issue.category,
    nature: issue.nature,
    severity: issue.severity,
    affectedColumn: nonEmpty(issue.affectedColumn, 'dataset', 120),
    affectedRowCount: Math.max(0, Math.floor(Number(issue.affectedRowCount) || 0)),
    observedValue: String(issue.observedValue ?? '').slice(0, 400),
    expectedCondition: String(issue.expectedCondition ?? '').slice(0, 400),
    evidenceSummary: String(issue.evidenceSummary ?? '').slice(0, 1000),
    explanation: String(issue.explanation ?? '').slice(0, 1000),
    status: issue.status,
  };
}

function buildCorrectionPayload(
  userId: string,
  datasetId: string,
  corr: CorrectionRecommendation
) {
  return {
    ownerId: userId,
    datasetId,
    issueId: sanitizeId(corr.issueId),
    rowIndex: Math.max(0, Math.floor(Number(corr.rowIndex) || 0)),
    columnName: nonEmpty(corr.columnName, 'unknown_column', 120),
    originalValue: String(corr.originalValue ?? '').slice(0, 500),
    proposedValue: String(corr.proposedValue ?? '[VERIFY WITH OWNER]').slice(0, 500),
    reason: nonEmpty(corr.reason, 'Proposed for analyst review.', 1000),
    supportingEvidence: nonEmpty(
      corr.supportingEvidence,
      'See supporting records in issue investigation.',
      1000
    ),
    confidence: normalizeConfidence(corr.confidence),
    reviewStatus:
      corr.reviewStatus === 'approved' || corr.reviewStatus === 'rejected'
        ? corr.reviewStatus
        : 'pending',
    reviewerNote: String(corr.reviewerNote ?? '').slice(0, 500),
  };
}

export async function saveWorkspaceToFirestore(
  userId: string,
  workspace: DatasetWorkspace
): Promise<void> {
  const datasetId = sanitizeId(workspace.id);
  const datasetPath = `users/${userId}/datasets/${datasetId}`;

  try {
    const datasetDocRef = doc(db, 'users', userId, 'datasets', datasetId);
    const existingDatasetSnap = await getDoc(datasetDocRef);

    const resolvedCount = workspace.corrections.filter(
      (c) => getCorrectionDisposition(c) === 'approved_fix'
    ).length;

    if (existingDatasetSnap.exists()) {
      await updateDoc(datasetDocRef, {
        resolvedCount,
        updatedAt: serverTimestamp(),
      });
      return;
    }

    const headers =
      workspace.primaryTable.headers.length > 0
        ? workspace.primaryTable.headers
        : ['column_1'];

    // Firestore security rules require numeric 0..100 values for DatasetRecord dimension summary fields
    const toCloudDimNumber = (val: number | null | undefined): number =>
      val === null || val === undefined ? 0 : Math.max(0, Math.min(100, val));

    const payload: Record<string, unknown> = {
      ownerId: userId,
      name: nonEmpty(workspace.name, 'Untitled Dataset', 160),
      rowCount: Math.max(0, workspace.primaryTable.rows.length),
      columnCount: Math.max(1, Math.min(80, headers.length)),
      overallScore: workspace.scorecard.overallScore,
      completenessScore: toCloudDimNumber(workspace.scorecard.dimensions.completeness),
      validityScore: toCloudDimNumber(workspace.scorecard.dimensions.validity),
      uniquenessScore: toCloudDimNumber(workspace.scorecard.dimensions.uniqueness),
      consistencyScore: toCloudDimNumber(workspace.scorecard.dimensions.consistency),
      anomalyScore: toCloudDimNumber(workspace.scorecard.dimensions.anomalyStability),
      issueCount: Math.max(0, workspace.issues.length),
      criticalCount: workspace.issues.filter((i) => i.severity === 'critical').length,
      anomalyCount: workspace.issues.filter((i) => i.nature === 'statistical_anomaly').length,
      resolvedCount,
      columnNames: headers.slice(0, 80).map((h) => nonEmpty(h, 'column', 80)),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (workspace.referenceTable?.fileName) {
      payload.referenceName = workspace.referenceTable.fileName.slice(0, 160);
    }
    if (workspace.joinKey) {
      payload.joinKey = workspace.joinKey.slice(0, 80);
    }

    await setDoc(datasetDocRef, payload);

    // Commit all issues and corrections in chunked batches (Firestore limit is 500 ops/batch)
    const operations: Array<{
      ref: ReturnType<typeof doc>;
      data: Record<string, unknown>;
    }> = [];

    for (const issue of workspace.issues) {
      const issueId = sanitizeId(issue.id);
      const issueRef = doc(db, 'users', userId, 'datasets', datasetId, 'issues', issueId);
      operations.push({
        ref: issueRef,
        data: {
          ...buildIssuePayload(userId, datasetId, issue),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        },
      });
    }

    for (const corr of workspace.corrections) {
      const corrId = sanitizeId(corr.id);
      const corrRef = doc(db, 'users', userId, 'datasets', datasetId, 'corrections', corrId);
      operations.push({
        ref: corrRef,
        data: {
          ...buildCorrectionPayload(userId, datasetId, corr),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        },
      });
    }

    const CHUNK_SIZE = 400;
    for (let i = 0; i < operations.length; i += CHUNK_SIZE) {
      const batch = writeBatch(db);
      for (const op of operations.slice(i, i + CHUNK_SIZE)) {
        batch.set(op.ref, op.data);
      }
      await batch.commit();
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, datasetPath);
  }
}

async function ensureDatasetExistsInFirestore(
  userId: string,
  datasetId: string,
  workspaceFallback?: DatasetWorkspace
): Promise<void> {
  if (!workspaceFallback) return;
  const safeDatasetId = sanitizeId(datasetId);
  const datasetDocRef = doc(db, 'users', userId, 'datasets', safeDatasetId);
  const snap = await getDoc(datasetDocRef);
  if (!snap.exists()) {
    await saveWorkspaceToFirestore(userId, workspaceFallback);
  }
}

export async function saveInvestigationToFirestore(
  userId: string,
  datasetId: string,
  inv: AiInvestigationResult,
  workspaceFallback?: DatasetWorkspace
): Promise<'created' | 'updated'> {
  const safeDatasetId = sanitizeId(datasetId);
  const safeIssueId = sanitizeId(inv.issueId);
  const invPath = `users/${userId}/datasets/${safeDatasetId}/investigations/${safeIssueId}`;
  let opType: OperationType = OperationType.WRITE;

  try {
    await ensureDatasetExistsInFirestore(userId, safeDatasetId, workspaceFallback);

    const invRef = doc(
      db,
      'users',
      userId,
      'datasets',
      safeDatasetId,
      'investigations',
      safeIssueId
    );
    const existingSnap = await getDoc(invRef);

    const fields = {
      whatHappened: nonEmpty(
        inv.whatHappened,
        'AI investigation completed for this finding.',
        1500
      ),
      whyFlagged: nonEmpty(
        inv.whyFlagged,
        'Flagged by deterministic data quality rule.',
        1500
      ),
      involvedRecords: nonEmpty(
        inv.involvedRecords,
        'See flagged records in the supporting context table.',
        1500
      ),
      supportingEvidence: boundedStringList(inv.supportingEvidence, 10, 400),
      possibleCauses: boundedStringList(inv.possibleCauses, 8, 400),
      downstreamConsequences: boundedStringList(inv.downstreamConsequences, 8, 400),
      nextChecks: boundedStringList(inv.nextChecks, 8, 400),
      factVsHypothesisNote: nonEmpty(
        inv.factVsHypothesisNote,
        'Verified facts are grounded in supplied records; possible causes are hypotheses.',
        1000
      ),
    };

    if (!existingSnap.exists()) {
      opType = OperationType.CREATE;
      await setDoc(invRef, {
        ownerId: userId,
        datasetId: safeDatasetId,
        issueId: safeIssueId,
        ...fields,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      return 'created';
    }

    opType = OperationType.UPDATE;
    await updateDoc(invRef, {
      ...fields,
      updatedAt: serverTimestamp(),
    });
    return 'updated';
  } catch (error) {
    handleFirestoreError(error, opType, invPath);
  }
}

export async function saveAiCorrectionsToFirestore(
  userId: string,
  datasetId: string,
  corrections: CorrectionRecommendation[],
  workspaceFallback?: DatasetWorkspace
): Promise<{ createdCount: number; preservedCount: number }> {
  const safeDatasetId = sanitizeId(datasetId);
  const colPath = `users/${userId}/datasets/${safeDatasetId}/corrections`;
  const aiCorrections = corrections.filter((c) => c.source === 'ai_investigation');
  if (aiCorrections.length === 0) {
    return { createdCount: 0, preservedCount: 0 };
  }

  try {
    await ensureDatasetExistsInFirestore(userId, safeDatasetId, workspaceFallback);

    let createdCount = 0;
    let preservedCount = 0;

    for (const corr of aiCorrections) {
      const safeCorrId = sanitizeId(corr.id);
      const corrRef = doc(
        db,
        'users',
        userId,
        'datasets',
        safeDatasetId,
        'corrections',
        safeCorrId
      );
      const existingSnap = await getDoc(corrRef);

      if (!existingSnap.exists()) {
        await setDoc(corrRef, {
          ...buildCorrectionPayload(userId, safeDatasetId, corr),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        createdCount += 1;
      } else {
        // Stable ID already exists in Firestore: preserve it without duplicating or overwriting human review
        preservedCount += 1;
      }
    }

    return { createdCount, preservedCount };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, colPath);
  }
}

export async function updateCorrectionInFirestore(
  userId: string,
  datasetId: string,
  correction: CorrectionRecommendation,
  newResolvedCount: number,
  workspaceFallback?: DatasetWorkspace
): Promise<void> {
  const safeDatasetId = sanitizeId(datasetId);
  const safeCorrId = sanitizeId(correction.id);
  const corrPath = `users/${userId}/datasets/${safeDatasetId}/corrections/${safeCorrId}`;

  try {
    await ensureDatasetExistsInFirestore(userId, safeDatasetId, workspaceFallback);

    const corrRef = doc(db, 'users', userId, 'datasets', safeDatasetId, 'corrections', safeCorrId);
    const existingSnap = await getDoc(corrRef);

    if (!existingSnap.exists()) {
      await setDoc(corrRef, {
        ...buildCorrectionPayload(userId, safeDatasetId, correction),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      const existingStatus = existingSnap.data().reviewStatus;
      if (existingStatus === 'pending' && correction.reviewStatus !== 'pending') {
        await updateDoc(corrRef, {
          reviewStatus: correction.reviewStatus,
          reviewerNote: String(correction.reviewerNote ?? '').slice(0, 500),
          updatedAt: serverTimestamp(),
        });
      }
    }

    const datasetRef = doc(db, 'users', userId, 'datasets', safeDatasetId);
    await updateDoc(datasetRef, {
      resolvedCount: Math.max(0, Math.floor(newResolvedCount)),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, corrPath);
  }
}

export async function listCloudDatasetHistory(userId: string): Promise<DatasetHistorySummary[]> {
  const colPath = `users/${userId}/datasets`;
  try {
    const q = query(
      collection(db, 'users', userId, 'datasets'),
      where('ownerId', '==', userId),
      orderBy('createdAt', 'desc'),
      limit(25)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        name: String(data.name || 'Untitled Dataset'),
        referenceName: data.referenceName ? String(data.referenceName) : undefined,
        joinKey: data.joinKey ? String(data.joinKey) : undefined,
        rowCount: Number(data.rowCount || 0),
        columnCount: Number(data.columnCount || 0),
        overallScore: Number(data.overallScore || 0),
        completenessScore: Number(data.completenessScore || 0),
        validityScore: Number(data.validityScore || 0),
        uniquenessScore: Number(data.uniquenessScore || 0),
        consistencyScore: Number(data.consistencyScore || 0),
        anomalyScore: Number(data.anomalyScore || 0),
        issueCount: Number(data.issueCount || 0),
        criticalCount: Number(data.criticalCount || 0),
        anomalyCount: Number(data.anomalyCount || 0),
        resolvedCount: Number(data.resolvedCount || 0),
        createdAt: data.createdAt?.toDate ? data.createdAt.toDate().toISOString() : new Date().toISOString(),
        source: 'cloud',
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, colPath);
  }
}

export async function deleteCloudDataset(userId: string, datasetId: string): Promise<void> {
  const safeId = sanitizeId(datasetId);
  const path = `users/${userId}/datasets/${safeId}`;
  try {
    await deleteDoc(doc(db, 'users', userId, 'datasets', safeId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function addIssueStatusUpdate(
  userId: string,
  datasetId: string,
  issue: QualityIssue,
  workspaceFallback?: DatasetWorkspace
): Promise<void> {
  const safeDatasetId = sanitizeId(datasetId);
  const safeIssueId = sanitizeId(issue.id);
  const path = `users/${userId}/datasets/${safeDatasetId}/issues/${safeIssueId}`;
  try {
    await ensureDatasetExistsInFirestore(userId, safeDatasetId, workspaceFallback);

    const issueRef = doc(db, 'users', userId, 'datasets', safeDatasetId, 'issues', safeIssueId);
    const existingSnap = await getDoc(issueRef);

    if (!existingSnap.exists()) {
      await setDoc(issueRef, {
        ...buildIssuePayload(userId, safeDatasetId, issue),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      return;
    }

    const existingStatus = existingSnap.data().status;
    if (existingStatus === issue.status) return;
    // Security rules only permit status transitions from 'open' or 'investigated'
    if (existingStatus !== 'open' && existingStatus !== 'investigated') return;

    await updateDoc(issueRef, {
      status: issue.status,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

