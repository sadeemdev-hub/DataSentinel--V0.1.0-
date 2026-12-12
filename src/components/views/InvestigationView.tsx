import { useMemo, useState } from 'react';
import {
  CheckCircle2,
  GitCompare,
  History,
  Loader2,
  Microscope,
  RefreshCw,
  Sparkles,
  Table2,
  AlertTriangle,
} from 'lucide-react';
import { buildContextPacket } from '../../engine/contextPacket';
import { buildAiCorrectionId } from '../../lib/workspaceStorage';
import type {
  ActionOutcome,
  AiInvestigationResult,
  CorrectionRecommendation,
  DatasetWorkspace,
  QualityIssue,
  WorkspacePage,
} from '../../types/datasentinel';
import { CATEGORY_LABELS, NatureText, SeverityText } from '../SeverityLabel';

interface InvestigationViewProps {
  workspace: DatasetWorkspace;
  selectedIssueId: string | null;
  onSelectIssue: (issueId: string) => void;
  onSaveInvestigation: (
    issueId: string,
    result: AiInvestigationResult,
    suggestedCorrections: CorrectionRecommendation[]
  ) => Promise<ActionOutcome>;
  onRetryInvestigationSync: (issueId: string) => Promise<ActionOutcome>;
  onDismissIssue: (issueId: string) => void;
  onNavigate: (page: WorkspacePage) => void;
}

interface SyncBannerState {
  issueId: string;
  kind: 'success' | 'warning';
  message: string;
  cloudError?: string;
}

export function InvestigationView({
  workspace,
  selectedIssueId,
  onSelectIssue,
  onSaveInvestigation,
  onRetryInvestigationSync,
  onDismissIssue,
  onNavigate,
}: InvestigationViewProps) {
  const [natureFilter, setNatureFilter] = useState<'all' | 'verified_failure' | 'statistical_anomaly'>('all');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [evidenceTab, setEvidenceTab] = useState<'flagged' | 'history' | 'reference'>('flagged');
  const [loadingIssueId, setLoadingIssueId] = useState<string | null>(null);
  const [retryingIssueId, setRetryingIssueId] = useState<string | null>(null);
  const [batchRunning, setBatchRunning] = useState(false);
  const [apiErrorMsg, setApiErrorMsg] = useState('');
  const [syncBanner, setSyncBanner] = useState<SyncBannerState | null>(null);

  const filteredIssues = useMemo(() => {
    return workspace.issues.filter((i) => {
      if (natureFilter !== 'all' && i.nature !== natureFilter) return false;
      if (categoryFilter !== 'all' && i.category !== categoryFilter) return false;
      return true;
    });
  }, [workspace.issues, natureFilter, categoryFilter]);

  const activeIssue: QualityIssue | undefined = useMemo(() => {
    if (selectedIssueId) {
      const found = workspace.issues.find((i) => i.id === selectedIssueId);
      if (found) return found;
    }
    return filteredIssues[0] || workspace.issues[0];
  }, [filteredIssues, selectedIssueId, workspace.issues]);

  const contextPacket = useMemo(() => {
    if (!activeIssue) return null;
    return buildContextPacket(workspace, activeIssue);
  }, [workspace, activeIssue]);

  const activeInvestigation = activeIssue ? workspace.investigations[activeIssue.id] : undefined;

  const runInvestigation = async (issue: QualityIssue): Promise<boolean> => {
    setApiErrorMsg('');
    setSyncBanner(null);
    setLoadingIssueId(issue.id);
    try {
      const packet = buildContextPacket(workspace, issue);
      const response = await fetch('/api/investigate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(packet),
      });
      let data: { error?: string; investigation?: Record<string, unknown> } = {};
      try {
        data = await response.json();
      } catch {
        throw new Error(`Investigation API returned an invalid response (HTTP ${response.status}).`);
      }
      if (!response.ok || !data.investigation) {
        throw new Error(data.error || `Investigation API request failed (HTTP ${response.status}).`);
      }

      const raw = data.investigation;
      const result: AiInvestigationResult = {
        issueId: issue.id,
        whatHappened: String(raw.whatHappened || ''),
        whyFlagged: String(raw.whyFlagged || ''),
        involvedRecords: String(raw.involvedRecords || ''),
        supportingEvidence: Array.isArray(raw.supportingEvidence) ? raw.supportingEvidence : [],
        possibleCauses: Array.isArray(raw.possibleCauses) ? raw.possibleCauses : [],
        downstreamConsequences: Array.isArray(raw.downstreamConsequences) ? raw.downstreamConsequences : [],
        nextChecks: Array.isArray(raw.nextChecks) ? raw.nextChecks : [],
        factVsHypothesisNote: String(raw.factVsHypothesisNote || ''),
        generatedAt: new Date().toISOString(),
      };

      const rawSuggestions = Array.isArray(raw.suggestedCorrections) ? raw.suggestedCorrections : [];
      const maxRowIdx = Math.max(0, workspace.primaryTable.rows.length - 1);
      const seenCellKeys = new Set<string>();
      const mappedCorrections: CorrectionRecommendation[] = [];

      for (const s of rawSuggestions as Array<Record<string, unknown>>) {
        const parsedIdx = Math.floor(Number(s.rowIndex ?? 0));
        const rowIndex = Number.isFinite(parsedIdx)
          ? Math.max(0, Math.min(maxRowIdx, parsedIdx))
          : 0;
        const columnName = String(s.columnName || issue.affectedColumn).trim() || issue.affectedColumn;
        const cellKey = `${issue.id}::${rowIndex}::${columnName.toLowerCase()}`;
        if (seenCellKeys.has(cellKey)) continue;
        seenCellKeys.add(cellKey);

        const rawConf = String(s.confidence || 'manual_verification');
        const confidence =
          rawConf === 'high' || rawConf === 'medium' ? rawConf : 'manual_verification';

        mappedCorrections.push({
          id: buildAiCorrectionId(issue.id, rowIndex, columnName),
          issueId: issue.id,
          issueCode: issue.issueCode,
          rowIndex,
          columnName,
          originalValue: String(s.originalValue ?? ''),
          proposedValue: String(s.proposedValue ?? '[VERIFY WITH OWNER]'),
          reason: String(s.reason || ''),
          supportingEvidence: String(s.supportingEvidence || ''),
          confidence,
          reviewStatus: 'pending',
          reviewerNote: '',
          source: 'ai_investigation',
          updatedAt: new Date().toISOString(),
        });
      }

      const outcome = await onSaveInvestigation(issue.id, result, mappedCorrections);
      if (outcome.cloudError) {
        setSyncBanner({
          issueId: issue.id,
          kind: 'warning',
          message: outcome.message,
          cloudError: outcome.cloudError,
        });
      } else {
        setSyncBanner({
          issueId: issue.id,
          kind: 'success',
          message: outcome.message,
        });
      }
      return true;
    } catch (err) {
      setApiErrorMsg(err instanceof Error ? err.message : 'Unable to complete AI investigation.');
      return false;
    } finally {
      setLoadingIssueId(null);
    }
  };

  const handleRetrySync = async (issueId: string) => {
    setRetryingIssueId(issueId);
    try {
      const outcome = await onRetryInvestigationSync(issueId);
      if (outcome.cloudError) {
        setSyncBanner({
          issueId,
          kind: 'warning',
          message: outcome.message,
          cloudError: outcome.cloudError,
        });
      } else {
        setSyncBanner({
          issueId,
          kind: 'success',
          message: outcome.message,
        });
      }
    } finally {
      setRetryingIssueId(null);
    }
  };

  const handleInvestigateTopThree = async () => {
    setBatchRunning(true);
    setApiErrorMsg('');
    setSyncBanner(null);
    const candidates = workspace.issues
      .filter((i) => !workspace.investigations[i.id])
      .sort((a, b) => {
        const w = { critical: 4, high: 3, medium: 2, low: 1 };
        return w[b.severity] - w[a.severity];
      })
      .slice(0, 3);

    for (const issue of candidates) {
      onSelectIssue(issue.id);
      const ok = await runInvestigation(issue);
      if (!ok) break;
    }
    setBatchRunning(false);
  };

  const relatedCorrectionCount = activeIssue
    ? workspace.corrections.filter((c) => c.issueId === activeIssue.id).length
    : 0;
  const activeSyncBanner =
    activeIssue && syncBanner && syncBanner.issueId === activeIssue.id ? syncBanner : null;

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      {/* Left Queue: Verified Failures vs Statistical Anomalies */}
      <aside className="lg:col-span-4 bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="p-4 border-b border-slate-200 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-slate-900">
              Findings Queue ({filteredIssues.length})
            </h2>
            <button
              type="button"
              disabled={batchRunning || loadingIssueId !== null}
              onClick={handleInvestigateTopThree}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded-md hover:bg-blue-100 disabled:opacity-50 whitespace-nowrap cursor-pointer"
            >
              {batchRunning ? <Loader2 className="w-3 h-3 animate-spin" /> : <Sparkles className="w-3 h-3" />}
              Investigate Top 3
            </button>
          </div>

          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-md">
            {[
              { id: 'all', label: 'All' },
              { id: 'verified_failure', label: 'Verified' },
              { id: 'statistical_anomaly', label: 'Anomalies' },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setNatureFilter(tab.id as typeof natureFilter)}
                className={`flex-1 py-1.5 text-xs font-medium rounded-sm transition-colors whitespace-nowrap cursor-pointer ${
                  natureFilter === tab.id
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <select
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
            className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md text-slate-700"
          >
            <option value="all">All 9 detection categories</option>
            {Object.entries(CATEGORY_LABELS).map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </select>
        </div>

        <div className="divide-y divide-slate-100 max-h-[680px] overflow-y-auto">
          {filteredIssues.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-500">
              No findings match the current filter.
            </div>
          ) : (
            filteredIssues.map((issue) => {
              const isSelected = activeIssue?.id === issue.id;
              const hasAi = Boolean(workspace.investigations[issue.id]);
              return (
                <button
                  key={issue.id}
                  type="button"
                  onClick={() => onSelectIssue(issue.id)}
                  className={`w-full text-left p-4 transition-colors cursor-pointer ${
                    isSelected ? 'bg-blue-50/70' : 'hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <span className="text-[11px] font-mono-tabular font-semibold text-slate-600">
                      {issue.issueCode} · {CATEGORY_LABELS[issue.category]}
                    </span>
                    <SeverityText severity={issue.severity} />
                  </div>
                  <div className="text-xs font-semibold text-slate-900 mb-1 leading-snug">
                    {issue.title}
                  </div>
                  <div className="flex items-center justify-between text-[11px] text-slate-500">
                    <NatureText nature={issue.nature} />
                    <span className="font-mono-tabular">
                      {hasAi ? 'AI Brief Ready' : `${issue.affectedRowCount} row(s)`}
                    </span>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </aside>

      {/* Right Forensic Context & Gemini Investigation Workspace */}
      <section className="lg:col-span-8 space-y-5">
        {!activeIssue || !contextPacket ? (
          <div className="bg-white border border-slate-200 rounded-lg p-10 text-center text-sm text-slate-500">
            Select a finding from the queue to inspect supporting records and run an investigation.
          </div>
        ) : (
          <>
            {/* Deterministic Finding Card */}
            <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-slate-200">
                <div>
                  <div className="flex items-center gap-2 text-xs text-slate-500 mb-1">
                    <span className="font-mono-tabular font-semibold text-slate-700">
                      {activeIssue.issueCode}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{CATEGORY_LABELS[activeIssue.category]}</span>
                    <span aria-hidden="true">·</span>
                    <NatureText nature={activeIssue.nature} />
                    <span aria-hidden="true">·</span>
                    <SeverityText severity={activeIssue.severity} />
                  </div>
                  <h2 className="text-lg font-semibold text-slate-900">{activeIssue.title}</h2>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {activeIssue.status !== 'dismissed' && (
                    <button
                      type="button"
                      onClick={() => onDismissIssue(activeIssue.id)}
                      className="px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 whitespace-nowrap cursor-pointer"
                    >
                      Dismiss Finding
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={loadingIssueId === activeIssue.id || batchRunning}
                    onClick={() => void runInvestigation(activeIssue)}
                    className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap cursor-pointer"
                  >
                    {loadingIssueId === activeIssue.id ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Microscope className="w-3.5 h-3.5" />
                    )}
                    {loadingIssueId === activeIssue.id
                      ? activeInvestigation
                        ? 'Re-running AI Investigation...'
                        : 'Investigating with AI...'
                      : activeInvestigation
                        ? 'Re-run AI Investigation'
                        : 'Investigate with AI'}
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                <div className="p-3 bg-slate-50 border border-slate-200 rounded-md">
                  <div className="text-slate-500 font-medium mb-1">Actual Observed Value</div>
                  <div className="font-mono-tabular text-slate-900 font-medium">
                    {activeIssue.observedValue}
                  </div>
                </div>
                <div className="p-3 bg-slate-50 border border-slate-200 rounded-md">
                  <div className="text-slate-500 font-medium mb-1">Expected Condition</div>
                  <div className="font-mono-tabular text-slate-900 font-medium">
                    {activeIssue.expectedCondition}
                  </div>
                </div>
              </div>

              <div className="text-xs text-slate-700 space-y-1.5 leading-relaxed">
                <div>
                  <span className="font-semibold text-slate-900">Verified Evidence: </span>
                  {activeIssue.evidenceSummary}
                </div>
                <div>
                  <span className="font-semibold text-slate-900">Why It Matters: </span>
                  {activeIssue.explanation}
                </div>
              </div>
            </div>

            {apiErrorMsg && (
              <div
                role="alert"
                className="flex items-start gap-2.5 p-3.5 bg-red-50 border border-red-200 rounded-lg text-xs text-red-800"
              >
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <div>
                  <div className="font-semibold">AI Investigation API Failed</div>
                  <div className="mt-0.5">{apiErrorMsg}</div>
                </div>
              </div>
            )}

            {activeSyncBanner && (
              <div
                role="status"
                className={`flex flex-wrap items-center justify-between gap-3 p-3.5 rounded-lg border text-xs ${
                  activeSyncBanner.kind === 'success'
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                    : 'bg-amber-50 border-amber-200 text-amber-900'
                }`}
              >
                <div className="flex items-start gap-2.5">
                  {activeSyncBanner.kind === 'success' ? (
                    <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-700" />
                  ) : (
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  )}
                  <div>
                    <div className="font-medium">{activeSyncBanner.message}</div>
                    {activeSyncBanner.cloudError && (
                      <div className="text-[11px] opacity-90 mt-0.5">
                        Cloud Firestore error: {activeSyncBanner.cloudError}
                      </div>
                    )}
                  </div>
                </div>
                {activeSyncBanner.kind === 'warning' && (
                  <button
                    type="button"
                    disabled={retryingIssueId === activeIssue.id}
                    onClick={() => void handleRetrySync(activeIssue.id)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white border border-amber-300 text-amber-900 rounded-md hover:bg-amber-100 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                  >
                    {retryingIssueId === activeIssue.id ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <RefreshCw className="w-3.5 h-3.5" />
                    )}
                    Retry Cloud Sync
                  </button>
                )}
              </div>
            )}

            {/* Retrieved Context Packet Evidence Viewer */}
            <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-5 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900">
                    Retrieved Supporting Context
                  </h3>
                  <p className="text-xs text-slate-500">
                    Exact primary rows, entity history, and reference table records passed to the investigation agent
                  </p>
                </div>

                <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-md">
                  <button
                    type="button"
                    onClick={() => setEvidenceTab('flagged')}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-sm cursor-pointer whitespace-nowrap ${
                      evidenceTab === 'flagged' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                    }`}
                  >
                    <Table2 className="w-3 h-3" />
                    Flagged ({contextPacket.flaggedRows.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setEvidenceTab('history')}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-sm cursor-pointer whitespace-nowrap ${
                      evidenceTab === 'history' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                    }`}
                  >
                    <History className="w-3 h-3" />
                    Entity History ({contextPacket.siblingHistoryRows.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setEvidenceTab('reference')}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-sm cursor-pointer whitespace-nowrap ${
                      evidenceTab === 'reference' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                    }`}
                  >
                    <GitCompare className="w-3 h-3" />
                    Reference Match ({contextPacket.referenceJoinRows.length})
                  </button>
                </div>
              </div>

              <div className="overflow-x-auto max-h-60">
                {evidenceTab === 'flagged' && (
                  <MiniRecordTable rows={contextPacket.flaggedRows} headers={workspace.primaryTable.headers} />
                )}
                {evidenceTab === 'history' && (
                  contextPacket.siblingHistoryRows.length > 0 ? (
                    <MiniRecordTable
                      rows={contextPacket.siblingHistoryRows}
                      headers={workspace.primaryTable.headers}
                    />
                  ) : (
                    <div className="p-5 text-xs text-slate-500 text-center">
                      No additional historical sibling records found for this entity key.
                    </div>
                  )
                )}
                {evidenceTab === 'reference' && (
                  contextPacket.referenceJoinRows.length > 0 && workspace.referenceTable ? (
                    <MiniRecordTable
                      rows={contextPacket.referenceJoinRows.map((data, idx) => ({ rowIndex: idx, data }))}
                      headers={workspace.referenceTable.headers}
                      hideRowNum
                    />
                  ) : (
                    <div className="p-5 text-xs text-slate-500 text-center">
                      {workspace.referenceTable
                        ? `No matching key found in ${workspace.referenceTable.fileName} (orphan foreign key).`
                        : 'No companion reference CSV was attached to this dataset.'}
                    </div>
                  )
                )}
              </div>
            </div>

            {/* AI Investigation Briefing */}
            <div className="bg-white border border-slate-200 rounded-lg p-5">
              <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-200">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900">
                    Context-Aware Investigation Briefing
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Structured root-cause analysis strictly separating verified facts from hypotheses
                    {activeInvestigation?.generatedAt && (
                      <span className="ml-2 font-mono-tabular text-slate-400">
                        · Updated {new Date(activeInvestigation.generatedAt).toLocaleTimeString()}
                      </span>
                    )}
                  </p>
                </div>
                {relatedCorrectionCount > 0 && (
                  <button
                    type="button"
                    onClick={() => onNavigate('review')}
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-700 hover:underline cursor-pointer"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    Review {relatedCorrectionCount} Proposed Correction(s)
                  </button>
                )}
              </div>

              {loadingIssueId === activeIssue.id ? (
                <div className="py-6 space-y-4">
                  <div className="flex items-center gap-2 text-xs font-medium text-blue-700">
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>
                      {activeInvestigation
                        ? 'Re-running Gemini investigation against the verified evidence packet...'
                        : 'Running Gemini context-aware investigation...'}
                    </span>
                  </div>
                  <div className="space-y-3 animate-pulse">
                    <div className="h-4 bg-slate-100 rounded w-1/3" />
                    <div className="h-3 bg-slate-100 rounded w-full" />
                    <div className="h-3 bg-slate-100 rounded w-5/6" />
                    <div className="h-4 bg-slate-100 rounded w-1/4 mt-4" />
                    <div className="h-3 bg-slate-100 rounded w-4/5" />
                  </div>
                </div>
              ) : !activeInvestigation ? (
                <div className="py-8 text-center">
                  <p className="text-xs text-slate-600 max-w-md mx-auto mb-3">
                    Click <strong>Investigate with AI</strong> to analyze the flagged records alongside entity history and companion master records.
                  </p>
                </div>
              ) : (
                <div className="pt-4 space-y-5 text-xs">
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div className="space-y-1">
                      <div className="font-semibold text-slate-900">What Happened?</div>
                      <p className="text-slate-700 leading-relaxed">{activeInvestigation.whatHappened}</p>
                    </div>
                    <div className="space-y-1">
                      <div className="font-semibold text-slate-900">Why Was It Flagged?</div>
                      <p className="text-slate-700 leading-relaxed">{activeInvestigation.whyFlagged}</p>
                    </div>
                  </div>

                  <div className="space-y-1">
                    <div className="font-semibold text-slate-900">Which Records Are Involved?</div>
                    <p className="text-slate-700 font-mono-tabular leading-relaxed">
                      {activeInvestigation.involvedRecords}
                    </p>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-md">
                      <div className="font-semibold text-slate-900 mb-2">
                        Supporting Evidence (Verified Facts)
                      </div>
                      <ul className="space-y-1.5 text-slate-700 list-disc pl-4">
                        {activeInvestigation.supportingEvidence.map((item, idx) => (
                          <li key={idx}>{item}</li>
                        ))}
                      </ul>
                    </div>

                    <div className="p-3.5 bg-amber-50/50 border border-amber-200 rounded-md">
                      <div className="font-semibold text-slate-900 mb-2">
                        Possible Root Causes (Hypotheses)
                      </div>
                      <ul className="space-y-1.5 text-slate-700 list-disc pl-4">
                        {activeInvestigation.possibleCauses.map((item, idx) => (
                          <li key={idx}>{item}</li>
                        ))}
                      </ul>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-md">
                      <div className="font-semibold text-slate-900 mb-2">
                        Downstream Consequences
                      </div>
                      <ul className="space-y-1.5 text-slate-700 list-disc pl-4">
                        {activeInvestigation.downstreamConsequences.map((item, idx) => (
                          <li key={idx}>{item}</li>
                        ))}
                      </ul>
                    </div>

                    <div className="p-3.5 bg-blue-50/40 border border-blue-200 rounded-md">
                      <div className="font-semibold text-slate-900 mb-2">
                        Recommended Next Checks
                      </div>
                      <ul className="space-y-1.5 text-slate-700 list-disc pl-4">
                        {activeInvestigation.nextChecks.map((item, idx) => (
                          <li key={idx}>{item}</li>
                        ))}
                      </ul>
                    </div>
                  </div>

                  <div className="p-3 bg-slate-50 border border-slate-200 rounded-md text-slate-600">
                    <span className="font-semibold text-slate-800">Fact vs. Hypothesis Boundary: </span>
                    {activeInvestigation.factVsHypothesisNote}
                  </div>
                </div>
              )}
            </div>
          </>
        )}
      </section>
    </div>
  );
}

function MiniRecordTable({
  rows,
  headers,
  hideRowNum = false,
}: {
  rows: Array<{ rowIndex: number; data: Record<string, string> }>;
  headers: string[];
  hideRowNum?: boolean;
}) {
  return (
    <table className="w-full text-left border-collapse text-xs">
      <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
        <tr>
          {!hideRowNum && <th className="px-3 py-2 font-semibold">Row</th>}
          {headers.map((h) => (
            <th key={h} className="px-3 py-2 font-semibold whitespace-nowrap">
              {h}
            </th>
          ))}
        </tr>
      </thead>
      <tbody className="divide-y divide-slate-100 font-mono-tabular">
        {rows.map((entry, idx) => (
          <tr key={`${entry.rowIndex}_${idx}`} className="hover:bg-slate-50">
            {!hideRowNum && <td className="px-3 py-2 text-slate-500">{entry.rowIndex + 1}</td>}
            {headers.map((h) => (
              <td key={h} className="px-3 py-2 text-slate-800 whitespace-nowrap max-w-[200px] truncate">
                {entry.data[h] || '—'}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
