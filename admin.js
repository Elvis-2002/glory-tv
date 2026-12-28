import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getAuth, signInWithEmailAndPassword, signOut, onAuthStateChanged }
  from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { getFirestore, collection, doc, getDoc, onSnapshot, writeBatch, setDoc }
  from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import * as settings from "./firebase-config.js";
const { firebaseConfig, CHANNEL_URL } = settings;
import { youtubeId, waNumber, buildFeed, publicVideo, CATEGORIES, toMs, eatInput, formatDate } from "./logic.js";

const app = initializeApp(firebaseConfig), auth = getAuth(app), db = getFirestore(app);
const $ = id => document.getElementById(id);
const form = $("form");
let all = [], editing = null, busy = false, stopList = null;
form.elements.category.append(...CATEGORIES.map(c => new Option(c, c)));

const notice = msg => { $("notice").textContent = msg; $("notice").hidden = !msg; };

// Live copy of the private records: the first load reads each once, later only changes.
function load() {
  stopList?.();
  return new Promise((resolve, reject) => {
    stopList = onSnapshot(collection(db, "gtv_broadcasts"), snap => {
      all = snap.docs.map(d => ({ ...d.data(), id: d.id })).sort((a, b) => b.startAt - a.startAt);
      render(); resolve();
    }, e => { notice("Cannot read broadcasts: " + e.code); reject(e); });
  });
}

// Writes the changed records and their public copies together. Nothing is ever deleted from gtv_broadcasts.
async function commit(changes = []) {
  if (busy) return false;
  busy = true; notice("Saving…");
  try {
    const next = new Map(all.map(b => [b.id, b]));
    changes.forEach(b => next.set(b.id, b));
    const { feed, meta } = buildFeed([...next.values()]);
    const batch = writeBatch(db);
    for (const b of changes) {
      const { id, ...data } = b;
      batch.set(doc(db, "gtv_broadcasts", id), data);
      const pub = publicVideo(b), before = all.find(x => x.id === id);
      if (pub) batch.set(doc(db, "gtv_videos", id), pub);
      else if (before && publicVideo(before)) batch.delete(doc(db, "gtv_videos", id)); // unpublishes the copy only
    }
    batch.set(doc(db, "gtv_public", "feed"), feed);
    batch.set(doc(db, "gtv_public", "meta"), meta);
    await batch.commit();
    notice("Saved.");
    return true;
  } catch (e) { notice("Not saved: " + (e.code || e.message)); return false; }
  finally { busy = false; }
}

// Rebuilds every public copy from the private records (safe to repeat).
async function republish() {
  notice("Refreshing…");
  try {
    for (let i = 0; i < all.length; i += 400) {
      const batch = writeBatch(db);
      all.slice(i, i + 400).forEach(b => {
        const pub = publicVideo(b);
        if (pub) batch.set(doc(db, "gtv_videos", b.id), pub);
      });
      await batch.commit();
    }
    if (await commit()) notice("Public pages refreshed.");
  } catch (e) { notice("Not refreshed: " + (e.code || e.message)); }
}

async function backup() {
  const screen = (await getDoc(doc(db, "gtv_public", "screen"))).data() || {};
  const blob = new Blob([JSON.stringify({ savedAt: new Date().toISOString(), broadcasts: all, screen }, null, 2)], { type: "application/json" });
  const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: "glory-tv-backup.json" });
  a.click();
}

function reset() { editing = null; form.reset(); $("formTitle").textContent = "New broadcast"; }

const screenForm = $("screenForm");
async function saveScreen(e) {
  e?.preventDefault();
  const f = screenForm.elements;
  if (f.prayer.value.trim() && !waNumber(f.prayer.value)) return notice("Check the WhatsApp number.");
  try {
    await setDoc(doc(db, "gtv_public", "screen"),
      { caption: f.caption.value.trim(), ticker: f.ticker.value.trim(), logo: f.logo.value.trim(),
        prayer: f.prayer.value.trim(), mtn: f.mtn.value.trim(), airtel: f.airtel.value.trim() });
    notice("Screen updated.");
  } catch (err) { notice("Not saved: " + (err.code || err.message)); }
}
screenForm.onsubmit = saveScreen;
$("clearCaption").onclick = () => { screenForm.elements.caption.value = ""; saveScreen(); };
async function loadScreen() {
  const data = (await getDoc(doc(db, "gtv_public", "screen"))).data() || {};
  ["caption", "ticker", "logo", "prayer", "mtn", "airtel"].forEach(k => screenForm.elements[k].value = data[k] || "");
}

function edit(b) {
  editing = b; const f = form.elements;
  f.title.value = b.title; f.start.value = eatInput(b.startAt);
  f.category.value = b.category || "Other"; f.thumbnail.value = b.thumbnail || "";
  f.description.value = b.description; f.preacher.value = b.preacher; f.series.value = b.series;
  f.video.value = b.videoId; f.recording.value = b.recordingId;
  f.featured.checked = b.featured; f.sermon.checked = b.sermon;
  $("formTitle").textContent = "Edit broadcast";
  form.scrollIntoView();
}

form.onsubmit = async e => {
  e.preventDefault();
  const f = form.elements;
  const videoId = f.video.value.trim() ? youtubeId(f.video.value) : "";
  const recordingId = f.recording.value.trim() ? youtubeId(f.recording.value) : "";
  if (videoId === null || recordingId === null) return notice("That is not a valid YouTube video link.");
  const id = editing?.id || doc(collection(db, "gtv_broadcasts")).id;
  const ok = await commit([{ id, status: editing?.status || "draft", hidden: !!editing?.hidden,
    category: f.category.value, thumbnail: f.thumbnail.value.trim(),
    title: f.title.value.trim(), startAt: toMs(f.start.value),
    description: f.description.value.trim(), preacher: f.preacher.value.trim(),
    series: f.series.value.trim(), videoId, recordingId,
    featured: f.featured.checked, sermon: f.sermon.checked }]);
  if (ok) reset();
};

function setStatus(b, status) {
  if (status === "live" && !b.videoId) return notice("Add the YouTube livestream link first (Edit).");
  if (status === "ended" && !confirm(`End "${b.title}"?`)) return;
  const changes = [{ ...b, status }];
  // Only one broadcast can be live: going live ends any other.
  if (status === "live") all.filter(x => x.status === "live" && x.id !== b.id)
    .forEach(x => changes.push({ ...x, status: "ended" }));
  return commit(changes).then(ok => { if (ok && editing?.id === b.id) reset(); });
}

// One tap: paste the link to go live, tap again to end. Title, time and category fill themselves.
const quick = $("quick");
const liveNow = () => all.find(b => b.status === "live" && !b.hidden);
const eatDay = ms => eatInput(ms).slice(0, 10);

function renderQuick() {
  const live = liveNow();
  $("quickTitle").textContent = live ? "LIVE: " + live.title : "Go live now";
  $("quickLabel").hidden = !!live;
  $("quickButton").textContent = live ? "End service" : "Go live";
}

function newBroadcast(videoId) {
  const now = Date.now();
  const [day, category] = { 0: ["Sunday Service", "Sunday Service"] }[new Date(now + 3 * 3600e3).getUTCDay()]
    || ["Live Service", "Other"];
  const date = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Kampala", day: "numeric", month: "short" }).format(now);
  return { id: doc(collection(db, "gtv_broadcasts")).id, title: `${day} - ${date}`, category, startAt: now,
    description: "", preacher: "", series: "", thumbnail: "", videoId, recordingId: "",
    featured: false, sermon: true, hidden: false };
}

// Asks YouTube which video the channel is streaming now (public streams only).
async function youtube(path, params) {
  const url = `https://www.googleapis.com/youtube/v3/${path}?` + new URLSearchParams({ ...params, key: settings.YOUTUBE_KEY || firebaseConfig.apiKey });
  const r = await fetch(url), data = await r.json();
  if (!r.ok) throw new Error(data.error?.message || r.status);
  return data.items || [];
}
async function findLive() {
  const handle = CHANNEL_URL.match(/@[^/?#]+/)?.[0];
  const [channel] = await youtube("channels", { part: "id", forHandle: handle });
  if (!channel) throw new Error("channel not found");
  const [hit] = await youtube("search", { part: "id", channelId: channel.id, eventType: "live", type: "video" });
  return hit?.id.videoId || "";
}

quick.onsubmit = async e => {
  e.preventDefault();
  const live = liveNow();
  if (live) return setStatus(live, "ended");
  const typed = quick.elements.link.value.trim();
  let videoId = typed && youtubeId(typed);
  if (typed && !videoId) return notice("Paste the link of the live video (YouTube: Share, then Copy link), not the channel link.");
  if (!typed) {
    notice("Looking for your live stream…");
    $("quickButton").disabled = true;
    try { videoId = await findLive(); }
    catch (err) { return notice("Automatic search failed: " + err.message + ". Paste the link instead."); }
    finally { $("quickButton").disabled = false; }
    if (!videoId) return notice("YouTube shows no live stream yet. Wait a minute and tap again, or paste the link.");
  }
  // Reuse the same video, or a service already scheduled for today, so there are no duplicates.
  const found = all.find(b => !b.hidden && b.videoId === videoId) ||
    all.find(b => !b.hidden && b.status === "scheduled" && !b.videoId && eatDay(b.startAt) === eatDay(Date.now()));
  setStatus(found ? { ...found, videoId } : newBroadcast(videoId), "live")
    .then(() => { if (liveNow()) quick.reset(); });
};

const actions = {
  draft: [["Publish", "scheduled"]],
  scheduled: [["Go live", "live"], ["Unpublish", "draft"]],
  live: [["End broadcast", "ended"]],
  ended: [["Go live again", "live"]]
};

function render() {
  renderQuick();
  const text = $("find").value.trim().toLowerCase(), showHidden = $("showHidden").checked;
  const shown = all.filter(b => (showHidden || !b.hidden) &&
    [b.title, b.preacher].join(" ").toLowerCase().includes(text)).slice(0, 50);
  $("list").replaceChildren(...shown.map(b => {
    const card = document.createElement("div"); card.className = "card";
    const badge = Object.assign(document.createElement("span"),
      { className: "badge " + b.status, textContent: b.status.toUpperCase() + (b.hidden ? " · HIDDEN" : "") });
    const h = Object.assign(document.createElement("h3"), { textContent: b.title });
    const when = Object.assign(document.createElement("div"), { className: "muted", textContent: formatDate(b.startAt) });
    const row = document.createElement("div"); row.className = "actions";
    const add = (text, onclick, cls = "") =>
      row.append(Object.assign(document.createElement("button"), { textContent: text, onclick, className: cls }));
    if (b.hidden) add("Restore", () => commit([{ ...b, hidden: false }]), "primary");
    else actions[b.status].forEach(([text, s]) => add(text, () => setStatus(b, s), "primary"));
    add("Edit", () => edit(b));
    if (!b.hidden) add("Hide", () => {
      if (b.status === "live") return notice("End the broadcast before hiding it.");
      if (confirm(`Hide "${b.title}" from visitors? You can restore it later.`)) commit([{ ...b, hidden: true }]);
    }, "danger");
    card.append(badge, h, when, row);
    return card;
  }));
}
$("find").oninput = render;
$("showHidden").onchange = render;

$("login").onsubmit = async e => {
  e.preventDefault(); notice("");
  const f = e.target.elements;
  try { await signInWithEmailAndPassword(auth, f.email.value, f.password.value); }
  catch { notice("Sign-in failed. Check the email and password."); }
};
$("clearForm").onclick = reset;
$("republish").onclick = republish;
$("backup").onclick = () => backup().catch(e => notice("Backup failed: " + (e.code || e.message)));
$("logout").onclick = () => signOut(auth);

onAuthStateChanged(auth, async user => {
  $("panel").hidden = true; $("login").hidden = !!user;
  if (!user) { stopList?.(); stopList = null; return; }
  try {
    // Screen check only; the Firestore rules are what actually protect the data.
    if (!(await getDoc(doc(db, "gtv_admins", user.uid))).exists()) throw new Error("not admin");
    await load();
    await loadScreen();
    $("panel").hidden = false; notice("");
  } catch {
    notice(`This account is not a Glory TV admin. UID: ${user.uid}`);
    $("login").hidden = false;
    await signOut(auth);
  }
});
