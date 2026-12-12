import 'dotenv/config';
import express from 'express';
import type { Request, Response } from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY;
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

function formatGeminiError(
  error: unknown,
  prefix: string
): { status: number; userMessage: string; logMessage: string } {
  const rawMessage = error instanceof Error ? error.message : String(error || 'Unknown Gemini API error.');
  try {
    const parsed = JSON.parse(rawMessage) as {
      error?: { code?: number; message?: string; status?: string };
    };
    if (parsed?.error) {
      const code = Number(parsed.error.code || 502);
      const apiStatus = parsed.error.status || '';
      if (code === 429 || apiStatus === 'RESOURCE_EXHAUSTED') {
        return {
          status: 429,
          userMessage: `${prefix}: Gemini API quota or rate limit exceeded (429). Please retry later or check your API billing/quota.`,
          logMessage: rawMessage,
        };
      }
      return {
        status: code >= 400 && code < 600 ? code : 502,
        userMessage: `${prefix}: ${parsed.error.message || 'Gemini API request rejected.'}`,
        logMessage: rawMessage,
      };
    }
  } catch {
    // rawMessage is plain text
  }
  if (rawMessage.includes('429') || rawMessage.includes('RESOURCE_EXHAUSTED')) {
    return {
      status: 429,
      userMessage: `${prefix}: Gemini API quota or rate limit exceeded (429). Please retry later.`,
      logMessage: rawMessage,
    };
  }
  return {
    status: 502,
    userMessage: `${prefix}: ${rawMessage}`,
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
  dimensions: {
    completeness: number;
    validity: number;
    uniqueness: number;
    consistency: number;
    anomalyStability: number;
  };
  topIssues: Array<{
    issueCode: string;
    title: string;
    category: string;
    nature: string;
    severity: string;
    affectedRowCount: number;
    evidenceSummary: string;
  }>;
  correctionCounts: {
    approved: number;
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
        required: ['rowIndex', 'columnName', 'originalValue', 'proposedValue', 'reason', 'supportingEvidence', 'confidence'],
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

async function startServer() {
  const app = express();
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
      res.status(503).json({
        error: 'Gemini API key is not configured on the server. Add GEMINI_API_KEY in Settings > Secrets.',
      });
      return;
    }

    const body = req.body as EvidencePacketRequest;
    if (!body || !body.issue || !Array.isArray(body.flaggedRows)) {
      res.status(400).json({ error: 'Invalid investigation evidence packet.' });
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
      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: `Investigate the following deterministic data quality finding using ONLY the verified evidence packet below.\n\nEVIDENCE_PACKET:\n${JSON.stringify(boundedPacket, null, 2)}`,
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.HIGH },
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
            'Keep explanations concise, clear for both technical and non-technical stakeholders, and under 1200 characters per text field.',
        },
      });

      const rawText = (response.text || '{}').trim();
      const parsed = JSON.parse(rawText);
      res.json({ investigation: parsed });
    } catch (error) {
      const formatted = formatGeminiError(error, 'Investigation failed');
      console.error('Gemini /api/investigate error:', formatted.logMessage);
      res.status(formatted.status).json({ error: formatted.userMessage });
    }
  });

  app.post('/api/report-summary', async (req: Request, res: Response) => {
    const ai = getGeminiClient();
    if (!ai) {
      res.status(503).json({
        error: 'Gemini API key is not configured on the server. Add GEMINI_API_KEY in Settings > Secrets.',
      });
      return;
    }

    const body = req.body as ReportSummaryRequest;
    if (!body || !body.datasetName || !body.dimensions) {
      res.status(400).json({ error: 'Invalid report summary payload.' });
      return;
    }

    try {
      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: `Summarize the data quality audit results strictly from these deterministic metrics and findings:\n${JSON.stringify(body, null, 2)}`,
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          responseMimeType: 'application/json',
          responseSchema: reportSummarySchema,
          systemInstruction:
            'You are DataSentinel writing an executive data-readiness briefing. ' +
            'Cite only the supplied scores, counts, and findings. Never fabricate numbers or override quality scores.',
        },
      });

      const rawText = (response.text || '{}').trim();
      res.json({ summary: JSON.parse(rawText) });
    } catch (error) {
      const formatted = formatGeminiError(error, 'Summary generation failed');
      console.error('Gemini /api/report-summary error:', formatted.logMessage);
      res.status(formatted.status).json({ error: formatted.userMessage });
    }
  });

  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('/{*path}', (_req: Request, res: Response) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`DataSentinel server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start DataSentinel server:', err);
  process.exit(1);
});
