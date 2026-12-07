import {getUsers} from "@/lib/users";
import {canReadPrivateAcquisitionSources} from "@/lib/acquisition/serverAccess";
import {withSql} from "@/lib/actions/db";
import {jsonError,jsonOk} from "@/lib/actions/http";
import {InputError} from "@/lib/actions/text";
import {assertEventsWritable,ProductionWriteRefused} from "@/lib/changes/guard";
import {previewDatabaseWriteResponse} from "@/lib/preview/block";
import {machineImportRole} from "@/lib/acquisition/continuousIntake";
import {deskCommand} from "@/lib/acquisition/depotDeskTypes";
import {runDeskCommand} from "@/lib/acquisition/depotDeskStore";
import {workerCredential} from "./depot-documents";
import {readBody} from "./workspace";

export async function POST(request:Request) {
  const baseline=machineImportRole(request)==="baseline";
  if(!baseline && !workerCredential(request)) return jsonError("A source custodian is required.",403);
  const release=request.headers.get("X-Acquisition-Release");
  if(!release || !/^[a-f0-9]{40}$/.test(release) || release!==process.env.VERCEL_GIT_COMMIT_SHA) return jsonError("The deployed release changed.",409);
  const blocked=previewDatabaseWriteResponse();if(blocked) return blocked;
  try {
    const parsed=deskCommand.safeParse(await readBody(request));
    if(!parsed.success) return jsonError("The desk assessment request is invalid.",400);
    const cmd=parsed.data;
    const workerAction=cmd.action==="claimDeskCheck" || cmd.action==="finishDeskCheck";
    if(!baseline && !workerAction) return jsonError("A source custodian is required.",403);
    const readers=cmd.action==="inspectDesk" || (cmd.action==="deskReader" && cmd.allowed) ? [cmd.reader]
      : cmd.action==="previewDeskPatch" || cmd.action==="patchDesk"
      ? cmd.changes.flatMap(c=>c.patch.kind==="work-order"?[c.patch.reader]:[]) : [];
    for(const reader of new Set(readers)) {
      const principal=getUsers().find(u=>u.u===reader);
      if(!principal || !canReadPrivateAcquisitionSources({u:principal.u,role:principal.role,actionRole:principal.actionRole??"viewer"}))
        return jsonError("An existing private source reader is required.",403);
    }
    if(workerAction || cmd.action==="patchDesk" || cmd.action==="saveDesk" || cmd.action==="deskReader") assertEventsWritable();
    return jsonOk(await withSql(sql=>runDeskCommand(sql,parsed.data)));
  } catch(error) {
    if(error instanceof InputError) return jsonError(error.message,error.status);
    if(error instanceof ProductionWriteRefused) return jsonError("The current database is unavailable for changes.",403);
    return jsonError("Desk research is temporarily unavailable.",503);
  }
}
