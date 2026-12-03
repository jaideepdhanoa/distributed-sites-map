import { reviewLink } from "../reviewNavigation";

export function reviewedSpaceHref(site: string, origin: string) {
  return reviewLink("/space-review", {site, panel:"space-options"}, origin);
}
