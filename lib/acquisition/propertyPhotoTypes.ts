export const photoCategories = ["Approach", "Circulation", "Power", "Flood exposure", "Layout", "Building", "Other"] as const;
export const maxPropertyPhotoBytes = 4 * 1024 * 1024;
export type PropertyPhotoSource = {system:string; key:string; revision:string; label:string};
export type PropertyPhoto = {
  id:string; category:string; caption:string; attribution:string; observedOn:string|null;
  recordedAt:string; recordedBy:string; width:number; height:number;
  sourceSystem:string; sourceKey:string; sourceRevision:string;
};
export type PropertyPhotoPage = {photos:PropertyPhoto[]; sources:PropertyPhotoSource[]; next:string|null; canUpload:boolean; projectScoped:boolean; canManageReuse:boolean};
