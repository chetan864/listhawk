// Fair Return: the rental record and settling a problem. Run: node --test server/tests/*.test.mjs
import test from "node:test"; import assert from "node:assert/strict";
import {purge, DAY} from "../worker.js"; import {MAX_STEPS} from "../rental.js"; import {world, drill} from "./world.mjs";
const eq = assert.equal, pic = n => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, n)]).toString("base64");
const HAND = {do: "handover", note: "Small scratch on the handle. Case and 12 bits.", deposit: 1000, ends: "2027-01-02", photos: [pic(1), pic(2)]};
async function pair(listing = drill) {
  const w = world(), ravi = await w.join("ravi"), meena = await w.join("meena"), l = await w.call(ravi, "POST", "/listings", listing), T = (await w.call(meena, "POST", "/threads", {listingId: l.id, body: "Can I rent it?"})).threadId;
  const get = who => w.call(who, "GET", "/threads/" + T), act = async (who, b, rev) => { const r = b.do === "handover" ? undefined : rev ?? (await get(who)).rental?.rev; return w.call(who, "POST", `/threads/${T}/rental`, {rev: r, ...b}); };
  return {w, ravi, meena, T, l, get, act, out: async () => { eq((await act(ravi, HAND)).status, 200); return act(meena, {do: "right"}); }};
}

test("handover, return, all fine, deposit back", async () => {
  const {w, ravi, meena, act, get} = await pair();
  let r = await act(ravi, HAND); eq(r.status, 200, r.error); eq(r.rental.status, "handover"); eq(r.rental.role, "owner"); eq(r.rental.steps[0].photos.length, 2); eq(r.rental.currency, "INR");
  eq((await act(ravi, {do: "right"})).status, 409, "you can't confirm your own record");
  r = await act(meena, {do: "right"}); eq(r.rental.status, "out"); eq(r.rental.role, "renter");
  r = await act(meena, {do: "return", note: "Same as before", photos: [pic(3)]}); eq(r.rental.status, "return");
  r = await act(ravi, {do: "right"}); eq(r.rental.status, "done"); eq(r.rental.receiver, "renter"); eq(r.rental.amount, 0); eq(r.rental.steps.at(-1).kind, "fine");
  eq((await act(ravi, {do: "got"})).status, 409, "only the person who gets the money"); r = await act(meena, {do: "got"}); eq(r.rental.paid, true); eq((await act(meena, {do: "got"})).status, 409);
  eq((await get(ravi)).messages.length, 6, "each step shows in the chat, so the other person notices");
  r = await act(meena, {...HAND, deposit: 0}); eq(r.status, 200, "they can rent again"); eq(r.earlier.length, 1); eq(r.earlier[0].status, "done"); eq(r.rental.steps[0].by, "renter");
});

test("a problem: amounts go back and forth until one is agreed", async () => {
  const {ravi, meena, act, out} = await pair(); await out(); await act(meena, {do: "return", note: "Here it is back"});
  let r = await act(ravi, {do: "problem", reason: "damaged", note: "The chuck is broken. Call 98765 43210", amount: "600", photos: [pic(5)]}); eq(r.status, 200, r.error); eq(r.rental.amount, 600); assert.ok(!r.rental.steps.at(-1).note.includes("98765"), "numbers are hidden");
  eq((await act(ravi, {do: "agree"})).status, 409, "you can't agree with yourself"); eq((await act(meena, {do: "offer", amount: 600})).status, 400);
  r = await act(meena, {do: "offer", amount: 200, note: "It was loose before"}); eq(r.rental.amount, 200); r = await act(ravi, {do: "offer", amount: 400}); eq(r.rental.lastMine, true);
  r = await act(meena, {do: "agree"}); eq(r.rental.status, "settled"); eq(r.rental.amount, 400); eq(r.rental.receiver, "renter");
  for (const b of [{do: "offer", amount: 0}, {do: "problem", reason: "late", note: "again and again", amount: 5}, {do: "return", note: "hello there"}, {do: "right"}, {do: "wrong", note: "no no no"}, {do: "agree"}]) eq((await act(ravi, b)).status, 409, b.do);
  eq((await act(meena, {do: "got"})).rental.paid, true);
});

test("never returned, or worth more than the deposit: the owner is the one to be paid", async () => {
  const {ravi, meena, act, out} = await pair(); await out();
  eq((await act(ravi, {do: "problem", reason: "missing", note: "Two weeks late, no answer", amount: 3500})).rental.status, "problem");
  const r = await act(meena, {do: "agree"}); eq(r.rental.receiver, "owner"); eq((await act(meena, {do: "got"})).status, 409); eq((await act(ravi, {do: "got"})).rental.paid, true);
});

test("a handover that isn't right starts again", async () => {
  const {ravi, meena, act} = await pair(); await act(ravi, HAND);
  eq((await act(meena, {do: "wrong"})).status, 400, "say why"); eq((await act(meena, {do: "wrong", note: "There are only 9 bits"})).rental.status, "cancelled");
  eq((await act(meena, {do: "right"})).status, 409); eq((await act(ravi, {...HAND, note: "9 bits"})).status, 200); eq((await act(ravi, {do: "wrong"})).rental.status, "cancelled", "you can take back your own");
});

test("two taps at once: only one counts", async () => {
  const {w, ravi, meena, act, get, out} = await pair(); const both = await Promise.all([act(ravi, HAND), act(meena, HAND)]); assert.deepEqual(both.map(x => x.status).sort(), [200, 409]);
  eq(w.raw.prepare("SELECT COUNT(*) AS n FROM rental_steps").get().n, 1); eq(w.raw.prepare("SELECT COUNT(*) AS n FROM rental_photos").get().n, 2);
  const x = await pair(); await x.out(); await x.act(x.ravi, {do: "problem", reason: "damaged", note: "Broken handle", amount: 500});
  const seen = (await x.get(x.meena)).rental.rev; await x.act(x.ravi, {do: "offer", amount: 900, note: "I looked again"});
  eq((await x.act(x.meena, {do: "agree"}, seen)).status, 409, "agreeing to 500 can't become agreeing to 900"); eq((await x.get(x.ravi)).rental.status, "problem");
  for (const rev of ["", null, 5, {}, seen]) eq((await x.act(x.meena, {do: "agree", rev})).status, 409);
});

test("strangers can't see, change or report it, and photos are private", async () => {
  const {w, ravi, meena, T, act, get} = await pair(), eve = await w.join("eve"); await act(ravi, HAND); const p = (await get(ravi)).rental.steps[0].photos[0], step = (await get(ravi)).rental.steps[0].id;
  eq((await w.call(eve, "GET", "/threads/" + T)).status, 404); eq((await w.call(eve, "POST", `/threads/${T}/rental`, {do: "right"})).status, 404); eq((await w.call("", "POST", `/threads/${T}/rental`, {do: "right"})).status, 401); eq((await w.call(ravi, "GET", `/threads/${T}/rental`)).status, 404);
  eq((await w.call(eve, "GET", "/rental-photos/" + p)).status, 404); eq((await w.call("", "GET", "/rental-photos/" + p)).status, 401); eq((await w.call(meena, "GET", "/rental-photos/" + p)).data, pic(1)); eq((await w.call("", "GET", "/photos/" + p)).status, 404, "never public");
  eq((await w.call(eve, "POST", "/reports", {type: "rental", id: step, reason: "sexual"})).status, 404); eq((await w.call(ravi, "POST", "/reports", {type: "rental", id: step, reason: "sexual"})).status, 404, "not your own");
});

test("bad input is refused with a plain reason", async () => {
  const {ravi, meena, act, out} = await pair();
  for (const b of [{deposit: ""}, {deposit: -1}, {deposit: "abc"}, {deposit: 1e12}, {deposit: null}, {deposit: {}}, {ends: ""}, {ends: "2027-02-30"}, {ends: "2020-01-01"}, {ends: "2099-01-01"}, {ends: 5}, {photos: [], note: ""}, {photos: Array(5).fill(pic(1))}, {photos: ["<svg>"]}, {photos: [null]}, {photos: ["iVBORw0KGgo="]}, {do: "x"}, {do: null}, {do: "right"}])
    { const r = await act(ravi, {...HAND, ...b}); assert.ok([400, 404].includes(r.status), JSON.stringify(b).slice(0, 60) + " " + r.status); assert.ok(r.error && !/wrong\. Try/.test(r.error)); }
  await out();
  for (const b of [{reason: "x"}, {note: ""}, {amount: ""}, {amount: -5}, {amount: "1e99"}, {amount: [5, 6]}]) eq((await act(ravi, {do: "problem", reason: "damaged", note: "Broken handle", amount: 5, ...b})).status, 400, JSON.stringify(b));
  eq((await act(meena, {do: "right", photos: [pic(1)]})).status, 400);
  eq((await act(ravi, {do: "problem", reason: "damaged", note: "<img src=x onerror=alert(1)>", amount: 5})).status, 200);
  const s = await pair({...drill, kind: "sell", price: 100}); eq((await s.act(s.ravi, HAND)).status, 400, "only for rentals"); eq((await s.get(s.ravi)).rental, undefined);
});

test("a record can't be filled without end, but can still be agreed", async () => {
  const {ravi, meena, act, out} = await pair(); await out(); await act(ravi, {do: "problem", reason: "damaged", note: "Broken handle", amount: 1});
  let last; for (let i = 2; i < MAX_STEPS + 5; i++) last = await act(i % 2 ? ravi : meena, {do: "offer", amount: i}); eq(last.status, 409); const r = (await act(meena, {do: "agree"})); assert.ok(r.status === 200 || (await act(ravi, {do: "agree"})).status === 200);
});

test("photo limits count these photos too", async () => {
  const {ravi, meena, act} = await pair(); let codes = [];
  for (let i = 0; i < 12; i++) { codes.push((await act(ravi, {...HAND, photos: [1, 2, 3, 4].map(pic)})).status); await act(ravi, {do: "wrong"}); } eq(codes.filter(c => c === 200).length, 10); eq(codes.at(-1), 429); eq((await act(ravi, {...HAND, photos: []})).status, 200);
});

test("blocking someone doesn't make a claim go away", async () => {
  const {w, ravi, meena, act, get, out} = await pair(); await out(); await w.call(meena, "POST", "/blocks", {userId: (await get(meena)).thread.otherId});
  eq((await w.call(ravi, "POST", "/threads/" + (await get(ravi)).thread.id, {body: "hello"})).status, 403, "no chat"); eq((await act(ravi, {do: "problem", reason: "missing", note: "Please bring it back", amount: 1000})).status, 200);
  eq((await w.call(meena, "GET", "/threads")).threads.length, 1, "still in her Messages"); await act(meena, {do: "agree"}); await act(meena, {do: "got"}); eq((await w.call(meena, "GET", "/threads")).threads.length, 1, "until it's over");
});

test("deleting an account keeps the other person's record, without the person", async () => {
  const {w, ravi, meena, T, act, get, out} = await pair(); await out(); await act(ravi, {do: "problem", reason: "damaged", note: "Broken handle", amount: 500}); const ids = w.raw.prepare("SELECT renter_id AS m FROM rentals").get();
  eq((await w.call(meena, "DELETE", "/me")).status, 200); const r = await get(ravi); eq(r.status, 200); eq(r.thread.with, "Deleted account"); eq(r.rental.otherGone, true); eq(r.messages.length, 0); eq((await w.call(ravi, "GET", "/rental-photos/" + r.rental.steps[0].photos[0])).status, 200);
  eq((await act(ravi, {do: "offer", amount: 100})).status, 409); eq((await w.call(ravi, "POST", "/threads/" + T, {body: "hi"})).status, 409);
  for (const t of ["rentals", "rental_photos", "threads", "messages"]) assert.ok(!JSON.stringify(w.raw.prepare("SELECT * FROM " + t).all()).includes(ids.m), t);
  await w.join("meena"); eq((await w.call(await w.join("meena"), "GET", "/threads")).threads.length, 0);
  await w.call(ravi, "DELETE", "/me"); for (const t of ["rentals", "rental_steps", "rental_photos", "threads"]) eq(w.raw.prepare("SELECT COUNT(*) AS n FROM " + t).get().n, 0, t);
  const x = await pair(); await x.act(x.ravi, HAND); await x.w.call(x.ravi, "DELETE", "/me"); eq(x.w.raw.prepare("SELECT COUNT(*) AS n FROM rental_photos").get().n, 0, "never agreed, so it goes at once");
});

test("clean-up: an open rental outlives a quiet chat, a closed one goes after 180 days", async () => {
  const {w, ravi, meena, act, get, out} = await pair(); await out(); w.now += 200 * DAY; await purge(w.env.DB, w.now); const back = await w.join("ravi"); eq((await w.call(back, "GET", "/threads")).threads.length, 1);
  const again = {ravi: back, meena: await w.join("meena")}; await act(again.meena, {do: "return", note: "Sorry, very late"}); await act(again.ravi, {do: "right"}); w.now += 170 * DAY; await purge(w.env.DB, w.now); eq(w.raw.prepare("SELECT COUNT(*) AS n FROM rentals").get().n, 1);
  w.now += 20 * DAY; await purge(w.env.DB, w.now); for (const t of ["rentals", "rental_steps", "rental_photos", "threads"]) eq(w.raw.prepare("SELECT COUNT(*) AS n FROM " + t).get().n, 0, t);
});

test("reports: hidden from the reader, not from the writer, and the owner decides", async () => {
  const {w, ravi, meena, act, get, out} = await pair(), boss = await w.join("boss"); await out(); await act(ravi, {do: "problem", reason: "damaged", note: "Something nasty", amount: 1, photos: [pic(9)]}); const id = (await get(meena)).rental.steps.at(-1).id, ph = (await get(ravi)).rental.steps.at(-1).photos[0];
  eq((await w.call(meena, "POST", "/reports", {type: "rental", id, reason: "sexual"})).hidden, true); let s = (await get(meena)).rental.steps.at(-1); eq(s.hidden, true); eq(s.note, ""); eq(s.photos.length, 0); eq(s.amount, 1, "the amount still shows, so it can be answered"); eq((await get(ravi)).rental.steps.at(-1).note, "Something nasty"); eq((await w.call(meena, "GET", "/rental-photos/" + ph)).status, 404);
  const q = await w.call(boss, "GET", "/admin/queue"); eq(q.items[0].type, "rental"); assert.ok(q.items[0].preview.includes("nasty")); eq(q.items[0].photos.length, 1);
  await w.call(boss, "POST", "/admin/act", {type: "rental", id, action: "restore"}); eq((await get(meena)).rental.steps.at(-1).note, "Something nasty");
  await w.call(boss, "POST", "/admin/act", {type: "rental", id, action: "ban"}); eq((await act(ravi, {do: "offer", amount: 2})).status, 403);
  assert.ok((await w.call(meena, "GET", "/me/export")).rentals.length === 1);
});
