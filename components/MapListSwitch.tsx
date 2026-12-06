"use client";

import { List, Map } from "lucide-react";

export type WorkspaceView = "map" | "list";

type Props = {
  value: WorkspaceView | null;
  onChange: (view: WorkspaceView) => void;
  className?: string;
};

export function MapListSwitch({ value, onChange, className = "" }: Props) {
  return <div className={`funnel-switch map-switch ${className}`.trim()} role="group" aria-label="Map or list">
    <button className={value === "map" ? "chip on" : "chip"} type="button" aria-pressed={value === "map"} onClick={() => onChange("map")}>
      <Map size={14} aria-hidden="true" /> Map
    </button>
    <button className={value === "list" ? "chip on" : "chip"} type="button" aria-pressed={value === "list"} onClick={() => onChange("list")}>
      <List size={14} aria-hidden="true" /> List
    </button>
  </div>;
}

export default MapListSwitch;
