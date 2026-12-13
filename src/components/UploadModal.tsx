import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, FileSpreadsheet, Link2, Upload, X } from 'lucide-react';
import { parseCsvContent } from '../engine/csvParser';
import { detectJoinKey } from '../engine/detector';
import type { ParsedTable } from '../types/datasentinel';

interface UploadModalProps {
  isOpen: boolean;
  onClose: () => void;
  onAnalyze: (params: {
    name: string;
    primaryTable: ParsedTable;
    referenceTable?: ParsedTable;
    joinKey?: string;
  }) => void;
}

export function UploadModal({ isOpen, onClose, onAnalyze }: UploadModalProps) {
  const [primaryTable, setPrimaryTable] = useState<ParsedTable | null>(null);
  const [referenceTable, setReferenceTable] = useState<ParsedTable | null>(null);
  const [datasetName, setDatasetName] = useState('');
  const [selectedJoinKey, setSelectedJoinKey] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [warnings, setWarnings] = useState<string[]>([]);
  const [dragActive, setDragActive] = useState(false);

  const sharedHeaders = useMemo(() => {
    if (!primaryTable || !referenceTable) return [];
    const refSet = new Set(referenceTable.headers.map((h) => h.toLowerCase()));
    return primaryTable.headers.filter((h) => refSet.has(h.toLowerCase()));
  }, [primaryTable, referenceTable]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const handlePrimaryFile = async (file: File) => {
    setErrorMsg('');
    if (!file.name.toLowerCase().endsWith('.csv') && file.type !== 'text/csv') {
      setErrorMsg(`"${file.name}" is not a CSV file. Please upload a .csv file.`);
      return;
    }
    if (file.size > 15 * 1024 * 1024) {
      setErrorMsg(`"${file.name}" exceeds the 15 MB browser processing limit.`);
      return;
    }
    const text = await file.text();
    const res = parseCsvContent(text, file.name);
    if (res.error || !res.table) {
      setErrorMsg(res.error || 'Failed to parse CSV.');
      return;
    }
    setPrimaryTable(res.table);
    setWarnings(res.warnings);
    setDatasetName(file.name.replace(/\.csv$/i, ''));
    if (referenceTable) {
      const auto = detectJoinKey(res.table, referenceTable);
      if (auto) setSelectedJoinKey(auto);
    }
  };

  const handleReferenceFile = async (file: File) => {
    setErrorMsg('');
    if (!file.name.toLowerCase().endsWith('.csv') && file.type !== 'text/csv') {
      setErrorMsg(`Reference file "${file.name}" must be a .csv file.`);
      return;
    }
    const text = await file.text();
    const res = parseCsvContent(text, file.name);
    if (res.error || !res.table) {
      setErrorMsg(res.error || 'Failed to parse reference CSV.');
      return;
    }
    setReferenceTable(res.table);
    setWarnings((prev) => [...prev, ...res.warnings]);
    if (primaryTable) {
      const auto = detectJoinKey(primaryTable, res.table);
      if (auto) setSelectedJoinKey(auto);
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragActive(false);
    const files = Array.from(e.dataTransfer.files);
    if (files[0]) void handlePrimaryFile(files[0]);
  };

  const handleSubmit = () => {
    if (!primaryTable) return;
    onAnalyze({
      name: datasetName.trim() || primaryTable.fileName,
      primaryTable,
      referenceTable: referenceTable || undefined,
      joinKey: referenceTable ? selectedJoinKey || sharedHeaders[0] || undefined : undefined,
    });
    setPrimaryTable(null);
    setReferenceTable(null);
    setDatasetName('');
    setSelectedJoinKey('');
    setWarnings([]);
    setErrorMsg('');
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-[1px] flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="upload-modal-title"
    >
      <div className="bg-white border border-slate-200 rounded-lg max-w-3xl w-full max-h-[90vh] flex flex-col overflow-hidden shadow-lg">
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200">
          <div>
            <h2 id="upload-modal-title" className="text-base font-semibold text-slate-900">
              Upload Dataset for Profiling & Investigation
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Drop a primary CSV dataset and optionally attach a companion master/reference CSV for cross-table checks.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 text-slate-500 hover:text-slate-800 rounded-md hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/30 cursor-pointer"
            aria-label="Close upload dialog"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 overflow-y-auto space-y-5">
          {errorMsg && (
            <div
              role="alert"
              className="flex items-start gap-2.5 p-3.5 bg-red-50 border border-red-200 rounded-md text-xs text-red-800"
            >
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {warnings.length > 0 && (
            <div className="p-3.5 bg-amber-50 border border-amber-200 rounded-md text-xs text-amber-800 space-y-1">
              {warnings.map((w, i) => (
                <div key={i}>{w}</div>
              ))}
            </div>
          )}

          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragActive(true);
            }}
            onDragLeave={() => setDragActive(false)}
            onDrop={handleDrop}
            className={`border-2 border-dashed rounded-lg p-6 text-center transition-colors ${
              dragActive
                ? 'border-blue-600 bg-blue-50/40'
                : 'border-slate-300 bg-slate-50/70 hover:border-slate-400'
            }`}
          >
            <Upload className="w-6 h-6 text-slate-500 mx-auto mb-2" />
            <p className="text-sm font-medium text-slate-800">
              {primaryTable ? `Loaded: ${primaryTable.fileName}` : 'Drag and drop your primary CSV file here'}
            </p>
            <p className="text-xs text-slate-500 mt-1">
              RFC-4180 CSV up to 15 MB · UTF-8 supported · Original data is never altered
            </p>
            <label className="mt-3 ds-btn-secondary">
              <FileSpreadsheet className="w-3.5 h-3.5" />
              {primaryTable ? 'Replace Primary CSV' : 'Choose Primary CSV'}
              <input
                type="file"
                accept=".csv,text/csv"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void handlePrimaryFile(file);
                }}
              />
            </label>
          </div>

          {primaryTable && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1.5">
                    Workspace Dataset Name
                  </label>
                  <input
                    type="text"
                    value={datasetName}
                    onChange={(e) => setDatasetName(e.target.value)}
                    className="w-full px-3 py-2 text-xs ds-input"
                    placeholder="e.g. Q1 Customer Transactions"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1.5">
                    Optional Companion Reference CSV (Master Table)
                  </label>
                  <div className="flex items-center gap-2">
                    <label className="flex-1 inline-flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium text-slate-700 bg-slate-50 border border-slate-300 rounded-md hover:bg-slate-100 cursor-pointer truncate">
                      <Link2 className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">
                        {referenceTable ? referenceTable.fileName : 'Attach Reference CSV (e.g. customers.csv)'}
                      </span>
                      <input
                        type="file"
                        accept=".csv,text/csv"
                        className="hidden"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (file) void handleReferenceFile(file);
                        }}
                      />
                    </label>
                    {referenceTable && (
                      <button
                        type="button"
                        onClick={() => {
                          setReferenceTable(null);
                          setSelectedJoinKey('');
                        }}
                        className="ds-btn-secondary"
                      >
                        Clear
                      </button>
                    )}
                  </div>
                </div>
              </div>

              {referenceTable && (
                <div className="p-3.5 ds-inset flex flex-wrap items-center justify-between gap-3">
                  <div className="text-xs text-slate-700">
                    <span className="font-semibold text-slate-900">Cross-Table Join Active</span>
                    <span className="mx-2 text-slate-400">·</span>
                    <span className="font-mono-tabular">
                      {referenceTable.rows.length} reference rows loaded from {referenceTable.fileName}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <label className="text-xs font-medium text-slate-700">Join Key:</label>
                    <select
                      value={selectedJoinKey}
                      onChange={(e) => setSelectedJoinKey(e.target.value)}
                      className="px-2.5 py-1.5 text-xs ds-input"
                    >
                      {sharedHeaders.length > 0
                        ? sharedHeaders.map((h) => (
                            <option key={h} value={h}>
                              {h}
                            </option>
                          ))
                        : primaryTable.headers.map((h) => (
                            <option key={h} value={h}>
                              {h}
                            </option>
                          ))}
                    </select>
                  </div>
                </div>
              )}

              <div>
                <div className="flex items-center justify-between mb-2">
                  <span className="text-xs font-medium text-slate-700 font-mono-tabular">
                    Preview ({primaryTable.rows.length} rows · {primaryTable.headers.length} columns)
                  </span>
                  <span className="inline-flex items-center gap-1 text-xs text-emerald-700 font-medium">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    Valid CSV Structure
                  </span>
                </div>
                <div className="border border-slate-200 rounded-md overflow-x-auto max-h-48">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead className="bg-slate-50 border-b border-slate-200">
                      <tr>
                        {primaryTable.headers.slice(0, 8).map((h) => (
                          <th key={h} className="px-3 py-2 font-semibold text-slate-700 whitespace-nowrap">
                            {h}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 font-mono-tabular">
                      {primaryTable.rows.slice(0, 4).map((row, idx) => (
                        <tr key={idx} className="hover:bg-slate-50">
                          {primaryTable.headers.slice(0, 8).map((h) => (
                            <td key={h} className="px-3 py-1.5 text-slate-700 whitespace-nowrap max-w-[160px] truncate">
                              {row[h] || '—'}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}
        </div>

        <div className="px-6 py-4 border-t border-slate-200 bg-slate-50 flex items-center justify-end gap-3">
          <button
            type="button"
            onClick={onClose}
            className="ds-btn-secondary"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={!primaryTable}
            onClick={handleSubmit}
            className="ds-btn-primary"
          >
            Run Profiling & Detection
          </button>
        </div>
      </div>
    </div>
  );
}
