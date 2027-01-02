import { reviewLink } from "@/lib/reviewNavigation";
import { spacesMapHref, type SpaceCatalog } from "@/lib/spaces/mapCatalog";

type Props = {
  id: string;
  gap?: NonNullable<SpaceCatalog["gaps"]>[string];
  retry: () => void;
};

export function MissingSpaceSite({ id, gap, retry }: Props) {
  const entry = gap && typeof gap.reason === "string" ? gap : undefined;
  return (
    <div data-testid="missing-space-site">
      <div role="status">
        <h4>{entry?.name || "Layout unavailable"}</h4>
        <p>{entry?.reason ?? "This link has no current map entry. Check the site in the list or refresh Spaces."}</p>
      </div>
      <button type="button" className="paper-btn" onClick={retry}>Refresh Spaces</button>{" "}
      {entry && (
        <a className="text-link" href={reviewLink("/space-review", { site: id, panel: "space-options" }, spacesMapHref(id))}>
          Review site evidence
        </a>
      )}
    </div>
  );
}
