# Acquisition navigation and site cards

## Delivery plan

1. Add a signed-in Acquisition shortlist destination to the main navigation and keyboard search. Use the canonical all-market commercial view. Label the ordinary pipeline list by market and expose the scope inherited from a list on Selection review.
2. Group Spaces with the map tools. Start with the filtered pipeline sites, provide an explicit way to browse the full catalog, and preserve the selected site and camera when returning. Keep review return links and existing drawing controls. Make Nearby sites respond to phone and desktop widths.
3. Give site records a concise acquisition recommendation, a next step and its owner and review date. Bring section navigation into the first screen. Separate recorded activity and workflow actions from commercial instructions. State which charging option a finding concerns and distinguish a workbook estimate from measured fit. Contain aerial thumbnails in their frames.
4. Exercise the home, search, scoped list, map return and record paths at desktop, tablet and phone sizes using synthetic records. Run the project checks and inspect preview layouts before squash-merge. Verify the same journeys on the signed-in production site after deploy.

The shortlist results redesign is tracked in PR #220. Reuse it when reconciling this release. The changes in this plan affect presentation and navigation. Commercial entries, decisions, access controls and model inputs retain their existing sources.

## Automatic acquisition shortlist

An available primary purchase qualifies for diligence when a drawn layout of at least four stalls can match the depot cost per completed charge. For each layout the app checks the asking price at the central utility estimate, then the purchase price that reaches depot cost at that estimate. It can include an offer up to 35% below the current comparable property ask. If that price range only works at the lower end of the scoped utility estimate, the shortlist identifies the required utility budget. Existing cases that work at modeled terms can appear with the asking price marked for confirmation. Historical prices, package allocations and restricted offers do not establish a discount from a current property ask.

Within each site the strongest qualifying terms take priority, then the largest qualifying drawn layout. The shortlist shows sites at current terms first, followed by those requiring price negotiation and then those requiring lower utility cost. The asking price stays on the record. The displayed maximum offer is capped at that ask. A reviewer can open the selected layout and try other purchase and utility amounts at the same stall count, utilization, retained income and financing assumptions.

Utility costs include the customer’s share of the upgrade and any priced controls or operating impacts. A scoped lower and higher estimate sets the central midpoint. An older workbook case has a base allowance and a 50% higher stress. It supplies no lower estimate for admission. The register supplies transaction availability, evidence and the next check. Show qualifying sites with an open drop recommendation as conditional on the shortlist. Display the concern and link to the review. An approved drop removes the site. Sold, withdrawn and parked sites stay outside the shortlist.

Run the acquisition rule tests in `tests/list` and the desktop and phone shortlist and charging journeys in `e2e`. The signed-in publication check reconciles the commercial register, map, shortlist and charging editor.
