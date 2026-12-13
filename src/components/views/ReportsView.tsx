import { useState } from 'react';
import { Download, FileText, Loader2, Printer, Sparkles } from 'lucide-react';
import { serializeTableToCsv } from '../../engine/csvParser';
import { isIssueUnresolved } from '../../engine/detector';
import { buildPatchedRows, getCorrectionDisposition } from '../../engine/transformer';
import type { DatasetWorkspace, WorkspacePage } from '../../types/datasentinel';
import { CATEGORY_LABELS, IssueResolutionText, SeverityText } from '../SeverityLabel';

interface ReportsViewProps {
  workspace: DatasetWorkspace;
  onSaveExecutiveSummary: (summary: {
    executiveSummary: string;
    keyRiskPattern: string;
    readinessAssessment: string;
  }) => void;
  onNavigate?: (page: WorkspacePage) => void;
}

function triggerDownload(content: string, fileName: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export function ReportsView({
  workspace,
  onSaveExecutiveSummary,
  onNavigate,
}: ReportsViewProps) {
  const [generatingSummary, setGeneratingSummary] = useState(false);
  const [summaryError, setSummaryError] = useState('');

  const { scorecard, issues, corrections } = workspace;
  const approvedFixes = corrections.filter((c) => getCorrectionDisposition(c) === 'approved_fix');
  const manuallyVerified = corrections.filter(
    (c) => getCorrectionDisposition(c) === 'manually_verified'
  );
  const rejected = corrections.filter((c) => getCorrectionDisposition(c) === 'rejected');
  const pending = corrections.filter((c) => getCorrectionDisposition(c) === 'pending');
  const unresolvedIssues = issues.filter((i) => isIssueUnresolved(i, scorecard, corrections));
  const anomalies = issues.filter((i) => i.nature === 'statistical_anomaly');

  const formatDimReport = (key: keyof typeof scorecard.dimensions): string => {
    const assessment = scorecard.dimensionAssessments[key];
    if (assessment.score !== null) return `${assessment.score.toFixed(1)}%`;
    return assessment.status === 'not_applicable' ? 'Not Applicable' : 'Insufficient Evidence';
  };

  const severityCounts = [
    {
      label: 'Critical',
      count: issues.filter((i) => i.severity === 'critical').length,
      color: '#DC2626',
    },
    {
      label: 'High',
      count: issues.filter((i) => i.severity === 'high').length,
      color: '#D97706',
    },
    {
      label: 'Medium',
      count: issues.filter((i) => i.severity === 'medium').length,
      color: '#2563EB',
    },
    {
      label: 'Low',
      count: issues.filter((i) => i.severity === 'low').length,
      color: '#64748B',
    },
  ];

  const categoryMap = new Map<string, number>();
  for (const issue of issues) {
    categoryMap.set(issue.category, (categoryMap.get(issue.category) || 0) + 1);
  }
  const categoryCounts = Array.from(categoryMap.entries()).sort((a, b) => b[1] - a[1]);

  const handleGenerateSummary = async () => {
    setGeneratingSummary(true);
    setSummaryError('');
    try {
      const response = await fetch('/api/report-summary', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          datasetName: workspace.name,
          referenceName: workspace.referenceTable?.fileName,
          rowCount: workspace.primaryTable.rows.length,
          columnCount: workspace.primaryTable.headers.length,
          overallScore: scorecard.overallScore,
          projectedScore: scorecard.projectedScore,
          verifiedScore: scorecard.verifiedScore,
          assessedWeightRatio: scorecard.assessedWeightRatio,
          dimensions: {
            completeness: formatDimReport('completeness'),
            validity: formatDimReport('validity'),
            uniqueness: formatDimReport('uniqueness'),
            consistency: formatDimReport('consistency'),
            anomalyStability: formatDimReport('anomalyStability'),
          },
          topIssues: issues.slice(0, 8).map((i) => ({
            issueCode: i.issueCode,
            title: i.title,
            category: i.category,
            nature: i.nature,
            severity: i.severity,
            affectedRowCount: i.affectedRowCount,
            remainingAffectedRowCount:
              scorecard.issueResolutions[i.id]?.remainingAffectedRowCount ?? i.affectedRowCount,
            evidenceSummary: i.evidenceSummary,
          })),
          correctionCounts: {
            approvedFixes: approvedFixes.length,
            manuallyVerified: manuallyVerified.length,
            rejected: rejected.length,
            pending: pending.length,
          },
        }),
      });
      const rawBody = await response.text();
      const contentType = response.headers.get('content-type') || '';
      let data: {
        error?: string;
        summary?: {
          executiveSummary: string;
          keyRiskPattern: string;
          readinessAssessment: string;
        };
      } = {};
      try {
        data = JSON.parse(rawBody);
      } catch {
        const isHtml = contentType.includes('text/html') || rawBody.trimStart().startsWith('<');
        throw new Error(
          isHtml
            ? `Summary API returned HTML instead of JSON (HTTP ${response.status}).`
            : `Summary API returned an invalid response (HTTP ${response.status}).`
        );
      }
      if (!response.ok || !data.summary?.executiveSummary) {
        throw new Error(
          data.error || `Failed to generate executive summary (HTTP ${response.status}).`
        );
      }
      onSaveExecutiveSummary(data.summary);
    } catch (err) {
      setSummaryError(err instanceof Error ? err.message : 'Unable to generate summary.');
    } finally {
      setGeneratingSummary(false);
    }
  };

  const handleExportCleanedCsv = () => {
    const { rows } = buildPatchedRows(workspace.primaryTable, workspace.corrections);
    const csv = serializeTableToCsv(workspace.primaryTable.headers, rows);
    const baseName = workspace.primaryTable.fileName.replace(/\.csv$/i, '');
    triggerDownload(csv, `${baseName}_cleaned.csv`, 'text/csv;charset=utf-8;');
  };

  const handleExportJsonReport = () => {
    const reportPayload = {
      generatedAt: new Date().toISOString(),
      dataset: workspace.name,
      primaryFile: workspace.primaryTable.fileName,
      referenceFile: workspace.referenceTable?.fileName || null,
      joinKey: workspace.joinKey || null,
      rowCount: workspace.primaryTable.rows.length,
      columnCount: workspace.primaryTable.headers.length,
      scorecard,
      executiveSummary: workspace.executiveSummary || null,
      issues,
      investigations: Object.values(workspace.investigations),
      corrections: {
        approvedFixes,
        manuallyVerified,
        rejected,
        pending,
      },
    };
    const baseName = workspace.primaryTable.fileName.replace(/\.csv$/i, '');
    triggerDownload(
      JSON.stringify(reportPayload, null, 2),
      `${baseName}_quality_report.json`,
      'application/json'
    );
  };

  const handleExportMarkdown = () => {
    const coverageNote =
      scorecard.assessedWeightRatio < 1
        ? ` | Assessed Weight Coverage: ${Math.round(scorecard.assessedWeightRatio * 100)}%`
        : '';
    const lines: string[] = [
      `# DataSentinel Quality Audit Report — ${workspace.name}`,
      `Generated: ${new Date().toISOString()}`,
      `Rows: ${workspace.primaryTable.rows.length} | Columns: ${workspace.primaryTable.headers.length}`,
      `Current Score: ${scorecard.overallScore.toFixed(1)} / 100 (${scorecard.band}) | Projected: ${scorecard.projectedScore.toFixed(1)} | Verified Export: ${scorecard.verifiedScore.toFixed(1)}${coverageNote}`,
      '',
      '## Quality Dimensions',
      `- Completeness: ${formatDimReport('completeness')}`,
      `- Validity: ${formatDimReport('validity')}`,
      `- Uniqueness: ${formatDimReport('uniqueness')}`,
      `- Consistency: ${formatDimReport('consistency')}`,
      `- Anomaly Stability: ${formatDimReport('anomalyStability')}`,
      '',
      '## Findings & Anomalies',
      ...issues.map((i) => {
        const res = scorecard.issueResolutions[i.id];
        const stateTag = res
          ? ` · ${res.resolutionState} (${res.remainingAffectedRowCount}/${res.originalAffectedRowCount} remaining)`
          : '';
        return `- **${i.issueCode}** [${i.severity.toUpperCase()} · ${i.nature}${stateTag}] ${i.title} — ${i.evidenceSummary}`;
      }),
      '',
      '## Human Review Audit',
      `- Approved Cell Fixes: ${approvedFixes.length}`,
      `- Manually Verified Checks: ${manuallyVerified.length}`,
      `- Rejected Proposals: ${rejected.length}`,
      `- Pending Review: ${pending.length}`,
    ];
    const baseName = workspace.primaryTable.fileName.replace(/\.csv$/i, '');
    triggerDownload(lines.join('\n'), `${baseName}_quality_report.md`, 'text/markdown;charset=utf-8;');
  };

  const maxSev = Math.max(1, ...severityCounts.map((s) => s.count));
  const maxCat = Math.max(1, ...categoryCounts.map((c) => c[1]));

  return (
    <div className="space-y-5">
      {/* Export Toolbar */}
      <section className="ds-card p-5 flex flex-wrap items-center justify-between gap-4 no-print">
        <div>
          <h2 className="text-base font-semibold text-slate-900">
            Data Quality Audit Report & Exports
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Download the cleaned CSV (applying{' '}
            <span className="font-mono-tabular">{approvedFixes.length}</span> concrete approved cell
            patch(es); verified export score{' '}
            <strong className="text-emerald-700 font-mono-tabular">
              {scorecard.verifiedScore.toFixed(1)}
            </strong>
            ) or export the full audit report.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={handleExportCleanedCsv}
            className="ds-btn-primary"
          >
            <Download className="w-3.5 h-3.5" />
            Export Cleaned CSV
          </button>
          <button
            type="button"
            onClick={handleExportMarkdown}
            className="ds-btn-secondary"
          >
            <FileText className="w-3.5 h-3.5" />
            Markdown
          </button>
          <button
            type="button"
            onClick={handleExportJsonReport}
            className="ds-btn-secondary"
          >
            <Download className="w-3.5 h-3.5" />
            JSON
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="ds-btn-secondary"
          >
            <Printer className="w-3.5 h-3.5" />
            Print
          </button>
        </div>
      </section>

      {/* Executive Summary & Readiness */}
      <section className="ds-card overflow-hidden">
        <div className="ds-card-header flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              Dataset Overview & Executive Readiness
            </h3>
            <div className="text-xs text-slate-500 mt-0.5 font-mono-tabular">
              {workspace.name} · {workspace.primaryTable.rows.length} rows ·{' '}
              {workspace.primaryTable.headers.length} columns · Current{' '}
              {scorecard.overallScore.toFixed(1)} ({scorecard.band}) · Projected{' '}
              {scorecard.projectedScore.toFixed(1)} · Verified Export{' '}
              {scorecard.verifiedScore.toFixed(1)}
              {scorecard.assessedWeightRatio < 1
                ? ` · Assessed weights ${Math.round(scorecard.assessedWeightRatio * 100)}%`
                : ''}
            </div>
          </div>

          <button
            type="button"
            disabled={generatingSummary}
            onClick={() => void handleGenerateSummary()}
            className="ds-btn-soft no-print"
          >
            {generatingSummary ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Sparkles className="w-3.5 h-3.5" />
            )}
            {workspace.executiveSummary ? 'Refresh AI Summary' : 'Generate AI Summary'}
          </button>
        </div>

        <div className="p-5">
          {summaryError && (
            <div
              role="alert"
              className="mb-4 p-3 bg-red-50 border border-red-200 rounded-md text-xs text-red-700"
            >
              {summaryError}
            </div>
          )}

          {workspace.executiveSummary ? (
            <div className="grid grid-cols-1 md:grid-cols-3 divide-y md:divide-y-0 md:divide-x divide-slate-200 text-xs">
              <div className="pb-4 md:pb-0 md:pr-5">
                <div className="font-semibold text-slate-900 mb-1.5">Executive Summary</div>
                <p className="text-slate-700 leading-relaxed">
                  {workspace.executiveSummary.executiveSummary}
                </p>
              </div>
              <div className="py-4 md:py-0 md:px-5">
                <div className="font-semibold text-slate-900 mb-1.5">Systemic Risk Pattern</div>
                <p className="text-slate-700 leading-relaxed">
                  {workspace.executiveSummary.keyRiskPattern}
                </p>
              </div>
              <div className="pt-4 md:pt-0 md:pl-5">
                <div className="font-semibold text-slate-900 mb-1.5">Downstream Readiness</div>
                <p className="text-slate-700 leading-relaxed">
                  {workspace.executiveSummary.readinessAssessment}
                </p>
              </div>
            </div>
          ) : (
            <p className="text-xs text-slate-600 leading-relaxed">
              Deterministic audit identified{' '}
              <strong className="font-mono-tabular">{issues.length}</strong> total findings (
              <span className="font-mono-tabular">{anomalies.length}</span> statistical anomalies),
              with <strong className="font-mono-tabular">{approvedFixes.length}</strong> approved cell
              fixes, <strong className="font-mono-tabular">{manuallyVerified.length}</strong> manually
              verified checks, <strong className="font-mono-tabular">{rejected.length}</strong>{' '}
              rejected proposals, and{' '}
              <strong className="font-mono-tabular">{unresolvedIssues.length}</strong> unresolved or
              partially resolved issues remaining. Select <strong>Generate AI Summary</strong> for a
              synthesized narrative briefing.
            </p>
          )}
        </div>
      </section>

      {/* Severity & Category Charts */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <section className="ds-card overflow-hidden">
          <div className="ds-card-header">
            <h3 className="text-sm font-semibold text-slate-900">Issues by Severity</h3>
          </div>
          <div className="p-5 space-y-3.5">
            {severityCounts.map((item) => (
              <div key={item.label} className="text-xs">
                <div className="flex items-center justify-between mb-1">
                  <span className="font-medium text-slate-700">{item.label}</span>
                  <span className="font-mono-tabular font-semibold text-slate-900">{item.count}</span>
                </div>
                <div className="h-2.5 bg-slate-100 rounded-sm overflow-hidden">
                  <div
                    className="h-full"
                    style={{
                      width: `${item.count === 0 ? 0 : Math.max(4, (item.count / maxSev) * 100)}%`,
                      backgroundColor: item.color,
                    }}
                  />
                </div>
              </div>
            ))}
          </div>
        </section>

        <section className="ds-card overflow-hidden">
          <div className="ds-card-header">
            <h3 className="text-sm font-semibold text-slate-900">Issues by Detection Category</h3>
          </div>
          <div className="p-5">
            {categoryCounts.length === 0 ? (
              <p className="text-xs text-slate-500">No issues detected across categories.</p>
            ) : (
              <div className="space-y-3.5">
                {categoryCounts.map(([cat, count]) => (
                  <div key={cat} className="text-xs">
                    <div className="flex items-center justify-between mb-1">
                      <span className="font-medium text-slate-700">
                        {CATEGORY_LABELS[cat] || cat}
                      </span>
                      <span className="font-mono-tabular font-semibold text-slate-900">{count}</span>
                    </div>
                    <div className="h-2.5 bg-slate-100 rounded-sm overflow-hidden">
                      <div
                        className="h-full bg-blue-700"
                        style={{ width: `${Math.max(4, (count / maxCat) * 100)}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      </div>

      {/* AI Investigation Summaries & Remaining Unresolved Problems */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <section className="ds-card overflow-hidden">
          <div className="ds-card-header flex items-center justify-between gap-3">
            <h3 className="text-sm font-semibold text-slate-900">
              AI Investigation Summaries{' '}
              <span className="font-mono-tabular text-slate-500">
                ({Object.keys(workspace.investigations).length})
              </span>
            </h3>
            {Object.keys(workspace.investigations).length === 0 && onNavigate && (
              <button
                type="button"
                onClick={() => onNavigate('investigation')}
                className="text-xs font-medium text-blue-700 hover:underline whitespace-nowrap shrink-0 cursor-pointer no-print"
              >
                Open Investigation
              </button>
            )}
          </div>
          <div className="p-5">
            {Object.keys(workspace.investigations).length === 0 ? (
              <p className="text-xs text-slate-500">
                No AI investigations executed yet. Run investigations on findings in the Issue Investigation tab.
              </p>
            ) : (
              <div className="divide-y divide-slate-100 -my-3">
                {Object.values(workspace.investigations).map((inv) => {
                  const iss = issues.find((i) => i.id === inv.issueId);
                  return (
                    <div key={inv.issueId} className="py-3 text-xs space-y-1">
                      <div className="font-semibold text-slate-900">
                        <span className="font-mono-tabular text-slate-600 mr-1.5">
                          {iss?.issueCode}:
                        </span>
                        {iss?.title}
                      </div>
                      <p className="text-slate-700 leading-relaxed">{inv.whatHappened}</p>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </section>

        <section className="ds-card overflow-hidden">
          <div className="ds-card-header">
            <h3 className="text-sm font-semibold text-slate-900">
              Remaining Unresolved Problems{' '}
              <span className="font-mono-tabular text-slate-500">({unresolvedIssues.length})</span>
            </h3>
          </div>
          <div className="p-5">
            {unresolvedIssues.length === 0 ? (
              <p className="text-xs text-slate-500">
                All detected issues have been resolved or dismissed.
              </p>
            ) : (
              <div className="divide-y divide-slate-100 max-h-[420px] overflow-y-auto -my-2.5">
                {unresolvedIssues.map((iss) => (
                  <div key={iss.id} className="py-2.5 flex items-center justify-between gap-3 text-xs">
                    <div className="min-w-0">
                      <div className="font-medium text-slate-900 truncate">
                        <span className="font-mono-tabular text-slate-600 mr-1.5">
                          {iss.issueCode}
                        </span>
                        {iss.title}
                      </div>
                      <div className="text-slate-500 truncate mt-0.5">{iss.evidenceSummary}</div>
                    </div>
                    <div className="flex items-center gap-3 shrink-0">
                      <IssueResolutionText metrics={scorecard.issueResolutions[iss.id]} />
                      <SeverityText severity={iss.severity} />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
