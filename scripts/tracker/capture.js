// Run once in the original trusted tracker tab. Nothing is sent off-device.
(() => {
  "use strict";
  if (!document.getElementById("addForm") || !document.getElementById("outlookBody") ||
      !document.getElementById("needEditor")) throw Error("Open the original tracker tab.");
  const result = {
    format: "tracker-capture-1", capturedAt: new Date().toISOString().replace("Z", "+00:00"),
    storage: {}, memory: {}, drafts: [], warnings: []
  };
  // A missing storage key stays null. An inaccessible one is absent with a warning.
  for (const key of ["siteAcqTracker_v8", "siteAcqTracker_v8_ver", "siteAcqNeeds_v2", "siteAcqOutlook_v2"]) {
    try { result.storage[key] = localStorage.getItem(key); }
    catch { result.warnings.push("Unavailable storage key " + key); }
  }
  for (const [name, read] of [
    ["sites", () => sites], ["needs", () => needs], ["outlook", () => outlookRows],
    ["editingId", () => editingId], ["useMemory", () => useMemory]
  ]) {
    try { result.memory[name] = JSON.parse(JSON.stringify(read())); }
    catch { result.warnings.push("Unavailable live value " + name); }
  }
  // Preserve potentially uncommitted values separately. Never replay events or execute handlers.
  for (const section of ["addForm", "editForm", "needEditor", "sitesTableBody", "outlookBody"]) {
    const root = document.getElementById(section);
    if (!root) continue;
    for (const el of root.querySelectorAll("input,select,textarea")) {
      if (!["text","date","number","range","checkbox","textarea","select-one"].includes(el.type) &&
          !(el.type === "hidden" && el.id === "editId")) continue;
      const row = el.closest("tr");
      result.drafts.push({
        section, field: el.id, row: row?.sectionRowIndex, label: row?.cells[1]?.textContent,
        column: el.closest("td")?.cellIndex, month: el.dataset.month,
        market: el.dataset.market, measure: el.dataset.type,
        value: el.type === "checkbox" ? el.checked : el.value
      });
    }
  }
  const body = new Blob([JSON.stringify(result)], {type:"application/json"});
  const link = document.createElement("a");
  link.href = URL.createObjectURL(body);
  link.download = "tracker-capture-" + Date.now() + ".json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
})();
