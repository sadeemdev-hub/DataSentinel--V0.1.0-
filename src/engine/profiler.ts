import type { ColumnProfile, ColumnType, ParsedTable } from '../types/datasentinel';

const SENTINEL_MISSING = new Set([
  '',
  'null',
  'na',
  'n/a',
  'none',
  'nan',
  '-',
  '--',
  'unknown',
  'tbd',
  'undefined',
  '(blank)',
]);

export function isMissingValue(raw: string | undefined): boolean {
  if (raw === undefined || raw === null) return true;
  return SENTINEL_MISSING.has(raw.trim().toLowerCase());
}

export function parseNumericValue(raw: string): number | null {
  const cleaned = raw.trim().replace(/[$,%\s]/g, '').replace(/,/g, '');
  if (!cleaned || !/^[-+]?\d+(\.\d+)?$/.test(cleaned)) return null;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : null;
}

const MONTH_MAP: Record<string, string> = {
  jan: '01',
  feb: '02',
  mar: '03',
  apr: '04',
  may: '05',
  jun: '06',
  jul: '07',
  aug: '08',
  sep: '09',
  oct: '10',
  nov: '11',
  dec: '12',
};

export interface ParsedDateInfo {
  iso: string;
  timestamp: number;
  formatStyle: 'ISO_YYYY_MM_DD' | 'US_MM_DD_YYYY' | 'EU_DD_MON_YYYY' | 'SLASH_YYYY_MM_DD' | 'ISO_TIMESTAMP';
}

export function parseFlexibleDate(raw: string): ParsedDateInfo | null {
  const s = raw.trim();
  if (!s) return null;

  // ISO YYYY-MM-DD
  let m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (m) {
    const [, y, mo, d] = m;
    const t = Date.UTC(Number(y), Number(mo) - 1, Number(d));
    if (!Number.isNaN(t) && Number(mo) >= 1 && Number(mo) <= 12 && Number(d) >= 1 && Number(d) <= 31) {
      return { iso: `${y}-${mo}-${d}`, timestamp: t, formatStyle: 'ISO_YYYY_MM_DD' };
    }
  }

  // ISO Timestamp YYYY-MM-DDTHH:MM...
  m = /^(\d{4})-(\d{2})-(\d{2})[T\s]\d{2}:\d{2}/.exec(s);
  if (m) {
    const [, y, mo, d] = m;
    const t = Date.parse(s);
    if (!Number.isNaN(t)) {
      return { iso: `${y}-${mo}-${d}`, timestamp: t, formatStyle: 'ISO_TIMESTAMP' };
    }
  }

  // Slash YYYY/MM/DD
  m = /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/.exec(s);
  if (m) {
    const [, y, mo, d] = m;
    const moPad = mo.padStart(2, '0');
    const dPad = d.padStart(2, '0');
    const t = Date.UTC(Number(y), Number(mo) - 1, Number(d));
    if (!Number.isNaN(t) && Number(mo) >= 1 && Number(mo) <= 12 && Number(d) >= 1 && Number(d) <= 31) {
      return { iso: `${y}-${moPad}-${dPad}`, timestamp: t, formatStyle: 'SLASH_YYYY_MM_DD' };
    }
  }

  // US MM/DD/YYYY or M/D/YYYY
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
  if (m) {
    const [, mo, d, y] = m;
    const moNum = Number(mo);
    const dNum = Number(d);
    if (moNum >= 1 && moNum <= 12 && dNum >= 1 && dNum <= 31) {
      const t = Date.UTC(Number(y), moNum - 1, dNum);
      return {
        iso: `${y}-${mo.padStart(2, '0')}-${d.padStart(2, '0')}`,
        timestamp: t,
        formatStyle: 'US_MM_DD_YYYY',
      };
    }
  }

  // DD-Mon-YYYY (e.g. 14-Feb-2026)
  m = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/.exec(s);
  if (m) {
    const [, d, mon, y] = m;
    const moPad = MONTH_MAP[mon.toLowerCase()];
    const dNum = Number(d);
    if (moPad && dNum >= 1 && dNum <= 31) {
      const t = Date.UTC(Number(y), Number(moPad) - 1, dNum);
      return {
        iso: `${y}-${moPad}-${d.padStart(2, '0')}`,
        timestamp: t,
        formatStyle: 'EU_DD_MON_YYYY',
      };
    }
  }

  return null;
}

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function inferColumnType(header: string, values: string[]): ColumnType {
  const lowerHeader = header.toLowerCase();
  const nonEmpty = values.filter((v) => !isMissingValue(v));
  if (nonEmpty.length === 0) return 'string';

  if (/(^|_)id$|_key$|^sku$|^code$|tracking/.test(lowerHeader) && !/amount|price|total|cost|qty/.test(lowerHeader)) {
    return 'id';
  }

  if (lowerHeader.includes('email') || nonEmpty.filter((v) => EMAIL_REGEX.test(v)).length / nonEmpty.length >= 0.5) {
    return 'email';
  }

  const boolMatches = nonEmpty.filter((v) => ['true', 'false', 'yes', 'no', '0', '1'].includes(v.toLowerCase())).length;
  if (boolMatches / nonEmpty.length >= 0.85 && new Set(nonEmpty.map((v) => v.toLowerCase())).size <= 3) {
    return 'boolean';
  }

  const dateMatches = nonEmpty.filter((v) => parseFlexibleDate(v) !== null).length;
  if (
    dateMatches / nonEmpty.length >= 0.6 ||
    (/date|_at$|timestamp|renewal|shipped|ordered/.test(lowerHeader) && dateMatches >= 1)
  ) {
    return 'date';
  }

  const currencyHits = nonEmpty.filter((v) => /^\s*[$€£]|USD|EUR/.test(v)).length;
  const numericMatches = nonEmpty.filter((v) => parseNumericValue(v) !== null).length;
  if (numericMatches / nonEmpty.length >= 0.7 || /amount|price|total|cost|revenue|fee|discount|weight|qty|quantity|seats|days/.test(lowerHeader)) {
    if (currencyHits > 0 || /amount|price|total|cost|revenue|fee|mrr|arr|spend/.test(lowerHeader)) {
      return 'currency';
    }
    if (numericMatches > 0) return 'number';
  }

  const uniqueCount = new Set(nonEmpty.map((v) => v.toLowerCase())).size;
  if (uniqueCount <= Math.max(12, Math.floor(nonEmpty.length * 0.25)) && !/name|note|description|address/.test(lowerHeader)) {
    return 'category';
  }

  return 'string';
}

export function profileTable(table: ParsedTable): ColumnProfile[] {
  const totalCount = table.rows.length;

  return table.headers.map((header) => {
    const rawValues = table.rows.map((r) => r[header] ?? '');
    const nonEmpty = rawValues.filter((v) => !isMissingValue(v));
    const missingCount = totalCount - nonEmpty.length;
    const completenessPct = totalCount > 0 ? Number(((nonEmpty.length / totalCount) * 100).toFixed(1)) : 100;

    const inferredType = inferColumnType(header, rawValues);
    const freq = new Map<string, number>();
    for (const val of nonEmpty) {
      freq.set(val, (freq.get(val) || 0) + 1);
    }

    const uniqueCount = freq.size;
    const uniquenessPct = nonEmpty.length > 0 ? Number(((uniqueCount / nonEmpty.length) * 100).toFixed(1)) : 100;

    const topValues = Array.from(freq.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([value, count]) => ({ value, count }));

    const profile: ColumnProfile = {
      name: header,
      inferredType,
      totalCount,
      nonEmptyCount: nonEmpty.length,
      missingCount,
      completenessPct,
      uniqueCount,
      uniquenessPct,
      topValues,
    };

    if (inferredType === 'number' || inferredType === 'currency') {
      const nums = nonEmpty
        .map(parseNumericValue)
        .filter((n): n is number => n !== null)
        .sort((a, b) => a - b);

      if (nums.length > 0) {
        const sum = nums.reduce((acc, n) => acc + n, 0);
        const mean = sum / nums.length;
        const mid = Math.floor(nums.length / 2);
        const median = nums.length % 2 === 0 ? (nums[mid - 1] + nums[mid]) / 2 : nums[mid];
        const variance = nums.reduce((acc, n) => acc + (n - mean) ** 2, 0) / nums.length;
        const stdDev = Math.sqrt(variance);
        const q1 = nums[Math.floor(nums.length * 0.25)];
        const q3 = nums[Math.floor(nums.length * 0.75)];
        const iqr = q3 - q1;

        profile.min = nums[0];
        profile.max = nums[nums.length - 1];
        profile.mean = Number(mean.toFixed(2));
        profile.median = Number(median.toFixed(2));
        profile.stdDev = Number(stdDev.toFixed(2));
        profile.iqrLow = Number((q1 - 1.5 * iqr).toFixed(2));
        profile.iqrHigh = Number((q3 + 1.5 * iqr).toFixed(2));
      }
    }

    if (inferredType === 'date') {
      const parsed = nonEmpty
        .map(parseFlexibleDate)
        .filter((d): d is ParsedDateInfo => d !== null)
        .sort((a, b) => a.timestamp - b.timestamp);

      if (parsed.length > 0) {
        profile.dateRange = {
          earliest: parsed[0].iso,
          latest: parsed[parsed.length - 1].iso,
        };
        profile.min = parsed[0].iso;
        profile.max = parsed[parsed.length - 1].iso;
        profile.formatVariants = Array.from(new Set(parsed.map((p) => p.formatStyle)));
      }
    }

    return profile;
  });
}
