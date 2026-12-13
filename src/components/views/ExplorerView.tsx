import { useMemo, useState } from 'react';
import { AlertTriangle, ChevronLeft, ChevronRight, Search } from 'lucide-react';
import { buildPatchedRows } from '../../engine/transformer';
import type { DatasetWorkspace, QualityIssue, WorkspacePage } from '../../types/datasentinel';

interface ExplorerViewProps {
  workspace: DatasetWorkspace;
  onSelectIssue: (issueId: string) => void;
  onNavigate: (page: WorkspacePage) => void;
}

const PAGE_SIZE = 50;

export function ExplorerView({ workspace, onSelectIssue, onNavigate }: ExplorerViewProps) {
  const [tableTab, setTableTab] = useState<'primary' | 'reference'>('primary');
  const [viewMode, setViewMode] = useState<'original' | 'patched'>('original');
  const [searchQuery, setSearchQuery] = useState('');
  const [onlyFlagged, setOnlyFlagged] = useState(false);
  const [page, setPage] = useState(1);

  const rowIssueMap = useMemo(() => {
    const map = new Map<number, QualityIssue[]>();
    for (const issue of workspace.issues) {
      for (const rIdx of issue.affectedRowIndices) {
        const list = map.get(rIdx) || [];
        list.push(issue);
        map.set(rIdx, list);
      }
    }
    return map;
  }, [workspace.issues]);

  const { rows: patchedRows, patchedCellKeys } = useMemo(
    () => buildPatchedRows(workspace.primaryTable, workspace.corrections),
    [workspace.primaryTable, workspace.corrections]
  );

  const activeTable =
    tableTab === 'reference' && workspace.referenceTable
      ? workspace.referenceTable
      : workspace.primaryTable;

  const activeRows =
    tableTab === 'primary' && viewMode === 'patched' ? patchedRows : activeTable.rows;

  const filteredEntries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return activeRows
      .map((row, originalIdx) => ({ row, originalIdx }))
      .filter(({ row, originalIdx }) => {
        if (tableTab === 'primary' && onlyFlagged && !rowIssueMap.has(originalIdx)) {
          return false;
        }
        if (!q) return true;
        return activeTable.headers.some((h) => (row[h] || '').toLowerCase().includes(q));
      });
  }, [activeRows, activeTable.headers, onlyFlagged, rowIssueMap, searchQuery, tableTab]);

  const totalPages = Math.max(1, Math.ceil(filteredEntries.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pageRows = filteredEntries.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

  return (
    <div className="space-y-5">
      <section className="ds-card p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-200">
          <div>
            <h2 className="text-base font-semibold text-slate-900">Dataset Record Explorer</h2>
            <p className="text-xs text-slate-500 mt-0.5 font-mono-tabular">
              {activeTable.fileName} · {activeTable.rows.length.toLocaleString()} rows ·{' '}
              {activeTable.headers.length} columns
              {workspace.referenceTable && workspace.joinKey
                ? ` · Join key: ${workspace.joinKey}`
                : ''}
            </p>
          </div>
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setPage(1);
              }}
              placeholder="Search records..."
              className="pl-8 pr-3 py-2 text-xs ds-input w-64"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            {workspace.referenceTable && (
              <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-md">
                <button
                  type="button"
                  onClick={() => {
                    setTableTab('primary');
                    setPage(1);
                  }}
                  className={`px-3 py-1.5 text-xs font-medium rounded-sm transition-colors whitespace-nowrap cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/30 ${
                    tableTab === 'primary'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Primary ({workspace.primaryTable.fileName})
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setTableTab('reference');
                    setPage(1);
                  }}
                  className={`px-3 py-1.5 text-xs font-medium rounded-sm transition-colors whitespace-nowrap cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/30 ${
                    tableTab === 'reference'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Reference ({workspace.referenceTable.fileName})
                </button>
              </div>
            )}

            {tableTab === 'primary' && (
              <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-md">
                <button
                  type="button"
                  onClick={() => setViewMode('original')}
                  className={`px-3 py-1.5 text-xs font-medium rounded-sm transition-colors whitespace-nowrap cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/30 ${
                    viewMode === 'original'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Original Immutable Data
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('patched')}
                  className={`px-3 py-1.5 text-xs font-medium rounded-sm transition-colors whitespace-nowrap cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/30 ${
                    viewMode === 'patched'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Preview Approved Patches ({patchedCellKeys.size})
                </button>
              </div>
            )}
          </div>

          {tableTab === 'primary' && (
            <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={onlyFlagged}
                onChange={(e) => {
                  setOnlyFlagged(e.target.checked);
                  setPage(1);
                }}
                className="rounded border-slate-300 text-blue-700 focus:ring-blue-600"
              />
              <span>
                Flagged rows only{' '}
                <span className="font-mono-tabular text-slate-500">({rowIssueMap.size})</span>
              </span>
            </label>
          )}
        </div>
      </section>

      <section className="ds-card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
              <tr>
                <th className="px-4 py-2.5 font-semibold w-16">Row</th>
                {tableTab === 'primary' && <th className="px-3 py-2.5 font-semibold">Flags</th>}
                {activeTable.headers.map((header) => (
                  <th key={header} className="px-3 py-2.5 font-semibold whitespace-nowrap">
                    {header}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 font-mono-tabular">
              {pageRows.length === 0 ? (
                <tr>
                  <td
                    colSpan={activeTable.headers.length + (tableTab === 'primary' ? 2 : 1)}
                    className="px-4 py-10 text-center text-slate-500 font-sans"
                  >
                    No matching rows found.
                  </td>
                </tr>
              ) : (
                pageRows.map(({ row, originalIdx }) => {
                  const rowIssues = tableTab === 'primary' ? rowIssueMap.get(originalIdx) || [] : [];
                  return (
                    <tr
                      key={originalIdx}
                      className={
                        rowIssues.length > 0
                          ? 'bg-amber-50/35 hover:bg-amber-50/70 transition-colors'
                          : 'hover:bg-slate-50 transition-colors'
                      }
                    >
                      <td className="px-4 py-2 text-slate-500">{originalIdx + 1}</td>
                      {tableTab === 'primary' && (
                        <td className="px-3 py-2 whitespace-nowrap font-sans">
                          {rowIssues.length > 0 ? (
                            <button
                              type="button"
                              onClick={() => {
                                onSelectIssue(rowIssues[0].id);
                                onNavigate('investigation');
                              }}
                              className="inline-flex items-center gap-1 text-xs font-medium text-amber-800 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/30 rounded cursor-pointer"
                            >
                              <AlertTriangle className="w-3 h-3 text-amber-600 shrink-0" />
                              {rowIssues[0].issueCode}
                              {rowIssues.length > 1 ? ` +${rowIssues.length - 1}` : ''}
                            </button>
                          ) : (
                            <span className="text-slate-400">Clean</span>
                          )}
                        </td>
                      )}
                      {activeTable.headers.map((header) => {
                        const cellVal = row[header] ?? '';
                        const isPatched =
                          tableTab === 'primary' &&
                          viewMode === 'patched' &&
                          patchedCellKeys.has(`${originalIdx}::${header}`);
                        const isCellFlagged =
                          tableTab === 'primary' &&
                          rowIssues.some((iss) =>
                            iss.affectedColumn.toLowerCase().includes(header.toLowerCase())
                          );

                        return (
                          <td
                            key={header}
                            className={`px-3 py-2 whitespace-nowrap max-w-[240px] truncate ${
                              isPatched
                                ? 'bg-emerald-50 text-emerald-800 font-semibold'
                                : isCellFlagged
                                  ? 'text-red-800 font-medium'
                                  : 'text-slate-800'
                            }`}
                            title={cellVal}
                          >
                            {cellVal === '' ? <span className="text-slate-300">(empty)</span> : cellVal}
                          </td>
                        );
                      })}
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        <div className="px-5 py-3 border-t border-slate-200 bg-slate-50 flex items-center justify-between text-xs text-slate-600">
          <span className="font-mono-tabular">
            Showing {pageRows.length} of {filteredEntries.length} rows
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={safePage <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="p-1.5 border border-slate-300 rounded bg-white hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/30 cursor-pointer"
              aria-label="Previous page"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
            </button>
            <span className="font-mono-tabular">
              Page {safePage} / {totalPages}
            </span>
            <button
              type="button"
              disabled={safePage >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="p-1.5 border border-slate-300 rounded bg-white hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/30 cursor-pointer"
              aria-label="Next page"
            >
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
