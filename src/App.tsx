import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  CheckSquare,
  FileCheck2,
  LayoutDashboard,
  LogIn,
  LogOut,
  Menu,
  Microscope,
  TableProperties,
  Upload,
  X,
} from 'lucide-react';
import { ErrorBoundary } from './components/ErrorBoundary';
import { UploadModal } from './components/UploadModal';
import { AnalysisView } from './components/views/AnalysisView';
import { ExplorerView } from './components/views/ExplorerView';
import { InvestigationView } from './components/views/InvestigationView';
import { OverviewView } from './components/views/OverviewView';
import { ReportsView } from './components/views/ReportsView';
import { ReviewView } from './components/views/ReviewView';
import { BUNDLED_DATASETS, type BundledDatasetSpec } from './data/sampleDatasets';
import { parseCsvContent } from './engine/csvParser';
import { detectJoinKey, recalculateQualityScore, runDetectionEngine } from './engine/detector';
import { profileTable } from './engine/profiler';
import { getCorrectionDisposition, isManualVerificationValue } from './engine/transformer';
import {
  auth,
  onAuthStateChanged,
  signInWithGoogle,
  signOutUser,
  testFirestoreConnection,
  type User,
} from './lib/firebase';
import {
  addIssueStatusUpdate,
  buildAiCorrectionId,
  deleteCloudDataset,
  extractReadableFirestoreError,
  hydrateWorkspaceScorecard,
  listCloudDatasetHistory,
  loadLocalWorkspaces,
  saveAiCorrectionsToFirestore,
  saveInvestigationToFirestore,
  saveWorkspaceLocal,
  saveWorkspaceToFirestore,
  toHistorySummary,
  updateCorrectionInFirestore,
} from './lib/workspaceStorage';
import type {
  ActionOutcome,
  AiInvestigationResult,
  CorrectionRecommendation,
  DatasetHistorySummary,
  DatasetWorkspace,
  ParsedTable,
  QualityIssue,
  QualityScoreBreakdown,
  ReviewStatus,
  WorkspacePage,
} from './types/datasentinel';

function syncIssuesWithScorecard(
  issues: QualityIssue[],
  scorecard: QualityScoreBreakdown,
  investigations: Record<string, AiInvestigationResult>
): QualityIssue[] {
  return issues.map((iss) => {
    if (iss.status === 'dismissed') return iss;
    const res = scorecard.issueResolutions[iss.id];
    if (!res) return iss;
    if (res.resolutionState === 'resolved') {
      return iss.status === 'resolved' ? iss : { ...iss, status: 'resolved' as const };
    }
    if (iss.status === 'resolved') {
      const fallbackStatus = investigations[iss.id] ? 'investigated' : 'open';
      return { ...iss, status: fallbackStatus as QualityIssue['status'] };
    }
    return iss;
  });
}

function buildWorkspaceFromTables(params: {
  id: string;
  name: string;
  primaryTable: ParsedTable;
  referenceTable?: ParsedTable;
  joinKey?: string;
  storageMode: 'demo' | 'cloud';
}): DatasetWorkspace {
  const profiles = profileTable(params.primaryTable);
  const detection = runDetectionEngine(
    params.primaryTable,
    profiles,
    params.referenceTable,
    params.joinKey
  );

  return {
    id: params.id,
    name: params.name,
    uploadedAt: new Date().toISOString(),
    storageMode: params.storageMode,
    primaryTable: params.primaryTable,
    referenceTable: params.referenceTable,
    joinKey: detection.detectedJoinKey,
    profiles,
    issues: detection.issues,
    scorecard: detection.scorecard,
    investigations: {},
    corrections: detection.corrections,
  };
}

function createInitialBundledWorkspace(spec: BundledDatasetSpec): DatasetWorkspace | null {
  const pRes = parseCsvContent(spec.primaryCsv, spec.primaryFileName);
  const rRes = parseCsvContent(spec.referenceCsv, spec.referenceFileName);
  if (!pRes.table) return null;
  return buildWorkspaceFromTables({
    id: `ds_${spec.id}`,
    name: spec.name,
    primaryTable: pRes.table,
    referenceTable: rRes.table,
    joinKey: spec.joinKey,
    storageMode: 'demo',
  });
}

function mergeAiCorrections(
  existingCorrections: CorrectionRecommendation[],
  incomingSuggestions: CorrectionRecommendation[]
): CorrectionRecommendation[] {
  const merged = [...existingCorrections];
  const indexByCellKey = new Map<string, number>();
  merged.forEach((c, idx) => {
    indexByCellKey.set(`${c.issueId}::${c.rowIndex}::${c.columnName.toLowerCase()}`, idx);
  });

  for (const incoming of incomingSuggestions) {
    const cellKey = `${incoming.issueId}::${incoming.rowIndex}::${incoming.columnName.toLowerCase()}`;
    const existingIdx = indexByCellKey.get(cellKey);
    if (existingIdx === undefined) {
      const stableId = buildAiCorrectionId(
        incoming.issueId,
        incoming.rowIndex,
        incoming.columnName
      );
      indexByCellKey.set(cellKey, merged.length);
      merged.push({ ...incoming, id: stableId });
    } else {
      const existing = merged[existingIdx];
      // Preserve human review decisions and deterministic corrections; only refresh pending AI suggestion wording
      if (existing.reviewStatus === 'pending' && existing.source === 'ai_investigation') {
        merged[existingIdx] = {
          ...existing,
          proposedValue: incoming.proposedValue,
          reason: incoming.reason,
          supportingEvidence: incoming.supportingEvidence,
          confidence: incoming.confidence,
          updatedAt: incoming.updatedAt,
        };
      }
    }
  }
  return merged;
}

const NAV_ITEMS: Array<{
  id: WorkspacePage;
  label: string;
  icon: typeof LayoutDashboard;
}> = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'explorer', label: 'Dataset Explorer', icon: TableProperties },
  { id: 'analysis', label: 'Dataset Analysis', icon: BarChart3 },
  { id: 'investigation', label: 'Issue Investigation', icon: Microscope },
  { id: 'review', label: 'Correction Review', icon: CheckSquare },
  { id: 'reports', label: 'Reports', icon: FileCheck2 },
];

function AppShell() {
  const [activePage, setActivePage] = useState<WorkspacePage>('overview');
  const [workspace, setWorkspace] = useState<DatasetWorkspace | null>(() =>
    createInitialBundledWorkspace(BUNDLED_DATASETS[0])
  );
  const [localWorkspaces, setLocalWorkspaces] = useState<DatasetWorkspace[]>(() =>
    loadLocalWorkspaces()
  );
  const [cloudHistory, setCloudHistory] = useState<DatasetHistorySummary[]>([]);
  const [selectedIssueId, setSelectedIssueId] = useState<string | null>(null);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authNotice, setAuthNotice] = useState('');
  const [workspaceNotice, setWorkspaceNotice] = useState<{
    kind: 'warning' | 'error';
    message: string;
  } | null>(null);

  useEffect(() => {
    void testFirestoreConnection();
    const unsub = onAuthStateChanged(auth, (currentUser) => {
      setUser(currentUser);
      setAuthReady(true);
    });
    return unsub;
  }, []);

  const refreshCloudHistory = useCallback(async (uid: string) => {
    try {
      const items = await listCloudDatasetHistory(uid);
      setCloudHistory(items);
    } catch (err) {
      setAuthNotice(extractReadableFirestoreError(err));
    }
  }, []);

  useEffect(() => {
    if (authReady && user && user.emailVerified) {
      void refreshCloudHistory(user.uid);
    } else {
      setCloudHistory([]);
    }
  }, [authReady, user, refreshCloudHistory]);

  const combinedHistory = useMemo<DatasetHistorySummary[]>(() => {
    const localSummaries = localWorkspaces.map((w) => toHistorySummary(w, 'local'));
    const cloudIds = new Set(cloudHistory.map((c) => c.id));
    return [...cloudHistory, ...localSummaries.filter((l) => !cloudIds.has(l.id))];
  }, [cloudHistory, localWorkspaces]);

  const persistLocal = (updated: DatasetWorkspace): boolean => {
    const ok = saveWorkspaceLocal(updated);
    setLocalWorkspaces(loadLocalWorkspaces());
    return ok;
  };

  const handleLoadBundled = async (spec: BundledDatasetSpec) => {
    setAuthNotice('');
    setWorkspaceNotice(null);
    const pRes = parseCsvContent(spec.primaryCsv, spec.primaryFileName);
    const rRes = parseCsvContent(spec.referenceCsv, spec.referenceFileName);
    if (!pRes.table) return;

    const newWs = buildWorkspaceFromTables({
      id: `ds_${spec.id}_${Date.now().toString(36)}`,
      name: spec.name,
      primaryTable: pRes.table,
      referenceTable: rRes.table,
      joinKey: spec.joinKey,
      storageMode: user?.emailVerified ? 'cloud' : 'demo',
    });

    setWorkspace(newWs);
    setSelectedIssueId(newWs.issues[0]?.id || null);
    persistLocal(newWs);

    if (user?.emailVerified) {
      try {
        await saveWorkspaceToFirestore(user.uid, newWs);
        await refreshCloudHistory(user.uid);
      } catch (err) {
        const msg = extractReadableFirestoreError(err);
        setAuthNotice(msg);
        setWorkspaceNotice({ kind: 'warning', message: msg });
      }
    }
  };

  const handleUploadAnalyze = async (params: {
    name: string;
    primaryTable: ParsedTable;
    referenceTable?: ParsedTable;
    joinKey?: string;
  }) => {
    setAuthNotice('');
    setWorkspaceNotice(null);
    const newWs = buildWorkspaceFromTables({
      id: `ds_upload_${Date.now().toString(36)}`,
      name: params.name,
      primaryTable: params.primaryTable,
      referenceTable: params.referenceTable,
      joinKey: params.joinKey,
      storageMode: user?.emailVerified ? 'cloud' : 'demo',
    });

    setWorkspace(newWs);
    setSelectedIssueId(newWs.issues[0]?.id || null);
    setActivePage('analysis');
    persistLocal(newWs);

    if (user?.emailVerified) {
      try {
        await saveWorkspaceToFirestore(user.uid, newWs);
        await refreshCloudHistory(user.uid);
      } catch (err) {
        const msg = extractReadableFirestoreError(err);
        setAuthNotice(msg);
        setWorkspaceNotice({ kind: 'warning', message: msg });
      }
    }
  };

  const syncInvestigationToCloud = async (
    uid: string,
    ws: DatasetWorkspace,
    issueId: string,
    result: AiInvestigationResult
  ): Promise<ActionOutcome> => {
    try {
      const invMode = await saveInvestigationToFirestore(uid, ws.id, result, ws);
      const aiCorrs = ws.corrections.filter(
        (c) => c.issueId === issueId && c.source === 'ai_investigation'
      );
      const corrSync = await saveAiCorrectionsToFirestore(uid, ws.id, aiCorrs, ws);
      const invIssue = ws.issues.find((i) => i.id === issueId);
      if (invIssue) {
        await addIssueStatusUpdate(uid, ws.id, invIssue, ws);
      }
      const verb = invMode === 'updated' ? 'updated' : 'saved';
      const corrNote =
        corrSync.createdCount > 0
          ? ` and persisted ${corrSync.createdCount} new suggested correction(s)`
          : corrSync.preservedCount > 0
            ? ' (existing suggested corrections preserved without duplicates)'
            : '';
      return {
        ok: true,
        storageTarget: 'cloud',
        cloudSynced: true,
        message: `AI investigation ${verb} in Cloud Firestore${corrNote}.`,
      };
    } catch (err) {
      return {
        ok: true,
        storageTarget: 'cloud',
        cloudSynced: false,
        cloudError: extractReadableFirestoreError(err),
        message: 'AI investigation completed and saved locally, but Cloud Firestore persistence failed.',
      };
    }
  };

  const handleSaveInvestigation = async (
    issueId: string,
    result: AiInvestigationResult,
    suggestedCorrections: CorrectionRecommendation[]
  ): Promise<ActionOutcome> => {
    if (!workspace) {
      return {
        ok: false,
        storageTarget: 'local',
        cloudSynced: false,
        message: 'No active workspace to save investigation.',
      };
    }

    const effectiveJoinKey =
      workspace.joinKey || detectJoinKey(workspace.primaryTable, workspace.referenceTable);
    const updatedInvestigations = {
      ...workspace.investigations,
      [issueId]: result,
    };
    const nextIssues = workspace.issues.map((i) =>
      i.id === issueId && i.status === 'open' ? { ...i, status: 'investigated' as const } : i
    );
    const updatedCorrections = mergeAiCorrections(workspace.corrections, suggestedCorrections);
    const nextScorecard = recalculateQualityScore(
      workspace.primaryTable,
      nextIssues,
      updatedCorrections,
      workspace.referenceTable,
      effectiveJoinKey,
      workspace.profiles
    );
    const updatedIssues = syncIssuesWithScorecard(nextIssues, nextScorecard, updatedInvestigations);
    const updatedWs: DatasetWorkspace = {
      ...workspace,
      joinKey: effectiveJoinKey,
      issues: updatedIssues,
      corrections: updatedCorrections,
      investigations: updatedInvestigations,
      scorecard: nextScorecard,
    };

    setWorkspace(updatedWs);
    const localSaved = persistLocal(updatedWs);

    if (user?.emailVerified && workspace.storageMode === 'cloud') {
      return syncInvestigationToCloud(user.uid, updatedWs, issueId, result);
    }

    return {
      ok: true,
      storageTarget: 'local',
      cloudSynced: false,
      message: localSaved
        ? 'AI investigation and suggested corrections saved locally (Demo Mode).'
        : 'AI investigation saved in active session (browser localStorage quota reached).',
    };
  };

  const handleRetryInvestigationSync = async (issueId: string): Promise<ActionOutcome> => {
    if (!workspace) {
      return {
        ok: false,
        storageTarget: 'local',
        cloudSynced: false,
        message: 'No active workspace.',
      };
    }
    const existingInv = workspace.investigations[issueId];
    if (!existingInv) {
      return {
        ok: false,
        storageTarget: 'local',
        cloudSynced: false,
        message: 'No investigation found for this finding.',
      };
    }
    if (!user?.emailVerified || workspace.storageMode !== 'cloud') {
      return {
        ok: true,
        storageTarget: 'local',
        cloudSynced: false,
        message: 'Workspace is in local Demo Mode; sign in with Google on a cloud dataset to sync.',
      };
    }
    return syncInvestigationToCloud(user.uid, workspace, issueId, existingInv);
  };

  const handleReviewCorrection = async (
    correctionId: string,
    status: ReviewStatus,
    note = ''
  ): Promise<ActionOutcome> => {
    if (!workspace) {
      return {
        ok: false,
        storageTarget: 'local',
        cloudSynced: false,
        message: 'No active workspace.',
      };
    }

    const updatedCorrections = workspace.corrections.map((c) =>
      c.id === correctionId
        ? { ...c, reviewStatus: status, reviewerNote: note, updatedAt: new Date().toISOString() }
        : c
    );

    const targetCorr = updatedCorrections.find((c) => c.id === correctionId);
    if (!targetCorr) {
      return {
        ok: false,
        storageTarget: 'local',
        cloudSynced: false,
        message: 'Correction record could not be found.',
      };
    }

    const effectiveJoinKey =
      workspace.joinKey || detectJoinKey(workspace.primaryTable, workspace.referenceTable);
    const nextScorecard = recalculateQualityScore(
      workspace.primaryTable,
      workspace.issues,
      updatedCorrections,
      workspace.referenceTable,
      effectiveJoinKey,
      workspace.profiles
    );

    const updatedIssues = syncIssuesWithScorecard(
      workspace.issues,
      nextScorecard,
      workspace.investigations
    );
    const prevTarget = workspace.issues.find((i) => i.id === targetCorr.issueId);
    const nextTarget = updatedIssues.find((i) => i.id === targetCorr.issueId);
    const newlyResolvedIssueId =
      nextTarget && nextTarget.status === 'resolved' && prevTarget?.status !== 'resolved'
        ? nextTarget.id
        : null;

    const updatedWs: DatasetWorkspace = {
      ...workspace,
      joinKey: effectiveJoinKey,
      issues: updatedIssues,
      corrections: updatedCorrections,
      scorecard: nextScorecard,
    };

    setWorkspace(updatedWs);
    persistLocal(updatedWs);

    if (user?.emailVerified && workspace.storageMode === 'cloud') {
      try {
        const resolvedCount = updatedCorrections.filter(
          (c) => getCorrectionDisposition(c) === 'approved_fix'
        ).length;
        await updateCorrectionInFirestore(user.uid, workspace.id, targetCorr, resolvedCount, updatedWs);
        if (newlyResolvedIssueId) {
          const resolvedIss = updatedIssues.find((i) => i.id === newlyResolvedIssueId);
          if (resolvedIss) {
            await addIssueStatusUpdate(user.uid, workspace.id, resolvedIss, updatedWs);
          }
        }
        await refreshCloudHistory(user.uid);
        return {
          ok: true,
          storageTarget: 'cloud',
          cloudSynced: true,
          message: `Correction ${status} locally and synced to Cloud Firestore.`,
        };
      } catch (err) {
        return {
          ok: true,
          storageTarget: 'cloud',
          cloudSynced: false,
          cloudError: extractReadableFirestoreError(err),
          message: `Correction ${status} locally, but Cloud Firestore sync failed.`,
        };
      }
    }

    return {
      ok: true,
      storageTarget: 'local',
      cloudSynced: false,
      message: `Correction ${status} locally (Demo Mode).`,
    };
  };

  const handleApproveHighConfidence = async (): Promise<ActionOutcome> => {
    if (!workspace) {
      return {
        ok: false,
        storageTarget: 'local',
        cloudSynced: false,
        message: 'No active workspace.',
      };
    }
    const targets = workspace.corrections.filter(
      (c) =>
        c.reviewStatus === 'pending' &&
        c.confidence === 'high' &&
        !isManualVerificationValue(c.proposedValue)
    );
    if (targets.length === 0) {
      return {
        ok: true,
        storageTarget: 'local',
        cloudSynced: false,
        message: 'No pending high-confidence corrections to approve.',
      };
    }

    const targetIds = new Set(targets.map((t) => t.id));
    const updatedCorrections = workspace.corrections.map((c) =>
      targetIds.has(c.id)
        ? {
            ...c,
            reviewStatus: 'approved' as const,
            reviewerNote: 'Batch approved (high-confidence deterministic standardization)',
            updatedAt: new Date().toISOString(),
          }
        : c
    );

    const effectiveJoinKey =
      workspace.joinKey || detectJoinKey(workspace.primaryTable, workspace.referenceTable);
    const nextScorecard = recalculateQualityScore(
      workspace.primaryTable,
      workspace.issues,
      updatedCorrections,
      workspace.referenceTable,
      effectiveJoinKey,
      workspace.profiles
    );

    const updatedIssues = syncIssuesWithScorecard(
      workspace.issues,
      nextScorecard,
      workspace.investigations
    );
    const newlyResolvedIds = updatedIssues
      .filter((iss, idx) => iss.status === 'resolved' && workspace.issues[idx]?.status !== 'resolved')
      .map((iss) => iss.id);

    const updatedWs: DatasetWorkspace = {
      ...workspace,
      joinKey: effectiveJoinKey,
      issues: updatedIssues,
      corrections: updatedCorrections,
      scorecard: nextScorecard,
    };
    setWorkspace(updatedWs);
    persistLocal(updatedWs);

    if (user?.emailVerified && workspace.storageMode === 'cloud') {
      try {
        const resolvedCount = updatedCorrections.filter(
          (c) => getCorrectionDisposition(c) === 'approved_fix'
        ).length;
        for (const corr of updatedCorrections.filter((c) => targetIds.has(c.id))) {
          await updateCorrectionInFirestore(user.uid, workspace.id, corr, resolvedCount, updatedWs);
        }
        for (const issId of newlyResolvedIds) {
          const resolvedIss = updatedIssues.find((i) => i.id === issId);
          if (resolvedIss) {
            await addIssueStatusUpdate(user.uid, workspace.id, resolvedIss, updatedWs);
          }
        }
        await refreshCloudHistory(user.uid);
        return {
          ok: true,
          storageTarget: 'cloud',
          cloudSynced: true,
          message: `Approved ${targets.length} high-confidence correction(s) and synced to Cloud Firestore.`,
        };
      } catch (err) {
        return {
          ok: true,
          storageTarget: 'cloud',
          cloudSynced: false,
          cloudError: extractReadableFirestoreError(err),
          message: `Approved ${targets.length} correction(s) locally, but Cloud Firestore sync failed.`,
        };
      }
    }

    return {
      ok: true,
      storageTarget: 'local',
      cloudSynced: false,
      message: `Approved ${targets.length} high-confidence correction(s) locally (Demo Mode).`,
    };
  };

  const handleRetryCorrectionSync = async (correctionIds: string[]): Promise<ActionOutcome> => {
    if (!workspace || !user?.emailVerified || workspace.storageMode !== 'cloud') {
      return {
        ok: true,
        storageTarget: 'local',
        cloudSynced: false,
        message: 'Workspace is currently in local Demo Mode.',
      };
    }

    try {
      const idSet = new Set(correctionIds);
      const targets = workspace.corrections.filter((c) => idSet.has(c.id));
      const resolvedCount = workspace.corrections.filter(
        (c) => getCorrectionDisposition(c) === 'approved_fix'
      ).length;
      const issueIds = new Set<string>();

      for (const corr of targets) {
        await updateCorrectionInFirestore(user.uid, workspace.id, corr, resolvedCount, workspace);
        issueIds.add(corr.issueId);
      }

      for (const issId of issueIds) {
        const iss = workspace.issues.find((i) => i.id === issId);
        if (iss && iss.status === 'resolved') {
          await addIssueStatusUpdate(user.uid, workspace.id, iss, workspace);
        }
      }

      await refreshCloudHistory(user.uid);
      return {
        ok: true,
        storageTarget: 'cloud',
        cloudSynced: true,
        message: `Synced ${targets.length} correction decision(s) to Cloud Firestore.`,
      };
    } catch (err) {
      return {
        ok: true,
        storageTarget: 'cloud',
        cloudSynced: false,
        cloudError: extractReadableFirestoreError(err),
        message: 'Cloud Firestore sync retry failed; decisions remain saved locally.',
      };
    }
  };

  const handleDismissIssue = async (issueId: string) => {
    if (!workspace) return;
    const effectiveJoinKey =
      workspace.joinKey || detectJoinKey(workspace.primaryTable, workspace.referenceTable);
    const nextIssues = workspace.issues.map((i) =>
      i.id === issueId ? { ...i, status: 'dismissed' as const } : i
    );
    const nextScorecard = recalculateQualityScore(
      workspace.primaryTable,
      nextIssues,
      workspace.corrections,
      workspace.referenceTable,
      effectiveJoinKey,
      workspace.profiles
    );
    const updatedIssues = syncIssuesWithScorecard(nextIssues, nextScorecard, workspace.investigations);
    const updatedWs: DatasetWorkspace = {
      ...workspace,
      joinKey: effectiveJoinKey,
      issues: updatedIssues,
      scorecard: nextScorecard,
    };
    setWorkspace(updatedWs);
    persistLocal(updatedWs);

    if (user?.emailVerified && workspace.storageMode === 'cloud') {
      const target = updatedIssues.find((i) => i.id === issueId);
      if (target) {
        try {
          await addIssueStatusUpdate(user.uid, workspace.id, target, updatedWs);
        } catch (err) {
          setWorkspaceNotice({
            kind: 'warning',
            message: extractReadableFirestoreError(err),
          });
        }
      }
    }
  };

  const handleSelectLocalDataset = (datasetId: string) => {
    const found = localWorkspaces.find((w) => w.id === datasetId);
    if (found) {
      const hydrated = hydrateWorkspaceScorecard(found);
      setWorkspace(hydrated);
      setSelectedIssueId(hydrated.issues[0]?.id || null);
      setActivePage('overview');
    }
  };

  const handleDeleteHistory = async (item: DatasetHistorySummary) => {
    if (item.source === 'cloud' && user?.emailVerified) {
      try {
        await deleteCloudDataset(user.uid, item.id);
        await refreshCloudHistory(user.uid);
      } catch (err) {
        setWorkspaceNotice({
          kind: 'error',
          message: extractReadableFirestoreError(err),
        });
      }
    } else {
      const filtered = localWorkspaces.filter((w) => w.id !== item.id);
      localStorage.setItem('datasentinel_demo_workspaces_v1', JSON.stringify(filtered));
      setLocalWorkspaces(filtered);
    }
  };

  const handleGoogleSignIn = async () => {
    setAuthNotice('');
    try {
      await signInWithGoogle();
    } catch (err) {
      setAuthNotice(err instanceof Error ? err.message : 'Google Sign-In was cancelled or blocked.');
    }
  };

  const currentPageMeta = NAV_ITEMS.find((n) => n.id === activePage);
  const pendingCount = workspace?.corrections.filter((c) => c.reviewStatus === 'pending').length || 0;

  return (
    <div className="min-h-screen flex bg-slate-50 text-slate-900">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:w-64 lg:flex-col lg:fixed lg:inset-y-0 bg-white border-r border-slate-200 z-30">
        <div className="h-14 px-5 flex items-center border-b border-slate-200">
          <span className="font-display text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap">
            DataSentinel
          </span>
        </div>

        <nav className="flex-1 px-3 py-4 space-y-1 overflow-y-auto" aria-label="Workspace navigation">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = activePage === item.id;
            let countHint: number | null = null;
            if (item.id === 'investigation' && workspace) countHint = workspace.issues.length;
            if (item.id === 'review' && workspace) countHint = pendingCount;

            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActivePage(item.id)}
                className={`w-full flex items-center justify-between px-3 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                  isActive
                    ? 'bg-blue-50 text-blue-800 font-semibold'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <span className="inline-flex items-center gap-2.5">
                  <Icon className="w-4 h-4 shrink-0" />
                  {item.label}
                </span>
                {countHint !== null && (
                  <span className="font-mono-tabular text-[11px] text-slate-500">
                    {countHint}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-200 space-y-3">
          {user ? (
            <div className="space-y-2">
              <div className="text-xs">
                <div className="font-semibold text-slate-900 truncate">
                  {user.displayName || 'Signed-in Analyst'}
                </div>
                <div className="text-[11px] text-slate-500 truncate">{user.email}</div>
                <div className="text-[11px] text-emerald-700 font-medium mt-0.5">
                  Cloud Firestore Sync Active
                </div>
              </div>
              <button
                type="button"
                onClick={() => void signOutUser()}
                className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 rounded-md hover:bg-slate-200 cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" />
                Sign Out
              </button>
            </div>
          ) : (
            <div className="space-y-2">
              <div className="text-xs">
                <div className="font-semibold text-slate-900">Demo Mode Active</div>
                <div className="text-[11px] text-slate-500 leading-snug mt-0.5">
                  Sign in with Google to save dataset audits and reviews to Cloud Firestore.
                </div>
              </div>
              <button
                type="button"
                onClick={() => void handleGoogleSignIn()}
                className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-800 bg-white border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer"
              >
                <LogIn className="w-3.5 h-3.5" />
                Sign in with Google
              </button>
            </div>
          )}
          {authNotice && (
            <div className="text-[11px] text-amber-700 leading-snug">{authNotice}</div>
          )}
        </div>
      </aside>

      {/* Mobile Navigation Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-40 lg:hidden flex">
          <div className="fixed inset-0 bg-slate-900/40" onClick={() => setMobileMenuOpen(false)} />
          <div className="relative w-64 max-w-full bg-white h-full border-r border-slate-200 flex flex-col z-50">
            <div className="h-14 px-4 flex items-center justify-between border-b border-slate-200">
              <span className="font-display text-lg font-bold text-slate-900">DataSentinel</span>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                className="p-2 text-slate-500"
                aria-label="Close menu"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <nav className="flex-1 p-3 space-y-1">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActivePage(item.id);
                      setMobileMenuOpen(false);
                    }}
                    className={`w-full flex items-center gap-2.5 px-3 py-2.5 text-xs font-medium rounded-md ${
                      activePage === item.id ? 'bg-blue-50 text-blue-800 font-semibold' : 'text-slate-700'
                    }`}
                  >
                    <Icon className="w-4 h-4" />
                    {item.label}
                  </button>
                );
              })}
            </nav>
          </div>
        </div>
      )}

      {/* Main Content Shell */}
      <div className="flex-1 lg:pl-64 flex flex-col min-w-0">
        <header className="h-14 bg-white border-b border-slate-200 px-4 lg:px-8 flex items-center justify-between gap-4 sticky top-0 z-20">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-2 -ml-2 text-slate-600 hover:text-slate-900"
              aria-label="Open navigation"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-xs text-slate-500 min-w-0 truncate">
              <span className="font-medium text-slate-900 whitespace-nowrap">
                {currentPageMeta?.label}
              </span>
              {workspace && (
                <>
                  <span aria-hidden="true">/</span>
                  <span className="truncate">{workspace.name}</span>
                </>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={() => setUploadOpen(true)}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Upload className="w-3.5 h-3.5" />
            Upload CSV
          </button>
        </header>

        <main className="flex-1 p-4 lg:p-8 max-w-[1440px] w-full mx-auto space-y-4">
          {workspaceNotice && (
            <div
              role="status"
              className={`flex items-center justify-between gap-3 p-3.5 rounded-lg border text-xs ${
                workspaceNotice.kind === 'error'
                  ? 'bg-red-50 border-red-200 text-red-800'
                  : 'bg-amber-50 border-amber-200 text-amber-900'
              }`}
            >
              <div className="flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>{workspaceNotice.message}</span>
              </div>
              <button
                type="button"
                onClick={() => setWorkspaceNotice(null)}
                className="p-1 rounded hover:bg-black/5 cursor-pointer"
                aria-label="Dismiss notice"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {activePage === 'overview' && (
            <OverviewView
              workspace={workspace}
              history={combinedHistory}
              onLoadBundled={(spec) => void handleLoadBundled(spec)}
              onOpenUpload={() => setUploadOpen(true)}
              onNavigate={setActivePage}
              onSelectIssue={setSelectedIssueId}
              onSelectLocalDataset={handleSelectLocalDataset}
              onDeleteHistory={(item) => void handleDeleteHistory(item)}
            />
          )}

          {activePage !== 'overview' && !workspace && (
            <div className="bg-white border border-slate-200 rounded-lg p-10 text-center">
              <p className="text-sm text-slate-600 mb-3">
                Upload a CSV or select a demo dataset from Overview to view this module.
              </p>
              <button
                type="button"
                onClick={() => setActivePage('overview')}
                className="px-4 py-2 text-xs font-medium text-white bg-blue-700 rounded-md cursor-pointer"
              >
                Go to Overview
              </button>
            </div>
          )}

          {workspace && activePage === 'explorer' && (
            <ExplorerView
              workspace={workspace}
              onSelectIssue={setSelectedIssueId}
              onNavigate={setActivePage}
            />
          )}

          {workspace && activePage === 'analysis' && <AnalysisView workspace={workspace} />}

          {workspace && activePage === 'investigation' && (
            <InvestigationView
              workspace={workspace}
              selectedIssueId={selectedIssueId}
              onSelectIssue={setSelectedIssueId}
              onSaveInvestigation={handleSaveInvestigation}
              onRetryInvestigationSync={handleRetryInvestigationSync}
              onDismissIssue={(id) => void handleDismissIssue(id)}
              onNavigate={setActivePage}
            />
          )}

          {workspace && activePage === 'review' && (
            <ReviewView
              workspace={workspace}
              onReviewCorrection={handleReviewCorrection}
              onApproveHighConfidence={handleApproveHighConfidence}
              onRetryCorrectionSync={handleRetryCorrectionSync}
            />
          )}

          {workspace && activePage === 'reports' && (
            <ReportsView
              workspace={workspace}
              onSaveExecutiveSummary={(summary) => {
                const updated = { ...workspace, executiveSummary: summary };
                setWorkspace(updated);
                persistLocal(updated);
              }}
            />
          )}
        </main>
      </div>

      <UploadModal
        isOpen={uploadOpen}
        onClose={() => setUploadOpen(false)}
        onAnalyze={(params) => void handleUploadAnalyze(params)}
      />
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <AppShell />
    </ErrorBoundary>
  );
}
