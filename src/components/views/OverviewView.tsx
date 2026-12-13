import { ArrowRight, Database, FileSpreadsheet, Link2, Trash2, Upload } from 'lucide-react';
import { BUNDLED_DATASETS, type BundledDatasetSpec } from '../../data/sampleDatasets';
import type {
  DatasetHistorySummary,
  DatasetWorkspace,
  QualityIssue,
  WorkspacePage,
} from '../../types/datasentinel';
import { CATEGORY_LABELS, IssueResolutionText, NatureText, SeverityText } from '../SeverityLabel';

interface OverviewViewProps {
  workspace: DatasetWorkspace | null;
  history: DatasetHistorySummary[];
  onLoadBundled: (spec: BundledDatasetSpec) => void;
  onOpenUpload: () => void;
  onNavigate: (page: WorkspacePage) => void;
  onSelectIssue: (issueId: string) => void;
  onSelectLocalDataset: (datasetId: string) => void;
  onDeleteHistory: (item: DatasetHistorySummary) => void;
}

function ScoreBandLabel({ score }: { score: number }) {
  if (score >= 90) {
    return <span className="text-xs font-semibold text-emerald-700">Healthy</span>;
  }
  if (score >= 75) {
    return <span className="text-xs font-semibold text-amber-700">Needs Review</span>;
  }
  return <span className="text-xs font-semibold text-red-700">High Risk</span>;
}

export function OverviewView({
  workspace,
  history,
  onLoadBundled,
  onOpenUpload,
  onNavigate,
  onSelectIssue,
  onSelectLocalDataset,
  onDeleteHistory,
}: OverviewViewProps) {
  const verifiedFailures = workspace?.issues.filter((i) => i.nature === 'verified_failure') || [];
  const anomalies = workspace?.issues.filter((i) => i.nature === 'statistical_anomaly') || [];
  const pendingCorrections =
    workspace?.corrections.filter((c) => c.reviewStatus === 'pending').length || 0;

  const topFindings: QualityIssue[] = workspace
    ? [...workspace.issues]
        .sort((a, b) => {
          const weight = { critical: 4, high: 3, medium: 2, low: 1 };
          return weight[b.severity] - weight[a.severity];
        })
        .slice(0, 6)
    : [];

  return (
    <div className="space-y-5">
      {/* Bundled Demo Scenarios & Custom Upload Strip */}
      <section className="ds-card overflow-hidden">
        <div className="ds-card-header flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Dataset Ingestion & Demo Scenarios
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Upload your own CSV (+ optional reference CSV) or launch a multi-table scenario to inspect contextual anomalies.
            </p>
          </div>
          <button
            type="button"
            onClick={onOpenUpload}
            className="ds-btn-primary"
          >
            <Upload className="w-3.5 h-3.5" />
            Upload Custom CSV
          </button>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-px bg-slate-200">
          {BUNDLED_DATASETS.map((spec) => {
            const isActive = workspace?.name === spec.name;
            return (
              <button
                key={spec.id}
                type="button"
                aria-pressed={isActive}
                onClick={() => onLoadBundled(spec)}
                className={`text-left p-4 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-600/40 ${
                  isActive
                    ? 'bg-blue-50/60 border-t-2 border-t-blue-700'
                    : 'bg-white hover:bg-slate-50 border-t-2 border-t-transparent'
                }`}
              >
                <div className="flex items-center justify-between gap-2 mb-1.5">
                  <span className="text-sm font-semibold text-slate-900 truncate">{spec.name}</span>
                  <ArrowRight
                    className={`w-3.5 h-3.5 shrink-0 ${isActive ? 'text-blue-700' : 'text-slate-400'}`}
                  />
                </div>
                <p className="text-xs text-slate-600 leading-relaxed mb-2.5">{spec.subtitle}</p>
                <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500 font-mono-tabular">
                  <span className="inline-flex items-center gap-1">
                    <FileSpreadsheet className="w-3 h-3 shrink-0" />
                    {spec.primaryFileName}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="inline-flex items-center gap-1">
                    <Link2 className="w-3 h-3 shrink-0" />
                    {spec.referenceFileName}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {workspace ? (
        <>
          {/* KPI Summary Strip */}
          <section className="ds-card overflow-hidden">
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-5 gap-px bg-slate-200">
              <div className="bg-white p-5 sm:col-span-2 xl:col-span-1">
                <div className="text-xs text-slate-500 font-medium">Current Quality Score</div>
                <div className="mt-1.5 flex items-baseline gap-2.5">
                  <span className="text-2xl font-bold text-slate-900 font-mono-tabular">
                    {workspace.scorecard.overallScore.toFixed(1)}
                  </span>
                  <span className="text-xs text-slate-400 font-mono-tabular">/ 100</span>
                  <ScoreBandLabel score={workspace.scorecard.overallScore} />
                </div>
                <div className="mt-1.5 text-[11px] text-slate-600 font-mono-tabular">
                  Projected:{' '}
                  <strong className="text-blue-700">{workspace.scorecard.projectedScore.toFixed(1)}</strong>
                  {' · '}
                  Verified:{' '}
                  <strong className="text-emerald-700">{workspace.scorecard.verifiedScore.toFixed(1)}</strong>
                </div>
                {workspace.scorecard.assessedWeightRatio < 1 && (
                  <div className="mt-1 text-[11px] text-amber-700 font-mono-tabular">
                    Assessed coverage: {Math.round(workspace.scorecard.assessedWeightRatio * 100)}% of weights
                  </div>
                )}
              </div>

              <div className="bg-white p-5">
                <div className="text-xs text-slate-500 font-medium">Records Profiled</div>
                <div className="mt-1.5 text-2xl font-bold text-slate-900 font-mono-tabular">
                  {workspace.primaryTable.rows.length.toLocaleString()}
                </div>
                <div className="mt-1.5 text-xs text-slate-500">
                  <span className="font-mono-tabular">{workspace.primaryTable.headers.length}</span> columns
                  {workspace.referenceTable ? ` · Joined on ${workspace.joinKey}` : ''}
                </div>
              </div>

              <div className="bg-white p-5">
                <div className="text-xs text-slate-500 font-medium">Verified Failures</div>
                <div className="mt-1.5 text-2xl font-bold text-red-700 font-mono-tabular">
                  {verifiedFailures.length}
                </div>
                <div className="mt-1.5 text-xs text-slate-500">
                  <span className="font-mono-tabular">
                    {verifiedFailures.filter((i) => i.severity === 'critical').length}
                  </span>{' '}
                  critical severity
                </div>
              </div>

              <div className="bg-white p-5">
                <div className="text-xs text-slate-500 font-medium">Statistical Anomalies</div>
                <div className="mt-1.5 text-2xl font-bold text-amber-700 font-mono-tabular">
                  {anomalies.length}
                </div>
                <div className="mt-1.5 text-xs text-slate-500">Require context investigation</div>
              </div>

              <div className="bg-white p-5">
                <div className="text-xs text-slate-500 font-medium">Pending Review</div>
                <div className="mt-1.5 text-2xl font-bold text-slate-900 font-mono-tabular">
                  {pendingCorrections}
                </div>
                <div className="mt-1.5">
                  <button
                    type="button"
                    onClick={() => onNavigate('review')}
                    className="text-xs font-medium text-blue-700 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/30 rounded cursor-pointer"
                  >
                    Open Correction Queue
                  </button>
                </div>
              </div>
            </div>
          </section>

          {/* 5 Quality Dimensions + Priority Findings */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            <section className="lg:col-span-5 ds-card overflow-hidden">
              <div className="ds-card-header flex items-center justify-between gap-3">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900">Quality Dimensions</h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Calculated deterministically from profiling & detection results
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => onNavigate('analysis')}
                  className="text-xs font-medium text-blue-700 hover:underline whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/30 rounded cursor-pointer"
                >
                  View Formula
                </button>
              </div>

              <div className="p-5 space-y-3.5">
                {[
                  {
                    label: 'Completeness',
                    weight: '25%',
                    assessment: workspace.scorecard.dimensionAssessments.completeness,
                  },
                  {
                    label: 'Validity',
                    weight: '25%',
                    assessment: workspace.scorecard.dimensionAssessments.validity,
                  },
                  {
                    label: 'Consistency',
                    weight: '20%',
                    assessment: workspace.scorecard.dimensionAssessments.consistency,
                  },
                  {
                    label: 'Uniqueness',
                    weight: '15%',
                    assessment: workspace.scorecard.dimensionAssessments.uniqueness,
                  },
                  {
                    label: 'Anomaly Stability',
                    weight: '15%',
                    assessment: workspace.scorecard.dimensionAssessments.anomalyStability,
                  },
                ].map((dim) => {
                  const scoreVal = dim.assessment?.score;
                  const statusLabel =
                    dim.assessment?.status === 'not_applicable'
                      ? 'Not Applicable'
                      : dim.assessment?.status === 'insufficient_evidence'
                        ? 'Insufficient Evidence'
                        : null;
                  return (
                    <div key={dim.label}>
                      <div className="flex items-center justify-between text-xs mb-1">
                        <span className="font-medium text-slate-700">
                          {dim.label}{' '}
                          <span className="text-slate-400 font-mono-tabular">({dim.weight})</span>
                        </span>
                        {scoreVal !== null && scoreVal !== undefined ? (
                          <span className="font-mono-tabular font-semibold text-slate-900">
                            {scoreVal.toFixed(1)}%
                          </span>
                        ) : (
                          <span className="text-[11px] font-medium text-amber-700">
                            {statusLabel}
                          </span>
                        )}
                      </div>
                      <div className="h-2 bg-slate-100 rounded-sm overflow-hidden">
                        {scoreVal !== null && scoreVal !== undefined ? (
                          <div
                            className={`h-full transition-all duration-300 ${
                              scoreVal >= 90
                                ? 'bg-emerald-600'
                                : scoreVal >= 75
                                  ? 'bg-amber-500'
                                  : 'bg-red-600'
                            }`}
                            style={{ width: `${Math.max(2, scoreVal)}%` }}
                          />
                        ) : (
                          <div className="h-full bg-slate-200/70 w-full" />
                        )}
                      </div>
                      {scoreVal === null && dim.assessment?.reason && (
                        <div className="text-[11px] text-slate-500 mt-1 leading-snug">
                          {dim.assessment.reason}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>

            <section className="lg:col-span-7 ds-card overflow-hidden">
              <div className="ds-card-header flex items-center justify-between gap-3">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900">
                    Priority Findings for Investigation
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Select any finding to inspect related records and run root-cause analysis
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => onNavigate('investigation')}
                  className="text-xs font-medium text-blue-700 hover:underline whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/30 rounded cursor-pointer"
                >
                  All Findings ({workspace.issues.length})
                </button>
              </div>

              {topFindings.length === 0 ? (
                <div className="p-8 text-center text-xs text-slate-500">
                  No data quality issues or statistical anomalies detected in this dataset.
                </div>
              ) : (
                <div className="divide-y divide-slate-100">
                  {topFindings.map((issue) => (
                    <button
                      key={issue.id}
                      type="button"
                      onClick={() => {
                        onSelectIssue(issue.id);
                        onNavigate('investigation');
                      }}
                      className="w-full text-left px-5 py-3 hover:bg-slate-50 transition-colors flex items-center justify-between gap-4 cursor-pointer focus-visible:outline-none focus-visible:bg-blue-50/50"
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 mb-0.5">
                          <span className="font-mono-tabular font-semibold text-slate-700">
                            {issue.issueCode}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>{CATEGORY_LABELS[issue.category] || issue.category}</span>
                          <span aria-hidden="true">·</span>
                          <NatureText nature={issue.nature} />
                        </div>
                        <div className="text-sm font-medium text-slate-900 truncate">{issue.title}</div>
                      </div>
                      <div className="flex items-center gap-3.5 shrink-0">
                        <IssueResolutionText metrics={workspace.scorecard.issueResolutions[issue.id]} />
                        <span className="text-xs text-slate-500 font-mono-tabular whitespace-nowrap">
                          {issue.affectedRowCount} row(s)
                        </span>
                        <SeverityText severity={issue.severity} />
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </section>
          </div>
        </>
      ) : (
        <section className="ds-card p-10 text-center">
          <Database className="w-8 h-8 text-slate-400 mx-auto mb-3" />
          <h3 className="text-base font-semibold text-slate-900">No Active Dataset Selected</h3>
          <p className="text-sm text-slate-500 max-w-md mx-auto mt-1 mb-4">
            Choose one of the 3 bundled business scenarios above or upload your own CSV file to start profiling and context-aware investigation.
          </p>
        </section>
      )}

      {/* Dataset History Table */}
      <section className="ds-card overflow-hidden">
        <div className="ds-card-header flex items-center justify-between">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">Dataset Analysis History</h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Recent audits stored in your Demo session and Cloud Firestore workspace
            </p>
          </div>
        </div>
        {history.length === 0 ? (
          <div className="p-8 text-xs text-slate-500 text-center">
            Your analyzed datasets will appear here automatically.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="px-5 py-2.5 font-semibold">Dataset</th>
                  <th className="px-4 py-2.5 font-semibold">Source</th>
                  <th className="px-4 py-2.5 font-semibold text-right">Rows</th>
                  <th className="px-4 py-2.5 font-semibold text-right">Quality Score</th>
                  <th className="px-4 py-2.5 font-semibold text-right">Issues</th>
                  <th className="px-4 py-2.5 font-semibold text-right">Approved Fixes</th>
                  <th className="px-5 py-2.5 font-semibold text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {history.map((item) => (
                  <tr key={`${item.source}_${item.id}`} className="hover:bg-slate-50 transition-colors">
                    <td className="px-5 py-2.5">
                      <div className="font-medium text-slate-900">{item.name}</div>
                      <div className="text-[11px] text-slate-500">
                        {item.referenceName
                          ? `Joined with ${item.referenceName} (${item.joinKey})`
                          : 'Single table'}
                      </div>
                    </td>
                    <td className="px-4 py-2.5 text-slate-600 whitespace-nowrap">
                      {item.source === 'cloud' ? 'Cloud Firestore' : 'Demo Session'}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono-tabular text-slate-700">
                      {item.rowCount.toLocaleString()}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono-tabular font-semibold text-slate-900">
                      {item.overallScore.toFixed(1)}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono-tabular text-slate-700">
                      {item.issueCount}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono-tabular text-emerald-700">
                      {item.resolvedCount}
                    </td>
                    <td className="px-5 py-2.5 text-right whitespace-nowrap">
                      {item.source === 'local' && (
                        <button
                          type="button"
                          onClick={() => onSelectLocalDataset(item.id)}
                          className="text-blue-700 font-medium hover:underline mr-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/30 rounded cursor-pointer"
                        >
                          Open
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => onDeleteHistory(item)}
                        className="text-slate-400 hover:text-red-600 p-1 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600/30 cursor-pointer"
                        aria-label={`Remove ${item.name}`}
                      >
                        <Trash2 className="w-3.5 h-3.5 inline" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
