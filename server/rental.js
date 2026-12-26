// Fair Return: the record two people keep of one rental, and how they settle a problem at the end.
// Handover (photos, condition, deposit, day) -> the other person confirms -> return -> all fine, or a problem with an amount
// that the two of them accept or change until they agree. ListHawk keeps the record. It never holds money or decides who is right.
// Nothing already written can be changed, so both can rely on it. No text or photo goes to an AI model.
const DAY = 86400000;
export const STEP_PHOTOS = 4, NOTE = 600, MAX_STEPS = 40, KEEP_DAYS = 180, STALE_DAYS = 30, OPEN_DAYS = 400;
export const PROBLEMS = ["damaged", "parts", "late", "missing", "deposit", "other"];
const OPEN = "('handover','out','return','problem')", AGREED = "('out','return','problem','done','settled')";
// What shows in the chat, so the other person's Messages tab lights up as usual.
const SAY = {handover: "I filled in the handover record. Please check it below.", right: "I checked the handover record. It's right.", wrong: "I didn't agree to the handover record. See why below.",
  return: "I filled in the return record. Please check it below.", fine: "I checked the return. All fine.", problem: "There's a problem with the return. Please see it below.",
  offer: "I suggested another amount. Please see it below.", agree: "I agreed to the amount. It's settled.", got: "I got the money. Thank you."};

// Who still has to be paid, once it's over: the deposit minus what the owner keeps.
const receiver = r => (!["done", "settled"].includes(r.status) ? "" : r.deposit > r.amount ? "renter" : r.deposit < r.amount ? "owner" : "");

async function view(k, r, role) {
  const steps = await k.all(k.db, "SELECT * FROM rental_steps WHERE rental_id = ? ORDER BY n", r.id);
  const photos = await k.all(k.db, "SELECT id, step_id FROM rental_photos WHERE rental_id = ? ORDER BY pos", r.id);
  return {id: r.id, rev: r.rev, status: r.status, role, currency: r.currency, deposit: r.deposit, ends: r.ends, amount: r.amount, reason: r.reason, lastMine: r.last_by === role, paid: !!r.paid,
    receiver: receiver(r), otherGone: !(role === "owner" ? r.renter_id : r.owner_id), created: r.created, updated: r.updated,
    steps: steps.map(s => { const off = s.hidden && s.by !== role; return {id: s.id, mine: s.by === role, by: s.by, kind: s.kind, amount: s.amount, reason: s.reason, created: s.created, hidden: !!off,
      note: off ? "" : s.note, photos: off ? [] : photos.filter(p => p.step_id === s.id).map(p => p.id)}; })};
}
export async function rentalsOf(k, t, uid) {
  if (t.listing_kind !== "rent") return {};
  const rows = await k.all(k.db, "SELECT * FROM rentals WHERE thread_id = ? ORDER BY created DESC, rowid DESC LIMIT 10", t.id), role = t.seller_id === uid ? "owner" : "renter";
  const seen = []; for (const r of rows) if ((role === "owner" ? r.owner_id : r.renter_id) === uid) seen.push(await view(k, r, role));
  return {rental: seen[0] || null, earlier: seen.slice(1).filter(r => r.status !== "cancelled")};
}

const goodDay = d => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d + "T00:00:00Z")) && new Date(d + "T00:00:00Z").toISOString().slice(0, 10) === d;

export async function actOnRental(k, t, u, body) {
  const {db, now, fail} = k, what = typeof body.do === "string" ? body.do : "";
  if (t.listing_kind !== "rent") fail(400, "This is only for things people rent out.");
  const role = t.seller_id === u.id ? "owner" : "renter";
  const last = await k.one(db, "SELECT * FROM rentals WHERE thread_id = ? ORDER BY created DESC, rowid DESC LIMIT 1", t.id);
  const note = k.hideContacts(k.clip(body.note, NOTE));
  const money = (v, name) => { const n = k.amount(v); if (n === null) fail(400, `Type ${name}. It can be 0.`); if (!Number.isFinite(n) || n < 0 || n > 1e9) fail(400, "That amount doesn't look right."); return Math.round(n * 100) / 100; };
  const pics = Array.isArray(body.photos) ? body.photos : [];
  if (pics.length > STEP_PHOTOS) fail(400, `Add up to ${STEP_PHOTOS} photos.`);
  const takes = ["handover", "return", "problem", "offer"].includes(what);
  if (pics.length && !takes) fail(400, "Photos can't be added here.");
  const photos = pics.map(k.jpeg);
  if (photos.length) {
    if (await k.countSince(db, "SELECT COUNT(*) AS n FROM rental_photos WHERE user_id = ? AND created > ?", u.id, now - DAY) + photos.length > k.photosADay) fail(429, "That's a lot of photos today. Try again tomorrow.");
    if (await k.mediaSize(db) > k.room) fail(507, "ListHawk has no room for more photos right now. Send it without photos, and keep yours on your phone.");
  }
  const rev = k.newId(), sid = k.newId(), S = (sql, ...a) => db.prepare(sql).bind(...a);
  let id, set, amount = null, reason = "", kind = what;

  if (what === "handover") {
    if (last && ["handover", "out", "return", "problem"].includes(last.status)) fail(409, "This rental already has a record. Finish it first.");
    if (!photos.length && note.length < 5) fail(400, "Add a photo, or say what condition it's in.");
    const deposit = money(body.deposit, "the deposit");
    if (!goodDay(body.ends)) fail(400, "Pick the day it comes back.");
    const ends = Date.parse(body.ends + "T00:00:00Z");
    if (ends < now - 2 * DAY || ends > now + 3700 * DAY) fail(400, "Pick a day from today onwards.");
    id = k.newId(); amount = deposit;
    const L = await k.one(db, "SELECT currency FROM listings WHERE id = ?", t.listing_id);
    const currency = (L && L.currency) || (last && last.currency) || "INR";
    set = S(`INSERT INTO rentals (id, thread_id, owner_id, renter_id, currency, deposit, ends, ends_at, status, last_by, amount, reason, paid, rev, created, updated)
      SELECT ?,?,?,?,?,?,?,?,'handover',?,0,'',0,?,?,? WHERE NOT EXISTS (SELECT 1 FROM rentals WHERE thread_id = ? AND status IN ${OPEN})`,
      id, t.id, t.seller_id, t.buyer_id, currency, deposit, body.ends, ends, role, rev, now, now, t.id);
  } else {
    if (!last || (role === "owner" ? last.owner_id : last.renter_id) !== u.id) fail(404, "Fill in the handover record first.");
    const other = role === "owner" ? last.renter_id : last.owner_id, theirs = last.last_by !== role, s = last.status;
    if (body.rev !== last.rev) fail(409, "Something changed since you opened this. Look again, then tap.");
    if (!other && what !== "got") fail(409, "The other person deleted their account. You can still download the record.");
    const wrongTime = () => fail(409, "That can't be done at this point. Look at the record again.");
    let status = s, paid = last.paid, sum = last.amount, why = last.reason;
    if (what === "right") {
      if (!theirs) fail(409, "The other person has to check it.");
      if (s === "handover") status = "out"; else if (s === "return") { status = "done"; kind = "fine"; sum = 0; } else wrongTime();
    } else if (what === "wrong") {
      if (s !== "handover") wrongTime();
      if (theirs && note.length < 5) fail(400, "Say what isn't right, so they can fix it.");
      status = "cancelled";
    } else if (what === "return") {
      if (s !== "out") wrongTime();
      if (!photos.length && note.length < 5) fail(400, "Add a photo, or say what condition it's in.");
      status = "return";
    } else if (what === "problem") {
      if (s !== "out" && s !== "return") wrongTime();
      reason = PROBLEMS.includes(body.reason) ? body.reason : fail(400, "Pick what went wrong.");
      if (note.length < 5) fail(400, "Say what happened, in a sentence or two.");
      amount = sum = money(body.amount, "an amount"); why = reason; status = "problem";
    } else if (what === "offer") {
      if (s !== "problem") wrongTime();
      amount = sum = money(body.amount, "an amount");
      if (sum === last.amount && !note && !photos.length) fail(400, theirs ? "That's the same amount. Tap Agree instead." : "That's the amount you already suggested.");
    } else if (what === "agree") {
      if (s !== "problem") wrongTime();
      if (!theirs) fail(409, "The other person has to answer your amount.");
      status = "settled"; amount = sum;
    } else if (what === "got") {
      if (last.paid || !["done", "settled"].includes(s)) wrongTime();
      if (receiver(last) !== role) fail(409, "The person who gets the money taps this.");
      paid = 1;
    } else fail(400, "Pick what to do.");
    if ((await k.one(db, "SELECT COUNT(*) AS n FROM rental_steps WHERE rental_id = ?", last.id)).n >= MAX_STEPS && !["agree", "right", "got"].includes(what))
      fail(409, "This record is full. Agree on an amount, or download the record and settle it another way.");
    id = last.id;
    set = S("UPDATE rentals SET status = ?, last_by = ?, amount = ?, reason = ?, paid = ?, rev = ?, updated = ? WHERE id = ? AND rev = ?", status, role, sum, why, paid, rev, now, id, last.rev);
  }
  // All or nothing. If someone else got in first, the first line changes nothing, and so do the rest.
  const won = "EXISTS (SELECT 1 FROM rentals WHERE id = ? AND rev = ?)";
  const done = await db.batch([set,
    S(`INSERT INTO rental_steps (id, rental_id, n, by, kind, note, amount, reason, created, hidden) SELECT ?,?,(SELECT COUNT(*) FROM rental_steps WHERE rental_id = ?),?,?,?,?,?,?,0 WHERE ${won}`, sid, id, id, role, kind, note, amount, reason, now, id, rev),
    ...photos.map((p, i) => S(`INSERT INTO rental_photos (id, rental_id, step_id, user_id, pos, size, data, created) SELECT ?,?,?,?,?,?,?,? WHERE ${won}`, k.newId(), id, sid, u.id, i, p.length, p, now, id, rev)),
    S(`INSERT INTO messages (id, thread_id, sender_id, body, created) SELECT ?,?,?,?,? WHERE ${won}`, k.newId(), t.id, u.id, SAY[kind], now, id, rev),
    S(`UPDATE threads SET updated = ? WHERE id = ? AND ${won}`, now, t.id, id, rev)]);
  if (!done[0].meta.changes) fail(409, "Something changed since you opened this. Look again, then tap.");
}

// Only the two people in the rental can open its photos.
export async function rentalPhoto(k, uid, id) {
  const p = await k.one(k.db, `SELECT p.data, s.by, s.hidden, r.owner_id, r.renter_id FROM rental_photos p JOIN rental_steps s ON s.id = p.step_id JOIN rentals r ON r.id = p.rental_id WHERE p.id = ?`, id);
  const role = p && (p.owner_id === uid ? "owner" : p.renter_id === uid ? "renter" : "");
  if (!role || (p.hidden && p.by !== role)) k.fail(404, "This photo isn't available.");
  return {data: p.data};
}

// ----- reports: a step someone wrote -----
export const stepFor = (k, id, uid) => k.one(k.db, `SELECT s.id FROM rental_steps s JOIN rentals r ON r.id = s.rental_id WHERE s.id = ? AND ((r.owner_id = ? AND s.by = 'renter') OR (r.renter_id = ? AND s.by = 'owner'))`, id, uid, uid);
export const stepAuthor = async (k, id) => (await k.one(k.db, "SELECT CASE s.by WHEN 'owner' THEN r.owner_id ELSE r.renter_id END AS uid FROM rental_steps s JOIN rentals r ON r.id = s.rental_id WHERE s.id = ?", id))?.uid;
export async function stepPreview(k, id) {
  const s = await k.one(k.db, "SELECT note, kind, hidden FROM rental_steps WHERE id = ?", id);
  return {preview: s ? `Rental record (${s.kind})\n${s.note}` : "(deleted)", status: s ? (s.hidden ? "hidden" : "visible") : "deleted", photos: (await k.all(k.db, "SELECT data FROM rental_photos WHERE step_id = ? ORDER BY pos", id)).map(x => "data:image/jpeg;base64," + x.data)};
}

// ----- keeping and deleting -----
async function sweep(k) {
  await k.run(k.db, "DELETE FROM rental_steps WHERE rental_id NOT IN (SELECT id FROM rentals)");
  await k.run(k.db, "DELETE FROM rental_photos WHERE rental_id NOT IN (SELECT id FROM rentals)");
}
// A record both people agreed to at handover belongs to both, so one of them can't wipe it by deleting their account.
// It stays for the other person, without pointing to the one who left, until it runs out.
export async function forgetUser(k, uid) {
  await k.run(k.db, `DELETE FROM rentals WHERE (owner_id = ? OR renter_id = ?) AND (status NOT IN ${AGREED} OR owner_id = '' OR renter_id = '')`, uid, uid);
  await k.run(k.db, "UPDATE rentals SET owner_id = '' WHERE owner_id = ?", uid);
  await k.run(k.db, "UPDATE rentals SET renter_id = '' WHERE renter_id = ?", uid);
  await k.run(k.db, "UPDATE rental_photos SET user_id = '' WHERE user_id = ?", uid);
  await sweep(k);
}
export async function purgeRentals(k, now) {
  await k.run(k.db, `DELETE FROM rentals WHERE (status IN ('done','settled') AND updated < ?) OR (status IN ('cancelled','handover') AND updated < ?) OR (updated < ? AND ends_at < ?)`,
    now - KEEP_DAYS * DAY, now - STALE_DAYS * DAY, now - OPEN_DAYS * DAY, now - OPEN_DAYS * DAY);
  await sweep(k);
}
export const exportRentals = async (k, uid) => {
  const rows = await k.all(k.db, "SELECT * FROM rentals WHERE owner_id = ? OR renter_id = ?", uid, uid), out = [];
  for (const r of rows) { const role = r.owner_id === uid ? "owner" : "renter", v = await view(k, r, role); out.push({role, status: r.status, currency: r.currency, deposit: r.deposit, comesBack: r.ends, amount: r.amount, started: r.created, steps: v.steps.map(({mine, kind, note, amount, reason, created, photos}) => ({mine, kind, note, amount, reason, created, photos: photos.length}))}); }
  return out;
};
