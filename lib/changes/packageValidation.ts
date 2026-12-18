import type { CellChange } from "./mirror";

type Option = { userEnteredValue?: string };
type Rule = { strict?: boolean; condition?: { type?: string; values?: Option[] } };
type Cell = { formattedValue?: string; userEnteredValue?: { formulaValue?: string }; dataValidation?: Rule };
type Sheet = {
  properties?: { title?: string; sheetId?: number };
  data?: { startRow?: number; startColumn?: number; rowData?: { values?: Cell[] }[] }[];
};

export function isSellerGate(change: CellChange): boolean {
  return change.sheet === "Pipeline" && change.header.trim().toLowerCase() === "package status" &&
    change.after === "Gated by seller";
}

/** One cell only. Append to the known strict list without changing its help, order or display. */
export function sellerGateRequest(change: CellChange, sheet: Sheet, allowExtension: boolean) {
  const { row, column } = change;
  const grid = sheet.data?.[0];
  const cell = grid?.rowData?.[0]?.values?.[0];
  const sheetId = sheet.properties?.sheetId;
  if (!isSellerGate(change) || sheet.properties?.title !== change.sheet || typeof sheetId !== "number" ||
      grid?.startRow !== row - 1 || grid.startColumn !== column - 1 || !cell || cell.userEnteredValue?.formulaValue ||
      (cell.formattedValue || "").trim() !== change.before.trim()) {
    throw new Error("Package status changed. Refresh the mirror plan.");
  }
  const rule = cell.dataValidation;
  const values = rule?.condition?.values || [];
  const labels = values.map(value => value.userEnteredValue);
  const extend = !labels.includes(change.after);
  const prior = ["None", "Requested", "Received", "Refused or unavailable"];
  if (rule?.condition?.type !== "ONE_OF_LIST" || !rule.strict ||
      (extend && (values.length !== prior.length || !prior.every(label => labels.includes(label))))) {
    throw new Error("Review the package dropdown before changing it.");
  }
  if (extend && !allowExtension) throw new Error("The package dropdown needs an approved manual mirror run.");
  const validation = extend ? { dataValidation: {
    ...rule, condition: { ...rule.condition, values: [...values, { userEnteredValue: change.after }] },
  } } : {};
  return { updateCells: {
    start: { sheetId, rowIndex: row - 1, columnIndex: column - 1 },
    rows: [{ values: [{ ...validation, userEnteredValue: { stringValue: change.after } }] }],
    fields: extend ? "dataValidation,userEnteredValue" : "userEnteredValue",
  } };
}
