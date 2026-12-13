import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCheck,
  CheckCircle2,
  Loader2,
  RefreshCw,
  X,
} from 'lucide-react';
import { getCorrectionDisposition, isManualVerificationValue } from '../../engine/transformer';
import type {
  ActionOutcome,
  CorrectionRecommendation,
  DatasetWorkspace,
  ReviewStatus,
  WorkspacePage,
} from '../../types/datasentinel';
import { CorrectionDispositionText } from '../SeverityLabel';

interface ReviewViewProps {
  workspace: DatasetWorkspace;
  onReviewCorrection: (correctionId: string, status: ReviewStatus, note?: string) => Promise<ActionOutcome>;
  onApproveHighConfidence: () => Promise<ActionOutcome>;
  onRetryCorrectionSync: (correctionIds: string[]) => Promise<ActionOutcome>;
  onNavigate?: (page: WorkspacePage) => void;
}

interface ReviewFeedbackState {
  kind: 'success' | 'warning' | 'error';
  message: string;
  cloudError?: string;
  retryIds?: string[];
}

export function ReviewView({
  workspace,
  onReviewCorrection,
  onApproveHighConfidence,
  onRetryCorrectionSync,
  onNavigate,
}: ReviewViewProps) {
  const [statusFilter, setStatusFilter] = useState<'all' | ReviewStatus>('all');
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [savingId, setSavingId] = useState<string | null>(null);
  const [batchSaving, setBatchSaving] = useState(false);
  const [retryingSync, setRetryingSync] = useState(false);
  const [feedback, setFeedback] = useState<ReviewFeedbackState | null>(null);

  const filtered = useMemo(() => {
    return workspace.corrections.filter((c) => {
      if (statusFilter !== 'all' && c.reviewStatus !== statusFilter) return false;
      return true;
    });
  }, [workspace.corrections, statusFilter]);

  const counts = useMemo(() => {
    let pending = 0;
    let approvedFixes = 0;
    let manuallyVerified = 0;
    let rejected = 0;
    let highConfPending = 0;
    for (const c of workspace.corrections) {
      const disp = getCorrectionDisposition(c);
      if (disp === 'pending') {
        pending += 1;
        if (c.confidence === 'high' && !isManualVerificationValue(c.proposedValue)) {
          highConfPending += 1;
        }
      } else if (disp === 'approved_fix') {
        approvedFixes += 1;
      } else if (disp === 'manually_verified') {
        manuallyVerified += 1;
      } else if (disp === 'rejected') {
        rejected += 1;
      }
    }
    return {
      total: workspace.corrections.length,
      pending,
      approvedFixes,
      manuallyVerified,
      rejected,
      highConfPending,
    };
  }, [workspace.corrections]);

  const confidenceText = (c: CorrectionRecommendation['confidence']) => {
    if (c === 'high') {
      return <span className="text-xs font-semibold text-emerald-700">High Confidence</span>;
    }
    if (c === 'medium') {
      return <span className="text-xs font-medium text-blue-700">Medium Confidence</span>;
    }
    return <span className="text-xs font-semibold text-amber-700">Manual Verification</span>;
  };

  const handleSingleReview = async (
    correctionId: string,
    status: ReviewStatus,
    note: string
  ) => {
    setSavingId(correctionId);
    setFeedback(null);
    try {
      const outcome = await onReviewCorrection(correctionId, status, note);
      if (!outcome.ok) {
        setFeedback({ kind: 'error', message: outcome.message });
      } else if (outcome.cloudError) {
        setFeedback({
          kind: 'warning',
          message: outcome.message,
          cloudError: outcome.cloudError,
          retryIds: [correctionId],
        });
      } else {
        setFeedback({ kind: 'success', message: outcome.message });
      }
    } finally {
      setSavingId(null);
    }
  };

  const handleBatchApprove = async () => {
    const targetIds = workspace.corrections
      .filter(
        (c) =>
          c.reviewStatus === 'pending' &&
          c.confidence === 'high' &&
          !isManualVerificationValue(c.proposedValue)
      )
      .map((c) => c.id);
    if (targetIds.length === 0) return;

    setBatchSaving(true);
    setFeedback(null);
    try {
      const outcome = await onApproveHighConfidence();
      if (!outcome.ok) {
        setFeedback({ kind: 'error', message: outcome.message });
      } else if (outcome.cloudError) {
        setFeedback({
          kind: 'warning',
          message: outcome.message,
          cloudError: outcome.cloudError,
          retryIds: targetIds,
        });
      } else {
        setFeedback({ kind: 'success', message: outcome.message });
      }
    } finally {
      setBatchSaving(false);
    }
  };

  const handleRetrySync = async (ids: string[]) => {
    setRetryingSync(true);
    try {
      const outcome = await onRetryCorrectionSync(ids);
      if (outcome.cloudError) {
        setFeedback({
          kind: 'warning',
          message: outcome.message,
          cloudError: outcome.cloudError,
          retryIds: ids,
        });
      } else {
        setFeedback({ kind: 'success', message: outcome.message });
      }
    } finally {
      setRetryingSync(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Review Summary & Controls */}
      <section className="ds-card p-5 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900">
            Human-in-the-Loop Correction Review
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Original uploaded data is preserved untouched. Approved corrections are staged into a non-destructive export patch.
          </p>
          <div className="flex flex-wrap items-center gap-2.5 text-xs text-slate-600 mt-2.5 font-mono-tabular">
            <span>Pending: {counts.pending}</span>
            <span aria-hidden="true" className="text-slate-300">·</span>
            <span className="text-emerald-700 font-semibold">Approved Fixes: {counts.approvedFixes}</span>
            <span aria-hidden="true" className="text-slate-300">·</span>
            <span className="text-blue-700 font-semibold">Manually Verified: {counts.manuallyVerified}</span>
            <span aria-hidden="true" className="text-slate-300">·</span>
            <span className="text-red-700">Rejected: {counts.rejected}</span>
            <span aria-hidden="true" className="text-slate-300">·</span>
            <span>
              Current {workspace.scorecard.overallScore.toFixed(1)} · Projected{' '}
              <strong className="text-blue-700">{workspace.scorecard.projectedScore.toFixed(1)}</strong>{' '}
              · Verified Export{' '}
              <strong className="text-emerald-700">{workspace.scorecard.verifiedScore.toFixed(1)}</strong>
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-md">
            {(['all', 'pending', 'approved', 'rejected'] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => setStatusFilter(tab)}
                className={`px-3 py-1.5 text-xs font-medium rounded-sm capitalize transition-colors whitespace-nowrap cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/30 ${
                  statusFilter === tab
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {tab}
              </button>
            ))}
          </div>

          {counts.highConfPending > 0 && (
            <button
              type="button"
              disabled={batchSaving || savingId !== null}
              onClick={() => void handleBatchApprove()}
              className="ds-btn-primary"
            >
              {batchSaving ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <CheckCheck className="w-3.5 h-3.5" />
              )}
              {batchSaving
                ? 'Approving...'
                : `Approve High-Confidence (${counts.highConfPending})`}
            </button>
          )}
        </div>
      </section>

      {feedback && (
        <div
          role="status"
          className={`flex flex-wrap items-center justify-between gap-3 p-3.5 rounded-lg border text-xs ${
            feedback.kind === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : feedback.kind === 'warning'
                ? 'bg-amber-50 border-amber-200 text-amber-900'
                : 'bg-red-50 border-red-200 text-red-800'
          }`}
        >
          <div className="flex items-start gap-2.5">
            {feedback.kind === 'success' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-700" />
            ) : (
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            )}
            <div>
              <div className="font-medium">{feedback.message}</div>
              {feedback.cloudError && (
                <div className="text-[11px] opacity-90 mt-0.5">{feedback.cloudError}</div>
              )}
            </div>
          </div>

          {feedback.retryIds && feedback.retryIds.length > 0 && (
            <button
              type="button"
              disabled={retryingSync}
              onClick={() => void handleRetrySync(feedback.retryIds!)}
              className="ds-btn-secondary"
            >
              {retryingSync ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <RefreshCw className="w-3.5 h-3.5" />
              )}
              Retry Cloud Sync
            </button>
          )}
        </div>
      )}

      {/* Recommendations Queue */}
      <section className="ds-card overflow-hidden">
        {filtered.length === 0 ? (
          <div className="p-10 text-center space-y-3">
            <p className="text-xs text-slate-500">
              {workspace.corrections.length === 0
                ? 'No deterministic or AI-proposed corrections have been generated for this dataset yet.'
                : 'No correction recommendations match the selected status filter.'}
            </p>
            {workspace.corrections.length === 0 && onNavigate && (
              <button
                type="button"
                onClick={() => onNavigate('investigation')}
                className="ds-btn-secondary"
              >
                Open Issue Investigation
              </button>
            )}
          </div>
        ) : (
          <div className="divide-y divide-slate-200">
            {filtered.map((item) => {
              const isManual = isManualVerificationValue(item.proposedValue);
              const isRowSaving = savingId === item.id;
              return (
                <div key={item.id} className="p-5 space-y-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                      <span className="font-mono-tabular font-semibold text-slate-800">
                        {item.issueCode}
                      </span>
                      <span aria-hidden="true" className="text-slate-300">·</span>
                      <span className="font-mono-tabular">Row {item.rowIndex + 1}</span>
                      <span aria-hidden="true" className="text-slate-300">·</span>
                      <span className="font-mono-tabular font-medium text-slate-800">
                        {item.columnName}
                      </span>
                      <span aria-hidden="true" className="text-slate-300">·</span>
                      {confidenceText(item.confidence)}
                      <span aria-hidden="true" className="text-slate-300">·</span>
                      <span>
                        {item.source === 'ai_investigation' ? 'AI Suggested' : 'Deterministic Rule'}
                      </span>
                    </div>

                    <CorrectionDispositionText disposition={getCorrectionDisposition(item)} />
                  </div>

                  {/* Original vs Proposed Value Diff */}
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-px bg-slate-200 rounded-md overflow-hidden text-xs">
                    <div className="p-3 bg-red-50/45">
                      <div className="text-[11px] font-medium text-red-700 mb-1">Original Value</div>
                      <div className="font-mono-tabular text-slate-900 break-all">
                        {item.originalValue || '(blank)'}
                      </div>
                    </div>
                    <div className="p-3 bg-emerald-50/45">
                      <div className="text-[11px] font-medium text-emerald-800 mb-1">
                        Proposed Value
                      </div>
                      <div className="font-mono-tabular text-slate-900 font-semibold break-all">
                        {item.proposedValue}
                      </div>
                    </div>
                  </div>

                  <div className="text-xs text-slate-700 space-y-1 leading-relaxed">
                    <div>
                      <span className="font-semibold text-slate-900">Reason: </span>
                      {item.reason}
                    </div>
                    <div>
                      <span className="font-semibold text-slate-900">Supporting Evidence: </span>
                      {item.supportingEvidence}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                    <input
                      type="text"
                      value={notes[item.id] ?? item.reviewerNote}
                      disabled={item.reviewStatus !== 'pending'}
                      onChange={(e) => setNotes((prev) => ({ ...prev, [item.id]: e.target.value }))}
                      placeholder={
                        item.reviewStatus === 'pending'
                          ? 'Optional audit note...'
                          : item.reviewerNote || 'No audit note recorded'
                      }
                      className="flex-1 min-w-[220px] px-3 py-2 text-xs ds-input disabled:bg-slate-50 disabled:text-slate-500"
                    />

                    {item.reviewStatus === 'pending' && (
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          disabled={isRowSaving || batchSaving}
                          onClick={() =>
                            void handleSingleReview(item.id, 'rejected', notes[item.id] || '')
                          }
                          className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-red-700 bg-white border border-red-300 rounded-md hover:bg-red-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600/30 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer whitespace-nowrap"
                        >
                          {isRowSaving ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <X className="w-3.5 h-3.5" />
                          )}
                          Reject
                        </button>
                        {!isManual && (
                          <button
                            type="button"
                            disabled={isRowSaving || batchSaving}
                            onClick={() =>
                              void handleSingleReview(item.id, 'approved', notes[item.id] || '')
                            }
                            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-white bg-emerald-700 rounded-md hover:bg-emerald-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600/40 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer whitespace-nowrap"
                          >
                            {isRowSaving ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Check className="w-3.5 h-3.5" />
                            )}
                            {isRowSaving ? 'Saving...' : 'Approve Fix'}
                          </button>
                        )}
                        {isManual && (
                          <button
                            type="button"
                            disabled={isRowSaving || batchSaving}
                            onClick={() =>
                              void handleSingleReview(
                                item.id,
                                'approved',
                                notes[item.id] || 'Verified manually with record owner'
                              )
                            }
                            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-white bg-slate-800 rounded-md hover:bg-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-700/40 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer whitespace-nowrap"
                          >
                            {isRowSaving ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Check className="w-3.5 h-3.5" />
                            )}
                            {isRowSaving ? 'Saving...' : 'Mark Verified'}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
