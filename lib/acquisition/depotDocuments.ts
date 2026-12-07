export type DepotDocumentStatus = "needs_review" | "queued" | "processing" | "extracted" | "unavailable" | "unsupported" | "revoked";
export type DepotRegion = {kind:"identity"|"plan"|"parking"|"service"|"power"|"access"|"charging"; text:string; basis?:"source"|"reviewed"; box:[number,number,number,number]};
export type DepotDocumentPage = {page:number;width:number;height:number;source:"text"|"ocr"|"image";match:"matched"|"unresolved";imageHref:string|null;reviewRationale?:string;regions:DepotRegion[]};
export type DepotDocumentView = {id:string;siteId:string;resultId:string|null;title:string;origin:"source"|"archive"|"publisher";matchBasis:string|null;
  viewerRequestObservedAt?:string;status:DepotDocumentStatus;reason:string|null;sourceDate:string|null;sourceHref:string|null;documentHref:string|null;
  premises:string;sourceLabel:string;revision:string;rightsBasis:string|null;pages:DepotDocumentPage[]};
