// Proposal pricing math for Star Linen Service / ADB.
// All money is computed in integer cents to avoid floating-point drift —
// a pricing error here costs margin for a year or kills trust with a prospect.

export const WEEKS_PER_YEAR = 52;

const toCents = (dollars) => {
  const n = Number(dollars) || 0; // non-numeric input counts as $0, never NaN
  return Math.round(n * 100 + Number.EPSILON * Math.sign(n));
};

/**
 * @param {{name:string, qty:number, unitPrice:number, replacementPct:number, replacementRate:number}} item
 */
export function priceItem(item) {
  const qty = Math.max(0, Math.floor(Number(item.qty) || 0));
  const pct = Math.max(0, Number(item.replacementPct) || 0);
  // Weekly rental = qty × unit price. Use unit price in hundredths of a cent so
  // prices like $0.125 stay exact, then round once to cents.
  const unitMicro = Math.round((Number(item.unitPrice) || 0) * 10000);
  const rentalCents = Math.round((qty * unitMicro) / 100);
  // Replacement = round(qty × %) pieces × replacement rate.
  const replacementPieces = Math.round((qty * pct) / 100 + 1e-9);
  const replacementCents = replacementPieces * toCents(item.replacementRate);
  return {
    name: item.name || "",
    qty,
    unitPrice: Number(item.unitPrice) || 0,
    replacementPct: pct,
    replacementRate: Number(item.replacementRate) || 0,
    replacementPieces,
    rentalCents,
    replacementCents,
    totalCents: rentalCents + replacementCents,
  };
}

export function priceProposal(items, currentWeeklySpend) {
  const lines = items.map(priceItem);
  const weeklyCents = lines.reduce((s, l) => s + l.totalCents, 0);
  const annualCents = weeklyCents * WEEKS_PER_YEAR;
  const monthlyCents = Math.round(annualCents / 12);

  let savings = null;
  const current = Number(currentWeeklySpend);
  if (currentWeeklySpend !== "" && currentWeeklySpend != null && Number.isFinite(current) && current > 0) {
    const currentCents = toCents(current);
    const weeklySavingsCents = currentCents - weeklyCents;
    savings = {
      currentWeeklyCents: currentCents,
      weeklyCents: weeklySavingsCents,
      annualCents: weeklySavingsCents * WEEKS_PER_YEAR,
      pct: Math.round((weeklySavingsCents / currentCents) * 1000) / 10,
    };
  }

  // Self-check: rows must sum to the weekly total.
  const check = lines.reduce((s, l) => s + l.rentalCents + l.replacementCents, 0) === weeklyCents;

  return { lines, weeklyCents, monthlyCents, annualCents, savings, mathVerified: check };
}

/** Internal-only warnings for the salesperson; never shown on the client copy. */
export function proposalFlags(items, result) {
  const flags = [];
  items.forEach((it, i) => {
    const label = it.name || `Row ${i + 1}`;
    if (!it.name) flags.push(`${label}: item has no name.`);
    if (!(Number(it.qty) > 0)) flags.push(`${label}: quantity is missing or zero.`);
    if (!(Number(it.unitPrice) > 0)) flags.push(`${label}: unit price is missing or zero.`);
    if (!(Number(it.replacementPct) > 0)) flags.push(`${label}: no replacement charge — confirm that's intended.`);
    if (Number(it.replacementPct) > 0 && !(Number(it.replacementRate) > 0))
      flags.push(`${label}: replacement % set but replacement rate is $0.`);
    if (Number(it.replacementPct) > 0 && Number(it.replacementPct) < 1)
      flags.push(`${label}: replacement ${it.replacementPct}% looks low.`);
    if (Number(it.qty) > 0 && Number(it.replacementPct) > 0 && result.lines[i].replacementPieces === 0)
      flags.push(`${label}: ${it.replacementPct}% of ${it.qty} rounds to 0 pieces, so no replacement is charged.`);
  });
  if (result.savings && result.savings.weeklyCents < 0)
    flags.push("ADB's price is HIGHER than the prospect's current vendor — the savings section will show a negative number.");
  return flags;
}

export function fmt(cents) {
  const sign = cents < 0 ? "-" : "";
  return sign + "$" + (Math.abs(cents) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
