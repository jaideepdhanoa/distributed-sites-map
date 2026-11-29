// A deliberately invented one-acre lot with 6,000 square feet of floor area.
export function sampleTerms(priced) {
  const floorArea = 6000;
  const pricePerSquareFoot = 20;
  const asking = priced ? floorArea * pricePerSquareFoot : null;
  return {
    asking_price: asking,
    asking_price_display: priced ? new Intl.NumberFormat("en-US", {
      style: "currency", currency: "USD", maximumFractionDigits: 0,
    }).format(asking) : null,
    land_acres: priced ? 1 : null,
    price_per_acre: asking,
  };
}

// Reserved high-numbered ID for tests of the production format.
export const fixtureSiteId = "PIPE-PHX-9401";
