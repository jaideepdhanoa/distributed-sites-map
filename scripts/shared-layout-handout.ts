import { randomInt } from "node:crypto";
import { columnLetters, SPREADSHEET_ID } from "../lib/changes/mirror";
import { sheetBatchUrl, sheetsFetch } from "../lib/changes/sheetTable";
import { sharedAcquisitionTable } from "../lib/selection/sharedAcquisition";
import { verifyWorkingPair } from "../lib/charging/workingLayout";
import type { SelectionRow } from "../lib/selection/screen";
import { writeFormulaBatch } from "./power-sheet-read";
import { checkRosterReadback, readHandoutStructure, readRosterRows, rosterChanges } from "./shared-layout-roster";

const tab = "App layout data";
type Cell = number | string | null;

// A numeric string in the destination would change sheet formulas even if it looks the same.
export function sameHandoutRows(actual: unknown[][], expected: Cell[][]) {
  if (actual.length !== expected.length) return false;
  return expected.every((row, i) => actual[i].length <= row.length && row.every((value, j) => {
    const cell = actual[i][j];
    if (value == null || value === "") return cell == null || cell === "";
    if (typeof value === "number") return typeof cell === "number" && cell.toPrecision(12) === value.toPrecision(12);
    return value === cell;
  }));
}

async function readHandout(token: string, destination: string, columns: number): Promise<unknown[][]> {
  const range = `'${tab}'!A:${columnLetters(columns)}`;
  const response = await sheetsFetch(sheetBatchUrl(destination, [range], "unformatted"), {
    headers: {Authorization:`Bearer ${token}`},
  });
  if (!response.ok) throw Error("Could not read the shared layout handout.");
  const payload = await response.json();
  if (!Array.isArray(payload.valueRanges) || payload.valueRanges.length !== 1) throw Error("Incomplete shared handout read.");
  return payload.valueRanges[0].values ?? [];
}

export function handoutLayoutTable(rows: readonly SelectionRow[]) {
  for (const row of rows) {
    const w=row.charging?.workingLayout;
    if (w && (!verifyWorkingPair(w) || (w.status==="priced" && w.layoutRevision!==(row.chargingSpace?.revision ?? null))))
      throw Error("Reconcile the working layout and costs before refreshing the handout.");
  }
  const table = sharedAcquisitionTable(rows, new URL("https://distributedsites.com"));
  // Broker and mailbox provenance stays on the signed-in financial projection.
  const source = table.header.indexOf("Source URL");
  if (source < 0) throw Error("Review the external handout schema before publication.");
  return {...table, rows:table.rows.map(row=>row.map((value,i)=>i===source ? null : value))};
}

export async function mirrorSharedLayoutHandout(token: string, destination: string, rows: readonly SelectionRow[], dryRun: boolean) {
  if (!/^[\w-]+$/.test(destination) || destination === SPREADSHEET_ID) throw Error("Invalid shared handout destination.");
  const {grids, roster} = await readHandoutStructure(token, destination);
  const existing = grids.find(grid => grid.title === tab);
  const [previous, visible] = await Promise.all([
    existing ? readHandout(token,destination,existing.gridProperties.columnCount) : Promise.resolve([]),
    roster ? readRosterRows(token,destination,roster.range) : Promise.resolve([]),
  ]);
  // Existing review formulas address columns by letter. Keep the original layout
  // when it matches exactly, removing the new field only after source redaction.
  const current = handoutLayoutTable(rows);
  const basis = current.header.indexOf("Higher cost basis");
  const legacy = current.header.filter((_, i) => i !== basis);
  const table = existing && basis >= 0 && sameHandoutRows(previous.slice(0, 1), [legacy])
    ? { header: legacy, rows: current.rows.map(row => row.filter((_, i) => i !== basis)) }
    : current;
  if (existing && (!existing.hidden || !sameHandoutRows(previous.slice(0,1), [table.header]))) {
    throw Error("The shared layout data tab must be hidden with its expected header. The existing data was preserved.");
  }
  const expected = [table.header, ...table.rows];
  const ids = table.rows.map(row => String(row[table.header.indexOf("Site ID")]));
  const change = roster ? rosterChanges(roster,visible,ids) : undefined;
  const updateData = !sameHandoutRows(previous,expected);
  if (dryRun || (!updateData && !change?.requests.length)) return;
  const requests: object[] = [];
  if (updateData) {
    const sheetId = existing?.sheetId ?? randomInt(1, 2 ** 31 - 1);
    if (!existing && grids.some(grid => grid.sheetId === sheetId)) throw Error("Shared handout grid conflict. Retry.");
    const height = Math.max(previous.length,expected.length);
    const width = table.header.length;
    if (!existing) {
      requests.push({addSheet:{properties:{sheetId, title:tab, hidden:true,
        gridProperties:{frozenRowCount:1, rowCount:Math.max(2,height), columnCount:width}}}});
    } else {
      const {rowCount,columnCount} = existing.gridProperties;
      if (height > rowCount) requests.push({appendDimension:{sheetId,dimension:"ROWS",length:height-rowCount}});
      if (width > columnCount) requests.push({appendDimension:{sheetId,dimension:"COLUMNS",length:width-columnCount}});
    }
    requests.push({updateCells:{range:{sheetId,startRowIndex:0,endRowIndex:height,startColumnIndex:0,endColumnIndex:width},
      rows:expected.map(line => ({values:line.map(value => value == null || value === "" ? {} :
        {userEnteredValue:typeof value === "number" ? {numberValue:value} : {stringValue:value}})})), fields:"userEnteredValue"}});
  }
  requests.push(...(change?.requests??[]));
  await writeFormulaBatch(token, requests, destination);
  if (updateData && !sameHandoutRows(await readHandout(token,destination,table.header.length), expected))
    throw Error("Shared layout handout readback mismatch.");
  if (change?.requests.length && roster) {
    const check = (await readHandoutStructure(token,destination)).roster;
    if (!check || check.namedRangeId !== roster.namedRangeId || check.range.startRowIndex!==roster.range.startRowIndex ||
      check.range.endRowIndex!==change.newEnd) throw Error("Could not verify the shared roster range.");
    checkRosterReadback(visible,await readRosterRows(token,destination,check.range),change.desired,ids.length);
  }
}
