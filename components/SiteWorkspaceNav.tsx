"use client";

import { useRouter } from "next/navigation";
import Wordmark from "./Wordmark";
import "./site-workspace.css";

type Program = "acquisition" | "distributed" | "tracker";

export default function SiteWorkspaceNav({ current, both, view }: {
  current: Program;
  both: boolean;
  view?: "map" | "list";
}) {
  const router = useRouter();
  if (!both && current === "distributed") return <Wordmark view={view}/>;
  return <nav className="site-program-nav" aria-label="Site programs">
    <Wordmark level="p" view={view} platform/>
    {both && <select className="secondary site-program-select" aria-label="Site program" value={current}
      onChange={event => router.push(event.target.value === "tracker" ? "/tracker" : event.target.value === "acquisition" ? "/acquisition" : "/")}>
      <option value="distributed">Distributed Sites</option>
      <option value="acquisition">Site acquisition</option>
      <option value="tracker">Site tracker</option>
    </select>}
  </nav>;
}
