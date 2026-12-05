import { z } from "zod";

const id = z.uuid().transform(value => value.toLowerCase());
const revision = z.number().int().nonnegative().max(2147483647);
const linkRevision = revision.refine(value => value > 0);
const displayText = (max: number) => z.string().trim().min(1).max(max).refine(value => !value.includes("\0"));

const selection = { siteId: id, photoId: id, expectedRevision: revision };

export const photoReuseCommand = z.discriminatedUnion("action", [
  z.strictObject({
    ...selection, action: z.literal("publish"), linkRevision,
    rightsBasis: z.enum(["owned", "permitted"]),
    displayCaption: displayText(480), displayCredit: displayText(220),
  }),
  z.strictObject({ ...selection, action: z.literal("withdraw"), linkRevision: linkRevision.nullable() }),
]);

export type PhotoReuseCommand = z.infer<typeof photoReuseCommand>;
export type PhotoReuseState = {
  revision: number;
  linkRevision: number | null;
  targetName: string | null;
  shared: boolean;
  hasRelease: boolean;
  canShare: boolean;
  catalogAvailable?: boolean;
};
export type SharedPropertyPhoto = {
  id: string;
  category: string;
  caption: string;
  attribution: string;
  observedOn: string | null;
  width: number;
  height: number;
};
export type SharedPropertyPhotoPage = { photos: SharedPropertyPhoto[]; next: string | null };
