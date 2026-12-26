// Edge cases found by Jhon Doe, our AI test agent (Dec 2026), for the part of ListHawk that runs in the browser.
// Run with:  node --test tests/*.test.mjs
import {test} from "node:test";
import assert from "node:assert/strict";
import * as LC from "../core.js";
import * as LS from "../store.js";

class Box { constructor() { this.m = new Map(); } get length() { return this.m.size; } key(i) { return [...this.m.keys()][i]; }
  getItem(k) { return this.m.has(k) ? this.m.get(k) : null; } setItem(k, v) { this.m.set(k, String(v)); } removeItem(k) { this.m.delete(k); } }

test("two tabs keep each other's listings", async () => {
  const box = globalThis.localStorage = new Box();
  const other = await import("../store.js?tab=2");
  const a = LS.load();
  a.listings.push({id: "old", title: "old"}, {id: "gone", title: "x"}); a.watch.push({id: "w1"}); assert.ok(LS.save(a));
  const b = other.load();
  b.listings.unshift({id: "two", title: "From tab two"}); b.listings = b.listings.filter(x => x.id !== "gone"); b.watch.push({id: "w2"}); other.save(b);
  a.listings.unshift({id: "one", title: "From tab one"}); LS.save(a);
  assert.deepEqual(LS.load().listings.map(x => x.id).sort(), ["old", "one", "two"]);
  assert.deepEqual(LS.load().watch.map(x => x.id).sort(), ["w1", "w2"]);
  assert.ok(other.sync(b)); assert.equal(b.listings.length, 3); assert.ok(!other.sync(b));
  assert.ok(box.length);
});

test("phone numbers and emails are hidden however they are written", () => {
  for (const t of ["98765.43210", "98765,43210", "9 8 7 6 5 4 3 2 1 0", "9876-543-210", "98765_43210", "९८७६५४३२१०", "wa.me/919876543210", "t.me/asha_rao",
    "asha (at) gmail.com", "asha at gmail dot com", "2345\u00a06789\u00a00107", "+91 98765 43210"]) {
    const s = LC.hide("Call " + t + " today");
    assert.match(s, /hidden\]/, t); assert.ok(!s.includes(t), s); assert.match(s, /^Call .* today$/);
  }
  for (const t of ["Price 12,000, size 120 x 60 x 75", "Used 2 years, 3 owners, 45000 km", "Meet at the station at 5", "Model 2019 2020 2021"]) assert.equal(LC.hide(t), t);
});

test("Indian scripts and emoji keep their joiners", () => {
  for (const t of ["क्\u200dष अच्छा है", "\u{1F468}\u200d\u{1F469}\u200d\u{1F467} sofa", "അവന്\u200d നല്ലത്"]) {
    assert.equal(LC.hide(t), t); assert.ok(!LC.safetyCheck(t).flags.some(f => f.id === "hidden"));
  }
  assert.ok(LC.safetyCheck("send o\u200dtp").flags.some(f => f.id === "hidden"));
});

test("lakh, k and /- prices", () => {
  for (const [t, p] of [["Sofa ₹1.5 lakh", "150000"], ["Bike Rs 85k", "85000"], ["$1.2k tv", "1200"], ["Rs 500 off! now Rs 4500", "4500"], ["Table 12,000/-", "12000"],
    ["Car 2.5L", "250000"], ["Desk ₹1,20,000", "120000"], ["Chair $45.50", "45.50"], ["900 rs lamp", "900"], ["Rs 500 kettle", "500"], ["Rs 2000 large box", "2000"]])
    assert.equal(LC.parsePasted(t).price, p, t);
});

test("common Indian scams are flagged, honest text isn't", () => {
  for (const t of ["I am in the army, posted at Pune, my driver will bring it after payment", "Please pay 500 token by GPay to hold it", "Send me the O T P you received", "ओटीपी भेजो"])
    assert.notEqual(LC.safetyCheck(t).level, "low", t);
  for (const t of ["Crypto book for sale, like new", "Army green jacket, good condition", "Wooden table, pick up any evening"]) assert.equal(LC.safetyCheck(t).level, "low", t);
});
