# UX review, 10 Dec 2026

Read-only walk at desktop 1920px and phone 390×844. Each finding stays reachable: nothing is removed. Stored records, the workbook, and write endpoints stay unchanged. Visit status on the card is derived for display.

## 1. Shared foundations

| Finding | Change |
| --- | --- |
| D1 map blank / slow, header count flicker | Map skeleton until the first idle frame. Scope counts use the saved market before the address updates, so the header does not flash All markets and then the saved city. |
| D2 names and the loud Ask button | One short name per nav item, with a tooltip for the longer name. Ask uses the secondary pill. |
| D6 mixed money | One formatter: compact `$2.1M` / `$2.95M` / `$699K`, full `$2,100,000`, no cents on totals. Rates under $1,000 keep cents. |
| D7 “ChatGPT photo review” | Visible label is “Photo review”. |
| D14 five empty phrases | Site figures use “Not on file”, with the next step in a smaller line. |
| P8 “Loading…” | Visit and activity use skeletons and a timeout message. |
| Sign-in | Larger card, stronger field borders, access mailto. Covered in phase 6. |

## 2. Navigation and scope

| Finding | Change |
| --- | --- |
| D2 / P3 active nav | The highlighted item is the view you are in. Map/List hides on My work, Review, and NDAs. Clicking the current Pipeline or Explore item returns to that map and closes Compare. |
| D3 / D17 / P14 market scope | Shortlist and Review keep the market already on screen. The shortlist heading names that market. |
| D17 / P15 shortlist chrome | The shortlist keeps the app nav, a breadcrumb back to the previous map or list, and the same money format. |
| D20 exit review | Exit restores the previous map or list and closes a leftover Compare overlay. |
| P13 list and sheet | Choosing List closes the open site sheet. |
| D18 / P14 Compare count | Compare mode shows a selected-count bar from zero, and the Compare tab is highlighted. Propose drop sits in More. |

## 3. Site card

| Finding | Change |
| --- | --- |
| D5 / P6 hierarchy | A summary strip above the tabs: stage, ask, EBITDA, cost per charge, next step, and a tappable contact. The drawing sits below the brief. |
| D6 stated vs normalized | The strip and snapshot name Stated or Normalized. A caption points at the Financials recast. |
| D7 site fit | The fit tab leads with a stall verdict. The narrative is behind Read the assessment. “1 space” when there is one. |
| D8 market footnotes | Unchanged structure. Empty readings use “Not on file”. |
| D9 financial headings | The purchase question is sentence-case serif. Retained cash and the shortfall have one-line definitions. |
| D10 visit vs activity | The Visit tab shows the latest visit line from the activity log beside the fieldwork register, without writing either record. |
| D11 / P10 destructive actions | Drop and Mark duplicate sit under Deal changes, with a note that a reviewer confirms the drop. Verified checks are a list. |
| D12 activity | Loading skeleton. Filters stay as they are. |
| D13 / D14 sparse and full cards | The same strip and empty phrase. An empty photo frame becomes one line. |
| P9 dense fit and financials | Narrative collapses. The purchase question no longer stacks as five lines of capitals. |
| P11 sparse phone | Empty image box drops to a line. Missing figures use Not on file. |

## 4. List and Compare

| Finding | Change |
| --- | --- |
| D15 columns and clipping | Default columns are Site, Stage, Asking, Cost per charge, Waiting on, and Next action. Every other column stays in Columns. Wrapped cells clamp to three lines; the full text stays on the tooltip. |
| D16 chips | “nothing” displays as “None”. |
| D18 Compare layout | Fixed columns for two to four sites, word wrap on spaces, and the measure column stays put. |
| P12 phone rows | Cost shows the figure, links sit under Site links, and the checkbox label is a 44px target. |

## 5. Phone

| Finding | Change |
| --- | --- |
| P1 header | Ask and NDAs stay in the menu. The header title row collapses after the sheet or list scrolls. |
| P2 nav | The workspace nav pins to the bottom so My work and Review stay on screen. |
| P3 active item | Same as phase 2. |
| P4 two map summaries | Mapped count and the map key share one row. |
| P5 half sheet | A site opens full height on a phone, with Map in the card to peek the map again. |
| P7 tabs | Tabs wrap at 44px in the same scroll as the card. |
| P13 / P14 | List closes the sheet. Review is one row. Compare count stays sticky. |

## 6. Visual polish

Warm palette and serif titles stay. Secondary text darkens for contrast. Nearby sites and pin prices stay readable. The sign-in card fills more of the screen and “Ask Jaideep for access” is a mailto link.
