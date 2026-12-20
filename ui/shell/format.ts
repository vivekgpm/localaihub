/** Formats integer paise using Indian locale grouping (lakh/crore, Spec §10). */
export function formatInrFromPaise(paise: number): string {
  const rupees = paise / 100;
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(rupees);
}

/** Formats integer micro-USD (1 USD = 1_000_000 micros) for audit/cost display. */
export function formatUsdFromMicros(micros: number): string {
  return `$${(micros / 1_000_000).toFixed(6)}`;
}
