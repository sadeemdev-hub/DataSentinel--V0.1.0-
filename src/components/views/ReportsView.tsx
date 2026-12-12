import { useState } from 'react';
import { Download, FileText, Loader2, Printer, Sparkles } from 'lucide-react';
import { serializeTableToCsv } from '../../engine/csvParser';
import { buildPatchedRows, getCorrectionDisposition } from '../../engine/transformer';
import type { DatasetWorkspace } from '../../types/datasentinel';
import { CATEGORY_LABELS, IssueResolutionText, SeverityText } from '../SeverityLabel';

interface ReportsViewProps {
  workspace: DatasetWorkspace;
  onSaveExecutiveSummary: (summary: {
    executiveSummary: string;
    keyRiskPattern: string;
    readinessAssessment: string;
  }) => void;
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

export function ReportsView({ workspace, onSaveExecutiveSummary }: ReportsViewProps) {
  const [generatingSummary, setGeneratingSummary] = useState(false);
  const [summaryError, setSummaryError] = useState('');

  const { scorecard, issues, corrections } = workspace;
  const approvedFixes = corrections.filter((c) => getCorrectionDisposition(c) === 'approved_fix');
  const manuallyVerified = corrections.filter((c) => getCorrectionDisposition(c) === 'manually_verified');
  const rejected = corrections.filter((c) => getCorrectionDisposition(c) === 'rejected');
  const pending = corrections.filter((c) => getCorrectionDisposition(c) === 'pending');
  const unresolvedIssues = issues.filter((i) => {
    const res = scorecard.issueResolutions[i.id];
    if (res) {
      return res.resolutionState !== 'resolved' && res.resolutionState !== 'dismissed';
    }
    return i.status === 'open' || i.status === 'investigated';
  });
  const anomalies = issues.filter((i) => i.nature === 'statistical_anomaly');

  const formatDimReport = (key: keyof typeof scorecard.dimensions): string => {
    const assessment = scorecard.dimensionAssessments[key];
    if (assessment.score !== null) return `${assessment.score.toFixed(1)}%`;
    return assessment.status === 'not_applicable' ? 'Not Applicable' : 'Insufficient Evidence';
  };

  const severityCounts = [
    { label: 'Critical', count: issues.filter((i) => i.severity === 'critical').length, color: '#DC2626' },
    { label: 'High', count: issues.filter((i) => i.severity === 'high').length, color: '#D97706' },
    { label: 'Medium', count: issues.filter((i) => i.severity === 'medium').length, color: '#2563EB' },
    { label: 'Low', count: issues.filter((i) => i.severity === 'low').length, color: '#64748B' },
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
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error || 'Failed to generate executive summary.');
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
        const stateTag = res ? ` · ${res.resolutionState} (${res.remainingAffectedRowCount}/${res.originalAffectedRowCount} remaining)` : '';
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
    <div className="space-y-6">
      {/* Export Toolbar */}
      <section className="bg-white border border-slate-200 rounded-lg p-5 flex flex-wrap items-center justify-between gap-4 no-print">
        <div>
          <h2 className="text-base font-semibold text-slate-900">
            Data Quality Audit Report & Exports
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Download the cleaned CSV (applying {approvedFixes.length} concrete approved cell patch(es); verified export score{' '}
            <strong className="text-emerald-700 font-mono-tabular">{scorecard.verifiedScore.toFixed(1)}</strong>) or export the full audit report.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={handleExportCleanedCsv}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800 whitespace-nowrap cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            Export Cleaned CSV
          </button>
          <button
            type="button"
            onClick={handleExportMarkdown}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 whitespace-nowrap cursor-pointer"
          >
            <FileText className="w-3.5 h-3.5" />
            Markdown
          </button>
          <button
            type="button"
            onClick={handleExportJsonReport}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 whitespace-nowrap cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            JSON
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 whitespace-nowrap cursor-pointer"
          >
            <Printer className="w-3.5 h-3.5" />
            Print
          </button>
        </div>
      </section>

      {/* Executive Summary & Readiness */}
      <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-200">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              Dataset Overview & Executive Readiness
            </h3>
            <div className="text-xs text-slate-500 mt-0.5 font-mono-tabular">
              {workspace.name} · {workspace.primaryTable.rows.length} rows · {workspace.primaryTable.headers.length} columns · Current {scorecard.overallScore.toFixed(1)} ({scorecard.band}) · Projected {scorecard.projectedScore.toFixed(1)} · Verified Export {scorecard.verifiedScore.toFixed(1)}
              {scorecard.assessedWeightRatio < 1
                ? ` · Assessed weights ${Math.round(scorecard.assessedWeightRatio * 100)}%`
                : ''}
            </div>
          </div>

          <button
            type="button"
            disabled={generatingSummary}
            onClick={() => void handleGenerateSummary()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded-md hover:bg-blue-100 disabled:opacity-50 whitespace-nowrap cursor-pointer no-print"
          >
            {generatingSummary ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
            {workspace.executiveSummary ? 'Refresh AI Summary' : 'Generate AI Summary'}
          </button>
        </div>

        {summaryError && (
          <div className="p-3 bg-red-50 border border-red-200 rounded text-xs text-red-700">
            {summaryError}
          </div>
        )}

        {workspace.executiveSummary ? (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
            <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-md">
              <div className="font-semibold text-slate-900 mb-1">Executive Summary</div>
              <p className="text-slate-700 leading-relaxed">{workspace.executiveSummary.executiveSummary}</p>
            </div>
            <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-md">
              <div className="font-semibold text-slate-900 mb-1">Systemic Risk Pattern</div>
              <p className="text-slate-700 leading-relaxed">{workspace.executiveSummary.keyRiskPattern}</p>
            </div>
            <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-md">
              <div className="font-semibold text-slate-900 mb-1">Downstream Readiness</div>
              <p className="text-slate-700 leading-relaxed">{workspace.executiveSummary.readinessAssessment}</p>
            </div>
          </div>
        ) : (
          <p className="text-xs text-slate-600 leading-relaxed">
            Deterministic audit identified <strong>{issues.length}</strong> total findings ({anomalies.length} statistical anomalies), with{' '}
            <strong>{approvedFixes.length}</strong> approved cell fixes, <strong>{manuallyVerified.length}</strong> manually verified checks,{' '}
            <strong>{rejected.length}</strong> rejected proposals, and{' '}
            <strong>{unresolvedIssues.length}</strong> unresolved or partially resolved issues remaining. Click <strong>Generate AI Summary</strong> for a Gemini-synthesized narrative briefing.
          </p>
        )}
      </section>

      {/* Severity & Category Charts */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="bg-white border border-slate-200 rounded-lg p-5">
          <h3 className="text-sm font-semibold text-slate-900 mb-4">Issues by Severity</h3>
          <div className="space-y-3">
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

        <section className="bg-white border border-slate-200 rounded-lg p-5">
          <h3 className="text-sm font-semibold text-slate-900 mb-4">Issues by Detection Category</h3>
          {categoryCounts.length === 0 ? (
            <p className="text-xs text-slate-500">No issues detected across categories.</p>
          ) : (
            <div className="space-y-3">
              {categoryCounts.map(([cat, count]) => (
                <div key={cat} className="text-xs">
                  <div className="flex items-center justify-between mb-1">
                    <span className="font-medium text-slate-700">{CATEGORY_LABELS[cat] || cat}</span>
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
        </section>
      </div>

      {/* AI Investigation Summaries & Human Review Ledger */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="bg-white border border-slate-200 rounded-lg p-5">
          <h3 className="text-sm font-semibold text-slate-900 mb-3">
            AI Investigation Summaries ({Object.keys(workspace.investigations).length})
          </h3>
          {Object.keys(workspace.investigations).length === 0 ? (
            <p className="text-xs text-slate-500">
              No AI investigations executed yet. Run investigations on findings in the Issue Investigation tab.
            </p>
          ) : (
            <div className="divide-y divide-slate-100">
              {Object.values(workspace.investigations).map((inv) => {
                const iss = issues.find((i) => i.id === inv.issueId);
                return (
                  <div key={inv.issueId} className="py-3 text-xs space-y-1">
                    <div className="font-semibold text-slate-900">
                      {iss?.issueCode}: {iss?.title}
                    </div>
                    <p className="text-slate-700 leading-relaxed">{inv.whatHappened}</p>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <section className="bg-white border border-slate-200 rounded-lg p-5">
          <h3 className="text-sm font-semibold text-slate-900 mb-3">
            Remaining Unresolved Problems ({unresolvedIssues.length})
          </h3>
          {unresolvedIssues.length === 0 ? (
            <p className="text-xs text-slate-500">All detected issues have been resolved or dismissed.</p>
          ) : (
            <div className="divide-y divide-slate-100">
              {unresolvedIssues.slice(0, 8).map((iss) => (
                <div key={iss.id} className="py-2.5 flex items-center justify-between gap-3 text-xs">
                  <div className="min-w-0">
                    <div className="font-medium text-slate-900 truncate">
                      <span className="font-mono-tabular text-slate-600 mr-1.5">{iss.issueCode}</span>
                      {iss.title}
                    </div>
                    <div className="text-slate-500 truncate">{iss.evidenceSummary}</div>
                  </div>
                  <div className="flex items-center gap-2.5 shrink-0">
                    <IssueResolutionText metrics={scorecard.issueResolutions[iss.id]} />
                    <SeverityText severity={iss.severity} />
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
