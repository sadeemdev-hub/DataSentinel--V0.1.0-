import 'dotenv/config';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';

const getServerDir = () =>
  typeof __dirname !== 'undefined'
    ? __dirname
    : path.dirname(fileURLToPath(import.meta.url));

const portArgIdx = process.argv.indexOf('--port');
const cliPort = portArgIdx !== -1 ? Number(process.argv[portArgIdx + 1]) : NaN;
const PORT =
  Number.isFinite(cliPort) && cliPort > 0 ? cliPort : Number(process.env.PORT || 7860);
const isProduction = process.env.NODE_ENV === 'production';

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function parseJsonFromModelText(rawText: string | undefined): Record<string, unknown> {
  const trimmed = (rawText || '').trim();
  if (!trimmed) {
    throw new Error('EMPTY_MODEL_RESPONSE: Gemini returned an empty response body.');
  }

  let candidate = trimmed;
  const fenceMatch = candidate.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fenceMatch && fenceMatch[1]) {
    candidate = fenceMatch[1].trim();
  } else {
    const firstBrace = candidate.indexOf('{');
    const lastBrace = candidate.lastIndexOf('}');
    if (firstBrace > 0 && lastBrace > firstBrace) {
      candidate = candidate.slice(firstBrace, lastBrace + 1);
    }
  }

  const parsed: unknown = JSON.parse(candidate);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('INVALID_MODEL_JSON: Gemini response JSON must be an object.');
  }
  return parsed as Record<string, unknown>;
}

function toStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => (typeof item === 'string' ? item.trim() : String(item ?? '').trim()))
    .filter(Boolean);
}

interface NormalizedInvestigationPayload {
  whatHappened: string;
  whyFlagged: string;
  involvedRecords: string;
  supportingEvidence: string[];
  possibleCauses: string[];
  downstreamConsequences: string[];
  nextChecks: string[];
  factVsHypothesisNote: string;
  suggestedCorrections: Array<{
    rowIndex: number;
    columnName: string;
    originalValue: string;
    proposedValue: string;
    reason: string;
    supportingEvidence: string;
    confidence: 'high' | 'medium' | 'manual_verification';
  }>;
}

function normalizeInvestigationPayload(
  raw: Record<string, unknown>,
  fallbackColumn: string
): NormalizedInvestigationPayload {
  const whatHappened = typeof raw.whatHappened === 'string' ? raw.whatHappened.trim() : '';
  const whyFlagged = typeof raw.whyFlagged === 'string' ? raw.whyFlagged.trim() : '';
  if (!whatHappened || !whyFlagged) {
    throw new Error(
      'INCOMPLETE_MODEL_JSON: Gemini response omitted required investigation fields (whatHappened, whyFlagged).'
    );
  }

  const rawCorrections = Array.isArray(raw.suggestedCorrections) ? raw.suggestedCorrections : [];
  const suggestedCorrections = rawCorrections
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item) => {
      const idxNum = Math.floor(Number(item.rowIndex ?? 0));
      const conf = String(item.confidence || 'manual_verification');
      const normalizedConfidence: 'high' | 'medium' | 'manual_verification' =
        conf === 'high' ? 'high' : conf === 'medium' ? 'medium' : 'manual_verification';
      return {
        rowIndex: Number.isFinite(idxNum) && idxNum >= 0 ? idxNum : 0,
        columnName: String(item.columnName || fallbackColumn || '').trim() || fallbackColumn,
        originalValue: String(item.originalValue ?? ''),
        proposedValue: String(item.proposedValue ?? '[VERIFY WITH OWNER]'),
        reason: String(item.reason || ''),
        supportingEvidence: String(item.supportingEvidence || ''),
        confidence: normalizedConfidence,
      };
    });

  return {
    whatHappened,
    whyFlagged,
    involvedRecords: String(raw.involvedRecords || '').trim(),
    supportingEvidence: toStringArray(raw.supportingEvidence),
    possibleCauses: toStringArray(raw.possibleCauses),
    downstreamConsequences: toStringArray(raw.downstreamConsequences),
    nextChecks: toStringArray(raw.nextChecks),
    factVsHypothesisNote: String(raw.factVsHypothesisNote || '').trim(),
    suggestedCorrections,
  };
}

function normalizeReportSummaryPayload(raw: Record<string, unknown>): {
  executiveSummary: string;
  keyRiskPattern: string;
  readinessAssessment: string;
} {
  const executiveSummary =
    typeof raw.executiveSummary === 'string' ? raw.executiveSummary.trim() : '';
  const keyRiskPattern = typeof raw.keyRiskPattern === 'string' ? raw.keyRiskPattern.trim() : '';
  const readinessAssessment =
    typeof raw.readinessAssessment === 'string' ? raw.readinessAssessment.trim() : '';

  if (!executiveSummary || !keyRiskPattern || !readinessAssessment) {
    throw new Error(
      'INCOMPLETE_MODEL_JSON: Gemini response omitted required executive summary fields.'
    );
  }
  return { executiveSummary, keyRiskPattern, readinessAssessment };
}

function isRetryableGeminiError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error || '');
  return (
    msg.includes('503') ||
    msg.includes('500') ||
    msg.includes('UNAVAILABLE') ||
    msg.includes('ECONNRESET') ||
    msg.includes('ETIMEDOUT') ||
    msg.includes('EMPTY_MODEL_RESPONSE')
  );
}

async function callGeminiWithRetry<T>(fn: () => Promise<T>, maxRetries = 1): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (attempt === maxRetries || !isRetryableGeminiError(error)) {
        throw error;
      }
      const delayMs = 250 * Math.pow(2, attempt) + Math.floor(Math.random() * 100);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  throw lastError;
}

/**
 * NOTE: The AI Studio Nginx ingress intercepts HTTP 403, 502, 503, and 504 with
 * `proxy_intercept_errors on; error_page ... = /warmup.html` (or `/forbidden.html`),
 * rewriting them to HTTP 200 HTML. API routes therefore map upstream/auth failures
 * onto non-intercepted JSON status codes (400, 401, 404, 422, 429, 500) so the
 * frontend always receives structured JSON and the exact error message.
 */
function formatGeminiError(
  error: unknown,
  prefix: string
): { status: number; code: string; userMessage: string; logMessage: string } {
  const rawMessage =
    error instanceof Error ? error.message : String(error || 'Unknown Gemini API error.');

  if (
    rawMessage.startsWith('EMPTY_MODEL_RESPONSE:') ||
    rawMessage.startsWith('INVALID_MODEL_JSON:') ||
    rawMessage.startsWith('INCOMPLETE_MODEL_JSON:') ||
    error instanceof SyntaxError
  ) {
    return {
      status: 500,
      code: 'INVALID_AI_OUTPUT',
      userMessage: `${prefix}: Gemini returned an incomplete or non-JSON response. Please retry.`,
      logMessage: rawMessage,
    };
  }

  let parsedCode = 0;
  let apiStatus = '';
  let parsedMessage = '';
  try {
    const parsed = JSON.parse(rawMessage) as {
      error?: { code?: number; message?: string; status?: string };
    };
    if (parsed?.error) {
      parsedCode = Number(parsed.error.code || 0);
      apiStatus = String(parsed.error.status || '');
      parsedMessage = String(parsed.error.message || '');
    }
  } catch {
    // rawMessage is plain text
  }

  const effectiveMessage = parsedMessage || rawMessage;

  if (
    parsedCode === 429 ||
    apiStatus === 'RESOURCE_EXHAUSTED' ||
    rawMessage.includes('429') ||
    rawMessage.includes('RESOURCE_EXHAUSTED')
  ) {
    return {
      status: 429,
      code: 'RESOURCE_EXHAUSTED',
      userMessage: `${prefix}: Gemini API quota or rate limit exceeded (429). Please retry later or select a billing-enabled API key in Settings > Secrets.`,
      logMessage: rawMessage,
    };
  }

  if (
    parsedCode === 401 ||
    parsedCode === 403 ||
    apiStatus === 'PERMISSION_DENIED' ||
    apiStatus === 'UNAUTHENTICATED' ||
    rawMessage.includes('API_KEY_INVALID') ||
    rawMessage.includes('PERMISSION_DENIED')
  ) {
    return {
      status: 401,
      code: apiStatus || 'API_KEY_INVALID',
      userMessage: `${prefix}: Gemini API key was rejected (${apiStatus || parsedCode || 'auth error'}). Please verify GEMINI_API_KEY in Settings > Secrets.`,
      logMessage: rawMessage,
    };
  }

  if (parsedCode === 404 || apiStatus === 'NOT_FOUND') {
    return {
      status: 404,
      code: 'MODEL_NOT_FOUND',
      userMessage: `${prefix}: ${effectiveMessage}`,
      logMessage: rawMessage,
    };
  }

  if (parsedCode === 400 || apiStatus === 'INVALID_ARGUMENT') {
    return {
      status: 400,
      code: 'INVALID_ARGUMENT',
      userMessage: `${prefix}: ${effectiveMessage}`,
      logMessage: rawMessage,
    };
  }

  const safeStatus =
    parsedCode >= 400 &&
    parsedCode < 500 &&
    parsedCode !== 403
      ? parsedCode
      : 500;

  return {
    status: safeStatus,
    code: apiStatus || 'GEMINI_REQUEST_FAILED',
    userMessage: `${prefix}: ${effectiveMessage}`,
    logMessage: rawMessage,
  };
}

interface EvidencePacketRequest {
  datasetName: string;
  referenceName?: string;
  joinKey?: string;
  totalRows: number;
  issue: {
    issueCode: string;
    title: string;
    category: string;
    nature: string;
    severity: string;
    affectedColumn: string;
    affectedRowCount: number;
    observedValue: string;
    expectedCondition: string;
    evidenceSummary: string;
    explanation: string;
  };
  columnProfile?: {
    name: string;
    inferredType: string;
    completenessPct: number;
    uniqueCount: number;
    min?: number | string;
    max?: number | string;
    mean?: number;
    median?: number;
    topValues?: Array<{ value: string; count: number }>;
  };
  flaggedRows: Array<{ rowIndex: number; data: Record<string, string> }>;
  siblingHistoryRows: Array<{ rowIndex: number; data: Record<string, string> }>;
  referenceJoinRows: Array<Record<string, string>>;
}

interface ReportSummaryRequest {
  datasetName: string;
  referenceName?: string;
  rowCount: number;
  columnCount: number;
  overallScore: number;
  projectedScore: number;
  verifiedScore?: number;
  assessedWeightRatio?: number;
  dimensions: {
    completeness: number | string;
    validity: number | string;
    uniqueness: number | string;
    consistency: number | string;
    anomalyStability: number | string;
  };
  topIssues: Array<{
    issueCode: string;
    title: string;
    category: string;
    nature: string;
    severity: string;
    affectedRowCount: number;
    remainingAffectedRowCount?: number;
    evidenceSummary: string;
  }>;
  correctionCounts: {
    approved?: number;
    approvedFixes?: number;
    manuallyVerified?: number;
    rejected: number;
    pending: number;
  };
}

const investigationResponseSchema = {
  type: Type.OBJECT,
  properties: {
    whatHappened: {
      type: Type.STRING,
      description: 'Plain-English summary of the observed data discrepancy based strictly on supplied facts.',
    },
    whyFlagged: {
      type: Type.STRING,
      description: 'Why the deterministic rule or statistical check flagged these records.',
    },
    involvedRecords: {
      type: Type.STRING,
      description: 'Exact row indices, record IDs, and reference rows involved from the supplied evidence packet.',
    },
    supportingEvidence: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: 'Up to 6 concrete factual observations citing exact column values and row indices.',
    },
    possibleCauses: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: 'Up to 4 clearly labeled hypotheses explaining how this issue could arise upstream.',
    },
    downstreamConsequences: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: 'Up to 4 concrete business, reporting, or operational risks if unresolved.',
    },
    nextChecks: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: 'Up to 4 actionable verification steps for the analyst or operations team.',
    },
    factVsHypothesisNote: {
      type: Type.STRING,
      description: 'Explicit boundary statement separating verified facts observed in the data from inferred hypotheses.',
    },
    suggestedCorrections: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          rowIndex: { type: Type.INTEGER },
          columnName: { type: Type.STRING },
          originalValue: { type: Type.STRING },
          proposedValue: { type: Type.STRING },
          reason: { type: Type.STRING },
          supportingEvidence: { type: Type.STRING },
          confidence: { type: Type.STRING },
        },
        required: [
          'rowIndex',
          'columnName',
          'originalValue',
          'proposedValue',
          'reason',
          'supportingEvidence',
          'confidence',
        ],
      },
      description: 'Optional cell-level correction proposals when evidence supports a concrete repair or verification flag.',
    },
  },
  required: [
    'whatHappened',
    'whyFlagged',
    'involvedRecords',
    'supportingEvidence',
    'possibleCauses',
    'downstreamConsequences',
    'nextChecks',
    'factVsHypothesisNote',
    'suggestedCorrections',
  ],
};

const reportSummarySchema = {
  type: Type.OBJECT,
  properties: {
    executiveSummary: {
      type: Type.STRING,
      description: '2-3 sentence executive summary grounded strictly in supplied metrics.',
    },
    keyRiskPattern: {
      type: Type.STRING,
      description: 'Primary systemic data quality theme observed across verified failures and anomalies.',
    },
    readinessAssessment: {
      type: Type.STRING,
      description: 'Clear operational readiness statement before downstream reporting or ingestion.',
    },
  },
  required: ['executiveSummary', 'keyRiskPattern', 'readinessAssessment'],
};

export function createApiApp() {
  const app = express();
  app.use((req: Request, _res: Response, next: NextFunction) => {
    const fnPrefix = '/.netlify/functions/api';
    if (req.url === fnPrefix || req.url.startsWith(`${fnPrefix}/`) || req.url.startsWith(`${fnPrefix}?`)) {
      req.url = `/api${req.url.slice(fnPrefix.length)}`;
    }
    next();
  });
  app.use('/api', (_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    next();
  });
  app.use(express.json({ limit: '2mb' }));

  app.get('/api/health', (_req: Request, res: Response) => {
    const ai = getGeminiClient();
    res.json({
      ok: true,
      geminiConfigured: ai !== null,
      timestamp: new Date().toISOString(),
    });
  });

  app.post('/api/investigate', async (req: Request, res: Response) => {
    const ai = getGeminiClient();
    if (!ai) {
      res.status(500).json({
        code: 'MISSING_API_KEY',
        error: 'Gemini API key is not configured on the server. Add GEMINI_API_KEY in Settings > Secrets.',
      });
      return;
    }

    const body = req.body as EvidencePacketRequest;
    if (!body || !body.issue || !Array.isArray(body.flaggedRows)) {
      res.status(400).json({
        code: 'INVALID_REQUEST',
        error: 'Invalid investigation evidence packet.',
      });
      return;
    }

    const boundedPacket = {
      datasetName: String(body.datasetName || 'Uploaded Dataset').slice(0, 160),
      referenceName: body.referenceName ? String(body.referenceName).slice(0, 160) : undefined,
      joinKey: body.joinKey ? String(body.joinKey).slice(0, 80) : undefined,
      totalRows: Number(body.totalRows || 0),
      issue: body.issue,
      columnProfile: body.columnProfile,
      flaggedRows: body.flaggedRows.slice(0, 12),
      siblingHistoryRows: Array.isArray(body.siblingHistoryRows) ? body.siblingHistoryRows.slice(0, 12) : [],
      referenceJoinRows: Array.isArray(body.referenceJoinRows) ? body.referenceJoinRows.slice(0, 8) : [],
    };

    try {
      const investigation = await callGeminiWithRetry(async () => {
        const response = await ai.models.generateContent({
          model: 'gemini-3.5-flash-lite',
          contents: `Investigate the following deterministic data quality finding using ONLY the verified evidence packet below.\n\nEVIDENCE_PACKET:\n${JSON.stringify(boundedPacket)}`,
          config: {
            thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
            maxOutputTokens: 1200,
            responseMimeType: 'application/json',
            responseSchema: investigationResponseSchema,
            systemInstruction:
              'You are DataSentinel, a forensic data quality investigator. ' +
              'Strictly ground every statement in the supplied EVIDENCE_PACKET. ' +
              'NEVER invent row indices, values, statistics, or reference records not present in the packet. ' +
              'Explicitly distinguish verified facts (what deterministic checks and supplied rows show) from hypotheses (possible root causes). ' +
              'For statistical_anomaly findings, treat them as unusual patterns requiring verification, not confirmed errors unless contradicted by evidence. ' +
              'When proposing suggestedCorrections, set confidence strictly to "high", "medium", or "manual_verification". ' +
              'If a correction cannot be deterministically inferred (e.g., an inactive customer charge or anomalous amount), set proposedValue to "[VERIFY WITH OWNER]" and confidence to "manual_verification". ' +
              'Be concise: keep each text field under 400 characters and each array to at most 4 short items.',
          },
        });

        const parsed = parseJsonFromModelText(response.text);
        return normalizeInvestigationPayload(parsed, boundedPacket.issue.affectedColumn);
      });

      res.status(200).json({ investigation });
    } catch (error) {
      const formatted = formatGeminiError(error, 'Investigation failed');
      console.error('Gemini /api/investigate error:', formatted.logMessage);
      res.status(formatted.status).json({
        code: formatted.code,
        error: formatted.userMessage,
      });
    }
  });

  app.post('/api/report-summary', async (req: Request, res: Response) => {
    const ai = getGeminiClient();
    if (!ai) {
      res.status(500).json({
        code: 'MISSING_API_KEY',
        error: 'Gemini API key is not configured on the server. Add GEMINI_API_KEY in Settings > Secrets.',
      });
      return;
    }

    const body = req.body as ReportSummaryRequest;
    if (!body || !body.datasetName || !body.dimensions) {
      res.status(400).json({
        code: 'INVALID_REQUEST',
        error: 'Invalid report summary payload.',
      });
      return;
    }

    try {
      const summary = await callGeminiWithRetry(async () => {
        const response = await ai.models.generateContent({
          model: 'gemini-3.5-flash-lite',
          contents: `Summarize the data quality audit results strictly from these deterministic metrics and findings:\n${JSON.stringify(body)}`,
          config: {
            thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
            maxOutputTokens: 450,
            responseMimeType: 'application/json',
            responseSchema: reportSummarySchema,
            systemInstruction:
              'You are DataSentinel writing a concise executive data-readiness briefing. ' +
              'Cite only the supplied scores, counts, and findings. Never fabricate numbers or override quality scores. Keep each field to 1-2 crisp sentences.',
          },
        });

        const parsed = parseJsonFromModelText(response.text);
        return normalizeReportSummaryPayload(parsed);
      });

      res.status(200).json({ summary });
    } catch (error) {
      const formatted = formatGeminiError(error, 'Summary generation failed');
      console.error('Gemini /api/report-summary error:', formatted.logMessage);
      res.status(formatted.status).json({
        code: formatted.code,
        error: formatted.userMessage,
      });
    }
  });

  // Always return structured JSON for unknown /api/* routes or body-parser errors
  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({
      code: 'NOT_FOUND',
      error: 'API endpoint not found.',
    });
  });

  app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
    if (!req.path.startsWith('/api')) {
      next(err);
      return;
    }
    const statusCandidate = (err as { status?: number; type?: string })?.status;
    const errType = (err as { type?: string })?.type;
    if (errType === 'entity.too.large' || statusCandidate === 413) {
      res.status(413).json({
        code: 'PAYLOAD_TOO_LARGE',
        error: 'Request payload exceeds the 2 MB API limit.',
      });
      return;
    }
    if (err instanceof SyntaxError && statusCandidate === 400) {
      res.status(400).json({
        code: 'INVALID_JSON_BODY',
        error: 'Request body must be valid JSON.',
      });
      return;
    }
    const message = err instanceof Error ? err.message : 'Unexpected server error.';
    res.status(500).json({
      code: 'INTERNAL_SERVER_ERROR',
      error: message,
    });
  });

  return app;
}

export const app = createApiApp();

async function startServer() {
  if (!isProduction) {
    const vitePkg = 'vite';
    const { createServer: createViteServer } = (await import(vitePkg)) as typeof import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(getServerDir(), 'dist');
    app.use(express.static(distPath));
    app.get('/{*path}', (_req: Request, res: Response) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`DataSentinel server listening on http://0.0.0.0:${PORT}`);
  });
}

const isServerlessRuntime = Boolean(
  process.env.NETLIFY || process.env.AWS_LAMBDA_FUNCTION_NAME || process.env.LAMBDA_TASK_ROOT
);
const entryScript = process.argv[1] ? path.basename(process.argv[1]) : '';
const isDirectRun =
  !isServerlessRuntime && (entryScript === 'server.ts' || entryScript === 'server.js');

if (isDirectRun) {
  startServer().catch((err) => {
    console.error('Failed to start DataSentinel server:', err);
    process.exit(1);
  });
}
