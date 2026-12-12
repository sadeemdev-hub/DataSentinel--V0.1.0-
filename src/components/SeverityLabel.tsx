import { AlertCircle, AlertTriangle, CheckCircle2, Info, ShieldAlert } from 'lucide-react';
import type {
  CorrectionDisposition,
  IssueNature,
  IssueResolutionMetrics,
  IssueSeverity,
  ReviewStatus,
} from '../types/datasentinel';

export function SeverityText({ severity }: { severity: IssueSeverity }) {
  if (severity === 'critical') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-red-700 whitespace-nowrap">
        <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
        Critical
      </span>
    );
  }
  if (severity === 'high') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-700 whitespace-nowrap">
        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
        High
      </span>
    );
  }
  if (severity === 'medium') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 whitespace-nowrap">
        <AlertCircle className="w-3.5 h-3.5 shrink-0 text-amber-600" />
        Medium
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 whitespace-nowrap">
      <Info className="w-3.5 h-3.5 shrink-0 text-slate-500" />
      Low
    </span>
  );
}

export function NatureText({ nature }: { nature: IssueNature }) {
  if (nature === 'verified_failure') {
    return (
      <span className="text-xs font-medium text-red-700 whitespace-nowrap">
        Verified Failure
      </span>
    );
  }
  return (
    <span className="text-xs font-medium text-amber-700 whitespace-nowrap">
      Statistical Anomaly
    </span>
  );
}

export function ReviewStatusText({ status }: { status: ReviewStatus }) {
  if (status === 'approved') {
    return (
      <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 whitespace-nowrap">
        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
        Approved
      </span>
    );
  }
  if (status === 'rejected') {
    return (
      <span className="inline-flex items-center gap-1 text-xs font-semibold text-red-700 whitespace-nowrap">
        <AlertCircle className="w-3.5 h-3.5 shrink-0" />
        Rejected
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 text-xs font-medium text-amber-700 whitespace-nowrap">
      <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
      Pending Review
    </span>
  );
}

export function CorrectionDispositionText({
  disposition,
}: {
  disposition: CorrectionDisposition;
}) {
  if (disposition === 'approved_fix') {
    return (
      <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 whitespace-nowrap">
        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
        Approved Fix
      </span>
    );
  }
  if (disposition === 'manually_verified') {
    return (
      <span className="inline-flex items-center gap-1 text-xs font-semibold text-blue-700 whitespace-nowrap">
        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
        Manually Verified
      </span>
    );
  }
  if (disposition === 'rejected') {
    return (
      <span className="inline-flex items-center gap-1 text-xs font-semibold text-red-700 whitespace-nowrap">
        <AlertCircle className="w-3.5 h-3.5 shrink-0" />
        Rejected
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 text-xs font-medium text-amber-700 whitespace-nowrap">
      <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
      Pending Review
    </span>
  );
}

export function IssueResolutionText({
  metrics,
}: {
  metrics?: IssueResolutionMetrics;
}) {
  if (!metrics) return null;
  const state = metrics.resolutionState;
  if (state === 'resolved') {
    return <span className="text-[11px] font-semibold text-emerald-700 whitespace-nowrap">Resolved</span>;
  }
  if (state === 'partially_resolved') {
    const fixed = Math.max(0, metrics.originalAffectedRowCount - metrics.remainingAffectedRowCount);
    return (
      <span className="text-[11px] font-semibold text-blue-700 whitespace-nowrap">
        Partial ({fixed}/{metrics.originalAffectedRowCount} fixed)
      </span>
    );
  }
  if (state === 'manually_verified') {
    return <span className="text-[11px] font-semibold text-slate-700 whitespace-nowrap">Manually Verified</span>;
  }
  if (state === 'rejected') {
    return <span className="text-[11px] font-semibold text-red-700 whitespace-nowrap">Fixes Rejected</span>;
  }
  if (state === 'dismissed') {
    return <span className="text-[11px] font-medium text-slate-500 whitespace-nowrap">Dismissed</span>;
  }
  return null;
}

export const CATEGORY_LABELS: Record<string, string> = {
  missing_values: 'Missing Values',
  duplicate_records: 'Duplicate Records',
  invalid_formats: 'Invalid Formats',
  out_of_range: 'Out of Range',
  inconsistent_categories: 'Category Drift',
  cross_column_contradiction: 'Cross-Column Contradiction',
  suspicious_relationship: 'Suspicious Relationship',
  statistical_anomaly: 'Statistical Anomaly',
  pattern_shift: 'Pattern Shift',
};
