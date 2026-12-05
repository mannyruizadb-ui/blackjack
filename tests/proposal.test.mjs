import { test } from "node:test";
import assert from "node:assert/strict";
import { priceItem, priceProposal, proposalFlags, fmt } from "../public/js/proposal.js";

test("rental + replacement per item", () => {
  // 500 napkins @ $0.18, 2% replacement @ $1.00 → 90.00 + 10 pcs × 1.00 = 100.00
  const r = priceItem({ name: "Napkins", qty: 500, unitPrice: 0.18, replacementPct: 2, replacementRate: 1 });
  assert.equal(r.rentalCents, 9000);
  assert.equal(r.replacementPieces, 10);
  assert.equal(r.replacementCents, 1000);
  assert.equal(r.totalCents, 10000);
});

test("replacement pieces round to nearest whole piece", () => {
  assert.equal(priceItem({ qty: 130, unitPrice: 0.1, replacementPct: 2, replacementRate: 1 }).replacementPieces, 3); // 2.6
  assert.equal(priceItem({ qty: 120, unitPrice: 0.1, replacementPct: 2, replacementRate: 1 }).replacementPieces, 2); // 2.4
  assert.equal(priceItem({ qty: 125, unitPrice: 0.1, replacementPct: 2, replacementRate: 1 }).replacementPieces, 3); // 2.5
});

test("float-unfriendly prices stay exact", () => {
  // 3 × 0.1 would be 0.30000000000000004 in floats
  assert.equal(priceItem({ qty: 3, unitPrice: 0.1 }).rentalCents, 30);
  assert.equal(priceItem({ qty: 7, unitPrice: 0.125 }).rentalCents, 88); // 0.875 → 0.88
  assert.equal(priceItem({ qty: 1000, unitPrice: 0.035 }).rentalCents, 3500);
});

test("weekly, monthly, annual totals", () => {
  const r = priceProposal([
    { name: "Napkins", qty: 500, unitPrice: 0.18, replacementPct: 2, replacementRate: 1 },
    { name: "Bar towels", qty: 300, unitPrice: 0.12, replacementPct: 3, replacementRate: 0.75 },
  ]);
  // towels: 36.00 + 9 × 0.75 = 42.75 ; weekly = 142.75
  assert.equal(r.weeklyCents, 14275);
  assert.equal(r.annualCents, 14275 * 52);
  assert.equal(r.monthlyCents, Math.round((14275 * 52) / 12));
  assert.equal(r.mathVerified, true);
  assert.equal(r.savings, null);
});

test("savings only when current spend given", () => {
  const items = [{ name: "Mats", qty: 10, unitPrice: 5, replacementPct: 0, replacementRate: 0 }];
  assert.equal(priceProposal(items, "").savings, null);
  const s = priceProposal(items, 60).savings;
  assert.equal(s.weeklyCents, 1000);
  assert.equal(s.annualCents, 52000);
  assert.equal(s.pct, 16.7);
});

test("flags catch missing data and negative savings", () => {
  const items = [{ name: "", qty: 0, unitPrice: 0, replacementPct: 0.5, replacementRate: 0 }];
  const flags = proposalFlags(items, priceProposal(items, 1));
  assert.ok(flags.some((f) => f.includes("no name")));
  assert.ok(flags.some((f) => f.includes("quantity")));
  assert.ok(flags.some((f) => f.includes("looks low")));
  const items2 = [{ name: "Mats", qty: 10, unitPrice: 5, replacementPct: 0, replacementRate: 0 }];
  assert.ok(proposalFlags(items2, priceProposal(items2, 20)).some((f) => f.includes("HIGHER")));
});

test("non-numeric replacement rate counts as $0, not NaN", () => {
  const r = priceItem({ name: "Mats", qty: 10, unitPrice: 5, replacementPct: 10, replacementRate: "abc" });
  assert.equal(r.replacementCents, 0);
  assert.equal(r.totalCents, 5000);
});

test("currency format", () => {
  assert.equal(fmt(123456), "$1,234.56");
  assert.equal(fmt(-500), "-$5.00");
});
