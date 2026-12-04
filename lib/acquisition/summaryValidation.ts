import { z } from "zod";
import { publicationStatuses, publicationUses } from "./publication";

export const cleanSummaryText = (max:number) => z.string().min(1).max(max).refine(s =>
  s === s.trim() && !/[@<>\r\n\t$£€¥\0]|(?:https?:\/\/|www\.)|(?:\b(?:asking price|landlord|broker contact|listing price)\b)|(?:\b\d{3}[-.\s]\d{3}[-.\s]\d{4}\b)/i.test(s));

export const summaryProjection = z.strictObject({
  name:cleanSummaryText(400), address:cleanSummaryText(500).nullable().optional(),
  market:cleanSummaryText(120),uses:z.array(z.enum(publicationUses)).max(8),sourceStatus:z.enum(publicationStatuses).nullable(),
});
