import { clearPreview } from "@/lib/spaces/mapView";
import { useEffect, useMemo, useState } from "react";
import { rememberSearch } from "@/lib/navSearch";

type Draft = { site: string; from: string; ids: string[] | null };
type Undo = { site: string; mix: string; last: string; steps: string[][] };

export function useCombinationLink(site: string, query: string) {
  const params = useMemo(() => new URLSearchParams(query), [query]);
  const [pending, setPending] = useState<Draft>();
  const [undo, setUndo] = useState<Undo>();
  useEffect(() => { setPending(value => value?.site === site && value.from === query ? value : undefined); }, [site, query]);
  const local = pending?.site === site && pending.from === query ? pending : undefined;
  const ids = useMemo(() => local ? local.ids : params.get("combine") === "1" ? params.getAll("part") : null, [local, params]);
  const signature = JSON.stringify(ids);
  const currentMix = params.get("mix") || "";
  const history = undo?.site === site && undo.mix === currentMix && undo.last === signature ? undo.steps : [];

  function write(next: string[] | null, startingMix?: string) {
    const url = new URL(window.location.href);
    url.searchParams.delete("part");
    clearPreview(url.searchParams);
    if (next) {
      url.searchParams.set("combine", "1");
      for (const part of next) url.searchParams.append("part", part);
      if (startingMix) url.searchParams.set("mix", startingMix);
      url.searchParams.delete("spaceLayout");
      url.searchParams.delete("rowTrial");
    } else {
      url.searchParams.delete("combine");
    }
    setPending({ site, from: query, ids: next });
    window.history.replaceState(null, "", url);
    rememberSearch(url.pathname + url.search);
  }

  function change(next: string[]) {
    if (!ids || signature === JSON.stringify(next)) return;
    setUndo({ site, mix: currentMix, last: JSON.stringify(next), steps: [...history, ids] });
    write(next);
  }

  return {
    ids, change, canUndo: history.length > 0,
    begin(next: string[], mix?: string) { setUndo(undefined); write(next, mix); },
    end() { setUndo(undefined); write(null); },
    undo() {
      const next = history.at(-1);
      if (!next) return;
      setUndo({ site, mix: currentMix, last: JSON.stringify(next), steps: history.slice(0, -1) });
      write(next);
    },
  };
}
