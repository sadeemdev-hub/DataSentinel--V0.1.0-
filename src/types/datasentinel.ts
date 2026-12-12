export type ColumnType =
  | 'id'
  | 'number'
  | 'currency'
  | 'date'
  | 'email'
  | 'boolean'
  | 'category'
  | 'string';

export type IssueCategory =
  | 'missing_values'
  | 'duplicate_records'
  | 'invalid_formats'
  | 'out_of_range'
  | 'inconsistent_categories'
  | 'cross_column_contradiction'
  | 'suspicious_relationship'
  | 'statistical_anomaly'
  | 'pattern_shift';

export type IssueNature = 'verified_failure' | 'statistical_anomaly';
export type IssueSeverity = 'critical' | 'high' | 'medium' | 'low';
export type IssueStatus = 'open' | 'investigated' | 'resolved' | 'dismissed';
export type ConfidenceLevel = 'high' | 'medium' | 'manual_verification';
export type ReviewStatus = 'pending' | 'approved' | 'rejected';

export interface ParsedTable {
  fileName: string;
  headers: string[];
  rows: Array<Record<string, string>>;
}

export interface ColumnProfile {
  name: string;
  inferredType: ColumnType;
  totalCount: number;
  nonEmptyCount: number;
  missingCount: number;
  completenessPct: number;
  uniqueCount: number;
  uniquenessPct: number;
  min?: number | string;
  max?: number | string;
  mean?: number;
  median?: number;
  stdDev?: number;
  iqrLow?: number;
  iqrHigh?: number;
  topValues: Array<{ value: string; count: number }>;
  formatVariants?: string[];
  dateRange?: { earliest: string; latest: string };
}

export type DimensionStatus = 'assessed' | 'not_applicable' | 'insufficient_evidence';

export type CorrectionDisposition =
  | 'pending'
  | 'approved_fix'
  | 'manually_verified'
  | 'rejected';

export type IssueResolutionState =
  | 'unresolved'
  | 'partially_resolved'
  | 'resolved'
  | 'manually_verified'
  | 'rejected'
  | 'dismissed';

export interface DimensionAssessment {
  score: number | null;
  status: DimensionStatus;
  weight: number;
  applicableChecks: string[];
  reason: string;
}

export interface QualityDimensions {
  completeness: number | null;
  validity: number | null;
  uniqueness: number | null;
  consistency: number | null;
  anomalyStability: number | null;
}

export interface IssueResolutionMetrics {
  issueId: string;
  originalAffectedRowCount: number;
  remainingAffectedRowCount: number;
  approvedFixCount: number;
  manuallyVerifiedCount: number;
  rejectedCount: number;
  pendingCount: number;
  resolutionState: IssueResolutionState;
}

export interface RevalidationSummary {
  patchedCellCount: number;
  manuallyVerifiedCount: number;
  rejectedCount: number;
  resolvedIssueCount: number;
  partiallyResolvedIssueCount: number;
  newlyIntroducedIssueCount: number;
}

export interface QualityScoreBreakdown {
  overallScore: number;
  projectedScore: number;
  verifiedScore: number;
  band: 'Healthy' | 'Needs Review' | 'High Risk';
  assessedWeightRatio: number;
  dimensions: QualityDimensions;
  projectedDimensions: QualityDimensions;
  verifiedDimensions: QualityDimensions;
  dimensionAssessments: Record<keyof QualityDimensions, DimensionAssessment>;
  issueResolutions: Record<string, IssueResolutionMetrics>;
  revalidationSummary: RevalidationSummary;
  formulaInputs: {
    totalCells: number;
    missingCells: number;
    validatableCells: number;
    skippedUnvalidatableCells: number;
    validatableColumns: string[];
    formatAndRangeErrors: number;
    totalRows: number;
    duplicateRows: number;
    consistencyAffectedRows: number;
    statisticalAnomalyRows: number;
  };
}

export interface QualityIssue {
  id: string;
  issueCode: string;
  title: string;
  category: IssueCategory;
  nature: IssueNature;
  severity: IssueSeverity;
  affectedColumn: string;
  affectedRowIndices: number[];
  affectedRowCount: number;
  entityKeyColumn?: string;
  entityKeyValue?: string;
  observedValue: string;
  expectedCondition: string;
  evidenceSummary: string;
  explanation: string;
  status: IssueStatus;
}

export interface AiInvestigationResult {
  issueId: string;
  whatHappened: string;
  whyFlagged: string;
  involvedRecords: string;
  supportingEvidence: string[];
  possibleCauses: string[];
  downstreamConsequences: string[];
  nextChecks: string[];
  factVsHypothesisNote: string;
  generatedAt: string;
}

export interface CorrectionRecommendation {
  id: string;
  issueId: string;
  issueCode: string;
  rowIndex: number;
  columnName: string;
  originalValue: string;
  proposedValue: string;
  reason: string;
  supportingEvidence: string;
  confidence: ConfidenceLevel;
  reviewStatus: ReviewStatus;
  reviewerNote: string;
  source: 'deterministic' | 'ai_investigation';
  updatedAt: string;
}

export interface ContextPacket {
  datasetName: string;
  referenceName?: string;
  joinKey?: string;
  totalRows: number;
  issue: {
    issueCode: string;
    title: string;
    category: IssueCategory;
    nature: IssueNature;
    severity: IssueSeverity;
    affectedColumn: string;
    affectedRowCount: number;
    observedValue: string;
    expectedCondition: string;
    evidenceSummary: string;
    explanation: string;
  };
  columnProfile?: ColumnProfile;
  flaggedRows: Array<{ rowIndex: number; data: Record<string, string> }>;
  siblingHistoryRows: Array<{ rowIndex: number; data: Record<string, string> }>;
  referenceJoinRows: Array<Record<string, string>>;
}

export interface DatasetWorkspace {
  id: string;
  name: string;
  description?: string;
  uploadedAt: string;
  storageMode: 'demo' | 'cloud';
  primaryTable: ParsedTable;
  referenceTable?: ParsedTable;
  joinKey?: string;
  profiles: ColumnProfile[];
  issues: QualityIssue[];
  scorecard: QualityScoreBreakdown;
  investigations: Record<string, AiInvestigationResult>;
  corrections: CorrectionRecommendation[];
  executiveSummary?: {
    executiveSummary: string;
    keyRiskPattern: string;
    readinessAssessment: string;
  };
}

export interface DatasetHistorySummary {
  id: string;
  name: string;
  referenceName?: string;
  joinKey?: string;
  rowCount: number;
  columnCount: number;
  overallScore: number;
  projectedScore?: number;
  verifiedScore?: number;
  assessedWeightRatio?: number;
  completenessScore: number | null;
  validityScore: number | null;
  uniquenessScore: number | null;
  consistencyScore: number | null;
  anomalyScore: number | null;
  issueCount: number;
  criticalCount: number;
  anomalyCount: number;
  resolvedCount: number;
  createdAt: string;
  source: 'cloud' | 'local';
}

export type WorkspacePage =
  | 'overview'
  | 'explorer'
  | 'analysis'
  | 'investigation'
  | 'review'
  | 'reports';

export interface ActionOutcome {
  ok: boolean;
  storageTarget: 'local' | 'cloud';
  cloudSynced: boolean;
  cloudError?: string;
  message: string;
}

