import { randomInt } from "node:crypto";
import { columnLetters, SPREADSHEET_ID } from "../lib/changes/mirror";
import { sheetBatchUrl, sheetsFetch } from "../lib/changes/sheetTable";
import { sharedAcquisitionTable } from "../lib/selection/sharedAcquisition";
import type { SelectionRow } from "../lib/selection/screen";
import { readGrids, writeFormulaBatch } from "./power-sheet-read";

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

export async function mirrorSharedLayoutHandout(token: string, destination: string, rows: readonly SelectionRow[], dryRun: boolean) {
  if (!/^[\w-]+$/.test(destination) || destination === SPREADSHEET_ID) throw Error("Invalid shared handout destination.");
  const table = sharedAcquisitionTable(rows, new URL("https://distributedsites.com"));
  const expected = [table.header, ...table.rows];
  const grids = await readGrids(token, destination);
  const existing = grids.find(grid => grid.title === tab);
  const previous = existing ? await readHandout(token,destination,existing.columnCount) : [];
  if (existing && (!existing.hidden || !sameHandoutRows(previous.slice(0,1), [table.header]))) {
    throw Error("The shared layout data tab must be hidden with its expected header. The existing data was preserved.");
  }
  if (sameHandoutRows(previous, expected) || dryRun) return;

  const sheetId = existing?.sheetId ?? randomInt(1, 2 ** 31 - 1);
  if (!existing && grids.some(grid => grid.sheetId === sheetId)) throw Error("Shared handout grid conflict. Retry.");
  const height = Math.max(previous.length,expected.length);
  const width = table.header.length;
  const requests: object[] = [];
  if (!existing) {
    requests.push({addSheet:{properties:{sheetId, title:tab, hidden:true,
      gridProperties:{frozenRowCount:1, rowCount:Math.max(2,height), columnCount:width}}}});
  } else {
    if (height > existing.rowCount) requests.push({appendDimension:{sheetId,dimension:"ROWS",length:height-existing.rowCount}});
    if (width > existing.columnCount) requests.push({appendDimension:{sheetId,dimension:"COLUMNS",length:width-existing.columnCount}});
  }
  requests.push({updateCells:{range:{sheetId,startRowIndex:0,endRowIndex:height,startColumnIndex:0,endColumnIndex:width},
    rows:expected.map(line => ({values:line.map(value => value == null || value === "" ? {} :
      {userEnteredValue:typeof value === "number" ? {numberValue:value} : {stringValue:value}})})), fields:"userEnteredValue"}});
  await writeFormulaBatch(token, requests, destination);
  if (!sameHandoutRows(await readHandout(token,destination,width), expected)) throw Error("Shared layout handout readback mismatch.");
}
