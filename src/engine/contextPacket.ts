import type {
  ContextPacket,
  DatasetWorkspace,
  QualityIssue,
} from '../types/datasentinel';

export function buildContextPacket(
  workspace: DatasetWorkspace,
  issue: QualityIssue
): ContextPacket {
  const { primaryTable, referenceTable, joinKey, profiles } = workspace;
  const colProfile = profiles.find((p) => p.name === issue.affectedColumn);

  const flaggedIndices = issue.affectedRowIndices.slice(0, 12);
  const flaggedRows = flaggedIndices
    .filter((idx) => idx >= 0 && idx < primaryTable.rows.length)
    .map((idx) => ({
      rowIndex: idx,
      data: primaryTable.rows[idx],
    }));

  const flaggedSet = new Set(flaggedIndices);
  const siblingHistoryRows: Array<{ rowIndex: number; data: Record<string, string> }> = [];
  const referenceJoinRows: Array<Record<string, string>> = [];

  // Determine entity key for sibling history lookup
  const entityCol =
    issue.entityKeyColumn ||
    joinKey ||
    primaryTable.headers.find((h) => /(customer|account|client|vendor|warehouse|user|member)_id$/i.test(h));

  const entityValues = new Set<string>();
  if (issue.entityKeyValue) {
    entityValues.add(issue.entityKeyValue.trim().toLowerCase());
  }
  if (entityCol) {
    for (const row of flaggedRows) {
      const val = (row.data[entityCol] || '').trim().toLowerCase();
      if (val) entityValues.add(val);
    }
  }

  if (entityCol && entityValues.size > 0) {
    for (let i = 0; i < primaryTable.rows.length; i += 1) {
      if (flaggedSet.has(i)) continue;
      const val = (primaryTable.rows[i][entityCol] || '').trim().toLowerCase();
      if (entityValues.has(val)) {
        siblingHistoryRows.push({ rowIndex: i, data: primaryTable.rows[i] });
        if (siblingHistoryRows.length >= 10) break;
      }
    }
  }

  // Pull matching rows from companion reference CSV if loaded
  if (referenceTable && joinKey) {
    const joinVals = new Set<string>();
    for (const row of flaggedRows) {
      const v = (row.data[joinKey] || '').trim().toLowerCase();
      if (v) joinVals.add(v);
    }
    if (issue.entityKeyValue) {
      joinVals.add(issue.entityKeyValue.trim().toLowerCase());
    }

    const refJoinCol =
      referenceTable.headers.find((h) => h.toLowerCase() === joinKey.toLowerCase()) ||
      referenceTable.headers[0];

    for (const refRow of referenceTable.rows) {
      const v = (refRow[refJoinCol] || '').trim().toLowerCase();
      if (joinVals.has(v)) {
        referenceJoinRows.push(refRow);
        if (referenceJoinRows.length >= 8) break;
      }
    }
  }

  return {
    datasetName: workspace.name,
    referenceName: referenceTable?.fileName,
    joinKey,
    totalRows: primaryTable.rows.length,
    issue: {
      issueCode: issue.issueCode,
      title: issue.title,
      category: issue.category,
      nature: issue.nature,
      severity: issue.severity,
      affectedColumn: issue.affectedColumn,
      affectedRowCount: issue.affectedRowCount,
      observedValue: issue.observedValue,
      expectedCondition: issue.expectedCondition,
      evidenceSummary: issue.evidenceSummary,
      explanation: issue.explanation,
    },
    columnProfile: colProfile,
    flaggedRows,
    siblingHistoryRows,
    referenceJoinRows,
  };
}
