import { priceProposal, proposalFlags, fmt } from "./proposal.js";

/* ---------------- utilities ---------------- */
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (v) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const store = {
  get(k, d) { try { const v = localStorage.getItem("adb:" + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem("adb:" + k, JSON.stringify(v)); } catch { /* storage unavailable */ } },
};
const today = () => new Date().toISOString().slice(0, 10);
const list = (s) => (s || "").split(",").map((x) => x.trim()).filter(Boolean);

function toast(msg, isError = false) {
  const el = document.createElement("div");
  el.className = "toast" + (isError ? " error" : "");
  el.textContent = msg;
  $("#toasts").append(el);
  setTimeout(() => el.remove(), isError ? 7000 : 3500);
}

/** Opens the modal with given HTML; resolves to a FormData-like object or null on cancel. */
function modal(html, okLabel = "OK") {
  const dlg = $("#modal");
  $("#modal-body").innerHTML = html;
  $("#modal-ok").textContent = okLabel;
  // Esc closes without setting returnValue, so a stale "ok" from the last dialog would count as OK.
  dlg.returnValue = "";
  dlg.showModal();
  return new Promise((resolve) => {
    dlg.addEventListener("close", function onClose() {
      dlg.removeEventListener("close", onClose);
      if (dlg.returnValue !== "ok") return resolve(null);
      const out = {};
      $$("[name]", dlg).forEach((el) => (out[el.name] = el.value));
      resolve(out);
    });
  });
}
const confirmModal = (html, ok = "Continue") => modal(html, ok).then((r) => r !== null);

/* ---------------- auth (Google via Supabase) ---------------- */
let sb = null; // Supabase client, created once /api/config answers
let me = null; // { name, email, avatar, allowed }
let sessionUser = null; // Supabase user id that onSession last handled

async function accessToken() {
  const { data } = await sb.auth.getSession(); // refreshes the token if it's about to expire
  return data.session?.access_token || null;
}

async function api(action, params = {}) {
  const token = await accessToken();
  if (!token) { await signOut(); throw new Error("Please sign in again."); }
  const res = await fetch("/api/apollo", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify({ action, params }),
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) { await signOut(); throw new Error(data.error || "Please sign in again."); }
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

function show(view) {
  $("#login").hidden = view !== "login";
  $("#pending").hidden = view !== "pending";
  $("#app").hidden = view !== "app";
}

async function signOut() {
  me = null;
  sessionUser = null;
  show("login"); // switch screens immediately; don't wait on the network
  try { await sb?.auth.signOut({ scope: "local" }); } catch { /* already signed out */ }
}

const firstName = (name) => (name || "").split(/[\s@]/)[0];
function greetingWord(d = new Date()) {
  const h = d.getHours();
  return h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
}

/** Fill an <img> with the Google photo, or fall back to an initial if there's none or it fails to load. */
function setAvatar(img, initialEl, user) {
  const fallback = () => {
    img.hidden = true;
    if (initialEl) { initialEl.textContent = ((user.name || user.email || "").trim()[0] || "?").toUpperCase(); initialEl.hidden = false; }
  };
  if (!user.avatar) return fallback();
  img.onerror = fallback;
  img.src = user.avatar;
  img.hidden = false;
  if (initialEl) initialEl.hidden = true;
}

function renderIdentity() {
  $("#user-name").textContent = me.name;
  setAvatar($("#user-avatar"), $("#user-initial"), me);
  $("#greet-title").textContent = `${greetingWord()}, ${firstName(me.name) || "there"}!`;
  $("#greet-sub").textContent = `Signed in as ${me.email} · ${new Date().toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" })}`;
  setAvatar($("#greet-avatar"), $("#greet-initial"), me);
}

const loginError = (msg) => { show("login"); $("#login-error").textContent = msg; };

async function onSession(session) {
  if (!session) { sessionUser = null; return show("login"); }
  // Supabase re-emits SIGNED_IN on every tab refocus; don't re-check the same user each time.
  if (session.user?.id && session.user.id === sessionUser) return;
  sessionUser = session.user?.id || null;
  let res, data;
  try {
    res = await fetch("/api/me", { headers: { authorization: `Bearer ${session.access_token}` } });
    data = await res.json().catch(() => ({}));
  } catch {
    sessionUser = null;
    return loginError("Can't reach the ADB Sales Hub server. Check your connection and try again.");
  }
  if (res.status === 401) return signOut();
  if (!res.ok) { sessionUser = null; return loginError(`Sign-in check failed: ${data.error || `server returned ${res.status}`}`); }
  me = data;
  if (!me.allowed) {
    $("#pending-hello").textContent = `Hi, ${firstName(me.name) || "there"}`;
    $("#pending-email").textContent = me.email;
    setAvatar($("#pending-avatar"), null, me);
    return show("pending");
  }
  renderIdentity();
  start();
}

$("#google-signin").addEventListener("click", async () => {
  const btn = $("#google-signin");
  $("#login-error").textContent = "";
  btn.disabled = true;
  try {
    if (!sb) await initSupabase(); // config failed earlier: retry instead of leaving a dead button
    // signInWithOAuth just navigates away, so check Supabase first; otherwise a dead
    // project lands the user on a browser error page with no explanation.
    const problem = await checkAuthService();
    if (problem) throw new Error(problem);
    const { error } = await sb.auth.signInWithOAuth({
      provider: "google",
      options: { redirectTo: window.location.origin + "/", queryParams: { prompt: "select_account" } },
    });
    if (error) throw error;
  } catch (e) {
    $("#login-error").textContent = e.message || "Sign-in failed.";
    btn.disabled = false;
  }
});
$("#logout").addEventListener("click", signOut);
$("#pending-signout").addEventListener("click", signOut);

/* ---------------- state ---------------- */
const state = {
  me: null,
  stages: [],
  prospects: { page: 1, total: 0, rows: [] },
  contacts: { page: 1, total: 0, rows: [], selected: new Set() },
};

/* ---------------- tabs ---------------- */
const loaders = {};
function showTab(name) {
  if (!$(`#tab-${name}`)) name = "dashboard"; // stale tab name saved by an older version
  $$(".tabs button").forEach((b) => b.classList.toggle("active", b.dataset.tab === name));
  $$(".tab").forEach((t) => (t.hidden = t.id !== `tab-${name}`));
  store.set("tab", name);
  loaders[name]?.();
}
$$(".tabs button").forEach((b) => b.addEventListener("click", () => showTab(b.dataset.tab)));

/* ---------------- dashboard ---------------- */
async function loadDashboard() {
  $("#dash-connection").textContent = "Checking…";
  try {
    const p = await api("profile");
    state.me = p;
    $("#dash-connection").innerHTML =
      `<span class="pill ok">Connected</span> Records you create are owned by <b>${esc(p.name || p.email || p.id)}</b>` +
      (p.email ? ` <span class="muted">(${esc(p.email)})</span>` : "");
  } catch (e) {
    $("#dash-connection").innerHTML = `<span class="pill warn">Not connected</span> ${esc(e.message)}`;
  }
  try {
    const c = await api("searchContacts", { perPage: 5 });
    $("#kpi-contacts").textContent = (c.pagination?.total_entries ?? c.contacts?.length ?? 0).toLocaleString();
    $("#dash-recent").innerHTML = (c.contacts || []).length
      ? c.contacts.map((x) => `<li><b>${esc(x.name)}</b> <span class="muted">${esc(x.title || "")}${x.organization_name ? " · " + esc(x.organization_name) : ""}</span></li>`).join("")
      : `<li class="muted">No contacts yet — start in “Find prospects”.</li>`;
  } catch (e) {
    $("#dash-recent").innerHTML = `<li class="error">${esc(e.message)}</li>`;
  }
  try {
    const { deals } = await fetchDeals();
    const open = deals.filter((d) => !d.is_closed);
    const won = deals.filter((d) => d.is_won);
    const sum = (arr) => arr.reduce((s, d) => s + (Number(d.amount) || 0), 0);
    $("#kpi-deals").textContent = open.length;
    $("#kpi-pipeline").textContent = fmt(Math.round(sum(open) * 100));
    $("#kpi-won").textContent = fmt(Math.round(sum(won) * 100));
  } catch {
    ["#kpi-deals", "#kpi-pipeline", "#kpi-won"].forEach((s) => ($(s).textContent = "n/a"));
  }
}
loaders.dashboard = loadDashboard;
$("#dash-refresh").addEventListener("click", loadDashboard);

/* ---------------- prospects ---------------- */
// Target segments from ADB's sales focus. Hotels intentionally excluded.
const SEGMENTS = {
  restaurants: {
    label: "Restaurants & bars",
    titles: "owner, general manager, restaurant manager, executive chef, director of operations",
    industries: "restaurants, food & beverages",
  },
  condos: {
    label: "Condo associations / property management",
    titles: "community association manager, property manager, LCAM, building manager",
    industries: "real estate",
  },
  healthcare: {
    label: "Healthcare facilities",
    titles: "facilities manager, director of environmental services, administrator, operations manager",
    industries: "hospital & health care, medical practice",
  },
  offices: {
    label: "Offices & commercial buildings",
    titles: "facilities manager, office manager, operations manager",
    industries: "",
  },
  custom: { label: "Custom", titles: "", industries: "" },
};
const MIAMI = "Miami, Florida, Miami Beach, Florida, Aventura, Florida, Sunny Isles Beach, Florida, Hollywood, Florida, Coral Gables, Florida, Doral, Florida";
// Locations are "City, State" pairs — split on the state boundary, not every comma.
const parseLocations = (s) => (s.match(/[^,]+,\s*(Florida|FL)\b/gi) || list(s)).map((x) => x.trim());

$("#p-segment").innerHTML = Object.entries(SEGMENTS).map(([k, v]) => `<option value="${k}">${esc(v.label)}</option>`).join("");
function applySegment() {
  const s = SEGMENTS[$("#p-segment").value];
  if ($("#p-segment").value === "custom") return;
  $("#p-titles").value = s.titles;
  $("#p-industries").value = s.industries;
}
$("#p-segment").addEventListener("change", applySegment);
applySegment();
$("#p-locations").value = MIAMI;

async function searchProspects(page = 1) {
  const tbody = $("#prospect-table tbody");
  tbody.innerHTML = `<tr><td colspan="5" class="empty">Searching…</td></tr>`;
  try {
    const data = await api("searchPeople", {
      titles: list($("#p-titles").value),
      industries: list($("#p-industries").value),
      locations: parseLocations($("#p-locations").value),
      employeeRanges: $("#p-size").value ? [$("#p-size").value] : [],
      keywords: $("#p-keywords").value,
      page,
      perPage: 25,
    });
    state.prospects = { page, total: data.total_entries || 0, rows: data.people || [] };
    renderProspects();
  } catch (e) {
    tbody.innerHTML = `<tr><td colspan="5" class="empty error">${esc(e.message)}</td></tr>`;
  }
}
function renderProspects() {
  const { rows, page, total } = state.prospects;
  $("#prospect-meta").textContent = total ? `${total.toLocaleString()} matches in Apollo` : "";
  // Apollo serves at most 500 pages per search, whatever the page size.
  const pages = Math.max(1, Math.min(500, Math.ceil(total / 25)));
  $("#p-page").textContent = total ? `Page ${page} of ${pages}` : "";
  $("#p-prev").disabled = page <= 1;
  $("#p-next").disabled = page >= pages;
  $("#prospect-table tbody").innerHTML = rows.length
    ? rows.map((p, i) => {
        const o = p.organization || {};
        const tags = [p.has_email && "email", p.has_direct_phone === "Yes" && "phone"].filter(Boolean);
        return `<tr>
          <td><b>${esc(p.first_name)} ${esc(p.last_name_obfuscated || p.last_name || "")}</b></td>
          <td>${esc(p.title)}</td>
          <td>${esc(o.name)}</td>
          <td>${tags.map((t) => `<span class="pill">${t}</span>`).join(" ") || '<span class="muted">—</span>'}</td>
          <td><button class="btn sm primary" data-enrich="${i}">Enrich &amp; save</button></td>
        </tr>`;
      }).join("")
    : `<tr><td colspan="5" class="empty">No matches. Try fewer filters or broader titles.</td></tr>`;
}
$("#prospect-form").addEventListener("submit", (e) => { e.preventDefault(); searchProspects(1); });
$("#p-prev").addEventListener("click", () => searchProspects(state.prospects.page - 1));
$("#p-next").addEventListener("click", () => searchProspects(state.prospects.page + 1));

$("#prospect-table").addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-enrich]");
  if (!btn) return;
  const p = state.prospects.rows[+btn.dataset.enrich];
  const ok = await confirmModal(
    `<h3>Enrich &amp; save ${esc(p.first_name)}?</h3>
     <p>This calls Apollo People Enrichment to reveal their full name and work email, then saves them as a contact.</p>
     <p class="pill warn">Uses ~1 Apollo credit if data is found</p>
     <p class="muted small">Mobile numbers aren't requested (they cost 8 extra credits each).</p>`,
    "Spend credit & save"
  );
  if (!ok) return;
  btn.disabled = true;
  btn.textContent = "Saving…";
  try {
    const { person } = await api("enrichPerson", { id: p.id });
    if (!person) throw new Error("Apollo couldn't match this person — no credit charged.");
    const org = person.organization || {};
    const label = store.get("settings", {}).label || "ADB Sales Hub";
    const segment = SEGMENTS[$("#p-segment").value]?.label;
    const { contact } = await api("createContact", {
      first_name: person.first_name,
      last_name: person.last_name,
      title: person.title,
      organization_name: org.name || p.organization?.name,
      email: person.email || undefined,
      website_url: org.website_url || undefined,
      corporate_phone: org.primary_phone?.number || org.phone || undefined,
      present_raw_address: [person.city, person.state].filter(Boolean).join(", ") || undefined,
      label_names: [label, segment].filter(Boolean),
    });
    btn.textContent = "Saved ✓";
    toast(`Saved ${contact?.name || person.name}${person.email ? "" : " (no email found)"} to Apollo.`);
  } catch (err) {
    btn.disabled = false;
    btn.textContent = "Enrich & save";
    toast(err.message, true);
  }
});

/* ---------------- contacts ---------------- */
async function loadContacts(page = 1) {
  const tbody = $("#contact-table tbody");
  tbody.innerHTML = `<tr><td colspan="7" class="empty">Loading…</td></tr>`;
  try {
    const data = await api("searchContacts", { keywords: $("#c-q").value, page, perPage: 25 });
    state.contacts.page = page;
    state.contacts.total = data.pagination?.total_entries || 0;
    state.contacts.rows = data.contacts || [];
    state.contacts.selected.clear();
    renderContacts();
  } catch (e) {
    tbody.innerHTML = `<tr><td colspan="7" class="empty error">${esc(e.message)}</td></tr>`;
  }
}
function renderContacts() {
  const { rows, page, total, selected } = state.contacts;
  $("#c-page").textContent = total ? `Page ${page} of ${Math.ceil(total / 25)} · ${total.toLocaleString()} contacts` : "";
  $("#c-prev").disabled = page <= 1;
  $("#c-next").disabled = page * 25 >= total;
  $("#c-all").checked = false;
  $("#contact-table tbody").innerHTML = rows.length
    ? rows.map((c, i) => `<tr>
        <td><input type="checkbox" data-sel="${i}" ${selected.has(c.id) ? "checked" : ""} aria-label="Select ${esc(c.name)}" /></td>
        <td><b>${esc(c.name)}</b></td>
        <td>${esc(c.title)}</td>
        <td>${esc(c.organization_name)}</td>
        <td>${c.email ? `<a href="mailto:${esc(c.email)}">${esc(c.email)}</a>` : '<span class="muted">—</span>'}</td>
        <td>${esc(c.sanitized_phone || c.phone_numbers?.[0]?.sanitized_number || "")}</td>
        <td><div class="btn-row tight"><button class="btn sm" data-task="${i}">Task</button><button class="btn sm" data-propose="${i}">Proposal</button></div></td>
      </tr>`).join("")
    : `<tr><td colspan="7" class="empty">No contacts found.</td></tr>`;
  updateSelection();
}
function updateSelection() {
  const n = state.contacts.selected.size;
  $("#c-selected").textContent = `${n} selected`;
  $("#c-sequence").disabled = n === 0;
}
$("#contact-search").addEventListener("submit", (e) => { e.preventDefault(); loadContacts(1); });
$("#c-prev").addEventListener("click", () => loadContacts(state.contacts.page - 1));
$("#c-next").addEventListener("click", () => loadContacts(state.contacts.page + 1));
$("#c-all").addEventListener("change", (e) => {
  state.contacts.rows.forEach((c) => (e.target.checked ? state.contacts.selected.add(c.id) : state.contacts.selected.delete(c.id)));
  $$("[data-sel]").forEach((cb) => (cb.checked = e.target.checked));
  updateSelection();
});
$("#contact-table").addEventListener("change", (e) => {
  const cb = e.target.closest("[data-sel]");
  if (!cb) return;
  const c = state.contacts.rows[+cb.dataset.sel];
  cb.checked ? state.contacts.selected.add(c.id) : state.contacts.selected.delete(c.id);
  updateSelection();
});
$("#contact-table").addEventListener("click", async (e) => {
  const t = e.target.closest("[data-task]");
  const p = e.target.closest("[data-propose]");
  if (p) {
    const c = state.contacts.rows[+p.dataset.propose];
    newProposal({ prospect: c.organization_name || "", contact: c.name || "", role: c.title || "", accountId: c.account_id || "" });
    showTab("proposal");
    return;
  }
  if (!t) return;
  const c = state.contacts.rows[+t.dataset.task];
  if (!state.me) { try { state.me = await api("profile"); } catch (err) { return toast(err.message, true); } }
  const due = new Date(Date.now() + 86400000);
  due.setHours(10, 0, 0, 0);
  const local = new Date(due.getTime() - due.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  const r = await modal(
    `<h3>Follow-up task for ${esc(c.name)}</h3>
     <label>Type<select name="type"><option value="call">Call</option><option value="outreach_manual_email">Email</option><option value="action_item">To-do</option><option value="linkedin_step_connect">LinkedIn connect</option></select></label>
     <label>Due<input type="datetime-local" name="due" value="${local}" required /></label>
     <label>Priority<select name="priority"><option>high</option><option selected>medium</option><option>low</option></select></label>
     <label>Note<textarea name="note" rows="3" placeholder="e.g. Ask about current linen vendor and weekly volume"></textarea></label>`,
    "Create task"
  );
  if (!r) return;
  try {
    await api("createTask", {
      user_id: state.me.id, contact_id: c.id, type: r.type, priority: r.priority,
      due_at: new Date(r.due).toISOString(), note: r.note,
      title: `${r.type === "call" ? "Call" : "Follow up with"} ${c.name}`,
    });
    toast("Task created in Apollo.");
  } catch (err) { toast(err.message, true); }
});

$("#c-sequence").addEventListener("click", async () => {
  let seqs, mailboxes;
  try {
    [seqs, mailboxes] = await Promise.all([api("listSequences"), api("listEmailAccounts")]);
  } catch (err) { return toast(err.message, true); }
  const sequences = (seqs.emailer_campaigns || []).filter((s) => !s.archived);
  const accounts = mailboxes.email_accounts || [];
  if (!sequences.length) return toast("No sequences found in Apollo. Create one in Apollo first.", true);
  if (!accounts.length) return toast("No sending mailbox is linked in Apollo. Link one in Apollo settings first.", true);
  const def = store.get("settings", {}).mailbox;
  const r = await modal(
    `<h3>Add ${state.contacts.selected.size} contact(s) to a sequence</h3>
     <label>Sequence<select name="seq">${sequences.map((s) => `<option value="${esc(s.id)}">${esc(s.name)}${s.active ? "" : " (inactive)"}</option>`).join("")}</select></label>
     <label>Send from<select name="mb">${accounts.map((a) => `<option value="${esc(a.id)}" ${a.id === def ? "selected" : ""}>${esc(a.email)}</option>`).join("")}</select></label>
     <p class="muted small">Apollo skips contacts without a verified email or already in another sequence.</p>`,
    "Add to sequence"
  );
  if (!r) return;
  try {
    const out = await api("addToSequence", { sequence_id: r.seq, email_account_id: r.mb, contact_ids: [...state.contacts.selected] });
    const added = out.contacts?.length ?? state.contacts.selected.size;
    toast(`Added ${added} contact(s) to the sequence.`);
    state.contacts.selected.clear();
    renderContacts();
  } catch (err) { toast(err.message, true); }
});
loaders.contacts = () => { if (!state.contacts.rows.length) loadContacts(1); };

/* ---------------- price book ---------------- */
// Item names only — no default prices. ADB enters its own rates.
const DEFAULT_BOOK = ["Napkins", "Bar towels", "Bib aprons", "Waist aprons", "Chef coats", "Tablecloths", "Kitchen towels",
  "Floor mat 3x5", "Floor mat 4x6", "Logo mat 3x5", "Scraper mat 3x10"].map((name) => ({ name, unitPrice: "", replacementPct: "", replacementRate: "" }));
const priceBook = () => store.get("pricebook", DEFAULT_BOOK);

function renderPriceBook(rows = priceBook()) {
  $("#pb-table tbody").innerHTML = rows.map((r) => `<tr>
    <td><input data-k="name" value="${esc(r.name)}" /></td>
    <td><input data-k="unitPrice" type="number" step="0.001" min="0" value="${esc(r.unitPrice)}" /></td>
    <td><input data-k="replacementPct" type="number" step="0.1" min="0" value="${esc(r.replacementPct)}" /></td>
    <td><input data-k="replacementRate" type="number" step="0.01" min="0" value="${esc(r.replacementRate)}" /></td>
    <td><button class="btn sm ghost" data-del aria-label="Remove">✕</button></td></tr>`).join("");
}
const readRows = (tbody) => $$("tr", tbody).map((tr) => Object.fromEntries($$("[data-k]", tr).map((i) => [i.dataset.k, i.value])));
$("#pb-add").addEventListener("click", () => renderPriceBook([...readRows($("#pb-table tbody")), { name: "", unitPrice: "", replacementPct: "", replacementRate: "" }]));
$("#pb-table").addEventListener("click", (e) => { if (e.target.closest("[data-del]")) e.target.closest("tr").remove(); });
$("#pb-save").addEventListener("click", () => {
  store.set("pricebook", readRows($("#pb-table tbody")).filter((r) => r.name.trim()));
  fillPresetSelect();
  toast("Price book saved.");
});
function fillPresetSelect() {
  $("#pr-add-preset").innerHTML = `<option value="">+ From price book…</option>` +
    priceBook().map((r, i) => `<option value="${i}">${esc(r.name)}${r.unitPrice ? ` — $${esc(r.unitPrice)}` : ""}</option>`).join("");
}

/* ---------------- proposal ---------------- */
const field = (id) => $("#pr-" + id);
function itemRow(it = {}) {
  return `<tr>
    <td><input data-k="name" value="${esc(it.name)}" placeholder="Item" /></td>
    <td><input data-k="qty" type="number" min="0" step="1" value="${esc(it.qty)}" /></td>
    <td><input data-k="unitPrice" type="number" min="0" step="0.001" value="${esc(it.unitPrice)}" /></td>
    <td><input data-k="replacementPct" type="number" min="0" step="0.1" value="${esc(it.replacementPct)}" /></td>
    <td><input data-k="replacementRate" type="number" min="0" step="0.01" value="${esc(it.replacementRate)}" /></td>
    <td class="num" data-out>—</td>
    <td><button class="btn sm ghost" data-del aria-label="Remove row">✕</button></td></tr>`;
}
function readProposal() {
  return {
    prospect: field("prospect").value.trim(),
    contact: field("contact").value.trim(),
    role: field("role").value.trim(),
    date: field("date").value,
    frequency: field("frequency").value,
    start: field("start").value,
    current: field("current").value,
    accountId: field("account-id").value,
    items: readRows($("#pr-items tbody")),
  };
}
function newProposal(p = {}) {
  field("prospect").value = p.prospect || "";
  field("contact").value = p.contact || "";
  field("role").value = p.role || "";
  field("date").value = p.date || today();
  field("frequency").value = p.frequency || "Weekly";
  field("start").value = p.start || "";
  field("current").value = p.current || "";
  field("account-id").value = p.accountId || "";
  $("#pr-items tbody").innerHTML = (p.items?.length ? p.items : [{}]).map(itemRow).join("");
  renderProposal();
}
const longDate = (d) => (d ? new Date(d + "T12:00:00").toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" }) : "");

function renderProposal() {
  const p = readProposal();
  const r = priceProposal(p.items, p.current);
  $$("#pr-items tbody tr").forEach((tr, i) => ($("[data-out]", tr).textContent = fmt(r.lines[i].totalCents)));

  const flags = proposalFlags(p.items, r);
  if (!p.prospect) flags.unshift("Prospect name is missing.");
  $("#pr-flags").innerHTML = flags.length ? flags.map((f) => `<li>${esc(f)}</li>`).join("") : `<li class="none">✓ No red flags.</li>`;
  $("#pr-verify").innerHTML = r.mathVerified
    ? `<span class="pill ok">Math verified</span> rows sum to the weekly total of ${fmt(r.weeklyCents)}.`
    : `<span class="pill warn">Check math</span>`;

  const rows = r.lines.filter((l) => l.name || l.qty);
  const repl = (l) => (l.replacementPct ? `${l.replacementPct}% at $${l.replacementRate.toFixed(2)}/pc` : "None");
  $("#proposal-doc").innerHTML = `
    <header>
      <div class="doc-brand">STAR LINEN SERVICE <span class="muted">by America's Dust Busters</span></div>
      <h2>Service Proposal for ${esc(p.prospect || "[Prospect]")}</h2>
      <div class="muted">${p.contact ? `Prepared for ${esc(p.contact)}${p.role ? ", " + esc(p.role) : ""} · ` : ""}${esc(longDate(p.date))}</div>
    </header>
    <h4>Why ADB</h4>
    <ul>
      <li>The largest independently owned linen and mat service in Miami, since 1988, with our own laundry plant and delivery fleet. Quality and schedule are controlled locally.</li>
      <li>Transparent per-unit pricing. What you see below is what you pay, with no hidden fees.</li>
      <li>Flexible terms and a local team you can reach directly.</li>
    </ul>
    <h4>Pricing</h4>
    <div class="table-wrap"><table class="table">
      <thead><tr><th>Item</th><th class="num">Weekly qty</th><th class="num">Unit price</th><th class="num">Weekly rental</th><th>Replacement terms</th><th class="num">Weekly repl.</th><th class="num">Weekly total</th></tr></thead>
      <tbody>${rows.length ? rows.map((l) => `<tr>
        <td>${esc(l.name)}</td><td class="num">${l.qty.toLocaleString()}</td><td class="num">$${l.unitPrice.toFixed(Math.round(l.unitPrice * 1000) % 10 ? 3 : 2)}</td>
        <td class="num">${fmt(l.rentalCents)}</td><td>${esc(repl(l))}</td><td class="num">${fmt(l.replacementCents)}</td><td class="num"><b>${fmt(l.totalCents)}</b></td></tr>`).join("")
        : `<tr><td colspan="7" class="empty">Add items to price this account.</td></tr>`}</tbody>
    </table></div>
    <div class="totals">
      <div><span>Weekly</span><strong>${fmt(r.weeklyCents)}</strong></div>
      <div><span>Monthly</span><strong>${fmt(r.monthlyCents)}</strong></div>
      <div><span>Annual</span><strong>${fmt(r.annualCents)}</strong></div>
    </div>
    ${r.savings ? `<h4>Savings vs. current vendor</h4>
      <p>Current weekly spend ${fmt(r.savings.currentWeeklyCents)} → ADB ${fmt(r.weeklyCents)}:
      <b>${fmt(r.savings.weeklyCents)}/week</b>, <b>${fmt(r.savings.annualCents)}/year</b> (${r.savings.pct}%).</p>` : ""}
    <h4>Service terms</h4>
    <ul>
      <li>Delivery: ${esc(p.frequency)}${p.start ? `, starting ${esc(longDate(p.start))}` : ""}.</li>
      <li>Includes pickup, professional laundering, and delivery by ADB's own route drivers.</li>
      <li>Replacement charges cover lost or damaged goods, as listed above.</li>
    </ul>
    <h4>Next step</h4>
    <p>Sign below and we'll schedule your first delivery.</p>
    <footer>
      <b>Manny Ruiz, CFO</b> · America's Dust Busters · 222 NE 68 St., Miami FL 33138<br />
      305-754-0204 · amerdust@comcast.net
    </footer>`;
  return r;
}

$("#pr-items").addEventListener("input", renderProposal);
$("#pr-items").addEventListener("click", (e) => { if (e.target.closest("[data-del]")) { e.target.closest("tr").remove(); renderProposal(); } });
$$("#tab-proposal .form-grid input, #tab-proposal .form-grid select").forEach((el) => el.addEventListener("input", renderProposal));
$("#pr-add").addEventListener("click", () => { $("#pr-items tbody").insertAdjacentHTML("beforeend", itemRow()); renderProposal(); });
$("#pr-add-preset").addEventListener("change", (e) => {
  const it = priceBook()[+e.target.value];
  e.target.value = "";
  if (!it) return;
  // Replace an empty first row instead of leaving it dangling.
  const rows = $$("#pr-items tbody tr");
  if (rows.length === 1 && !readRows($("#pr-items tbody"))[0].name) rows[0].remove();
  $("#pr-items tbody").insertAdjacentHTML("beforeend", itemRow({ ...it, qty: "" }));
  renderProposal();
});
$("#pr-new").addEventListener("click", () => newProposal());
$("#pr-print").addEventListener("click", () => window.print());

function refreshDrafts() {
  const drafts = store.get("drafts", {});
  $("#pr-drafts").innerHTML = `<option value="">Saved drafts (${Object.keys(drafts).length})…</option>` +
    Object.keys(drafts).sort().map((k) => `<option>${esc(k)}</option>`).join("");
}
$("#pr-save").addEventListener("click", () => {
  const p = readProposal();
  if (!p.prospect) return toast("Add a prospect name first.", true);
  const drafts = store.get("drafts", {});
  drafts[p.prospect] = p;
  store.set("drafts", drafts);
  refreshDrafts();
  toast("Draft saved in this browser.");
});
$("#pr-drafts").addEventListener("change", (e) => {
  const d = store.get("drafts", {})[e.target.value];
  if (d) newProposal(d);
  e.target.value = "";
});

$("#pr-deal").addEventListener("click", async () => {
  const p = readProposal();
  const r = renderProposal();
  if (!p.prospect) return toast("Add a prospect name first.", true);
  if (!r.annualCents) return toast("The proposal total is $0 — add items first.", true);
  const ok = await confirmModal(
    `<h3>Create deal in Apollo?</h3>
     <p><b>${esc(p.prospect)} — Linen &amp; mat program</b><br />Amount: <b>${fmt(r.annualCents)}</b> (annual value)</p>
     ${p.accountId ? "" : `<p class="muted small">Not linked to an Apollo account. Start the proposal from a contact's “Proposal” button to link it.</p>`}`,
    "Create deal"
  );
  if (!ok) return;
  try {
    await api("createDeal", {
      name: `${p.prospect} — Linen & mat program`,
      amount: r.annualCents / 100,
      account_id: p.accountId || undefined,
      opportunity_stage_id: field("stage").value || undefined,
      closed_date: field("close").value || undefined,
    });
    toast("Deal created in Apollo.");
  } catch (err) { toast(err.message, true); }
});

async function loadStages() {
  if (state.stages.length) return state.stages;
  try {
    const d = await api("listDealStages");
    state.stages = (d.opportunity_stages || []).sort((a, b) => (a.display_order ?? 0) - (b.display_order ?? 0));
    field("stage").innerHTML = `<option value="">Default stage</option>` + state.stages.map((s) => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join("");
  } catch { /* stages are optional */ }
  return state.stages;
}
loaders.proposal = loadStages;

/* ---------------- pipeline ---------------- */
async function fetchDeals() {
  const all = [];
  for (let page = 1; page <= 5; page++) {
    const d = await api("listDeals", { page, perPage: 100 });
    all.push(...(d.opportunities || []));
    const tp = d.pagination?.total_pages ?? 1;
    if (page >= tp) break;
  }
  return { deals: all };
}
async function loadPipeline() {
  const board = $("#pipeline-board");
  board.innerHTML = `<p class="muted">Loading…</p>`;
  try {
    const [stages, { deals }] = await Promise.all([loadStages(), fetchDeals()]);
    const cols = stages.map((s) => ({ id: s.id, name: s.name, deals: [] }));
    const other = { id: null, name: "No stage", deals: [] };
    deals.forEach((d) => (cols.find((c) => c.id === d.opportunity_stage_id) || other).deals.push(d));
    if (other.deals.length) cols.push(other);
    board.innerHTML = cols.length
      ? cols.map((c) => {
          const total = c.deals.reduce((s, d) => s + (Number(d.amount) || 0), 0);
          return `<div class="column"><h3><span>${esc(c.name)}</span><span class="muted">${fmt(Math.round(total * 100))}</span></h3>
            ${c.deals.map((d) => `<div class="deal"><strong>${esc(d.name)}</strong><span class="muted small">${fmt(Math.round((Number(d.amount) || 0) * 100))}${d.closed_date ? " · close " + esc(d.closed_date.slice(0, 10)) : ""}</span></div>`).join("") || '<p class="muted small">No deals</p>'}
          </div>`;
        }).join("")
      : `<p class="muted">No deal stages found in Apollo.</p>`;
  } catch (e) {
    board.innerHTML = `<p class="error">${esc(e.message)}</p>`;
  }
}
loaders.pipeline = loadPipeline;
$("#pl-refresh").addEventListener("click", loadPipeline);

/* ---------------- settings ---------------- */
loaders.settings = async () => {
  renderPriceBook();
  const s = store.get("settings", {});
  $("#set-label").value = s.label || "ADB Sales Hub";
  // Disabled until the list loads, so saving can't wipe the stored mailbox with the placeholder.
  $("#set-mailbox").disabled = true;
  try {
    const d = await api("listEmailAccounts");
    $("#set-mailbox").innerHTML = `<option value="">None</option>` +
      (d.email_accounts || []).map((a) => `<option value="${esc(a.id)}" ${a.id === s.mailbox ? "selected" : ""}>${esc(a.email)}</option>`).join("");
    $("#set-mailbox").disabled = false;
  } catch (e) {
    $("#set-mailbox").innerHTML = `<option value="">${esc(e.message)}</option>`;
  }
};
$("#set-save").addEventListener("click", () => {
  const mb = $("#set-mailbox");
  store.set("settings", { label: $("#set-label").value.trim(), mailbox: mb.disabled ? store.get("settings", {}).mailbox : mb.value });
  toast("Settings saved.");
});
$("#usage-load").addEventListener("click", async () => {
  $("#usage").textContent = "Loading…";
  try {
    const d = await api("usageStats");
    const rows = Object.entries(d).slice(0, 30).map(([k, v]) => {
      let name = k; try { name = JSON.parse(k).join(" "); } catch { /* keep raw */ }
      return `<tr><td>${esc(name)}</td><td class="num">${esc(v.day?.consumed ?? "—")} / ${esc(v.day?.limit ?? "—")}</td><td class="num">${esc(v.minute?.limit ?? "—")}/min</td></tr>`;
    });
    $("#usage").innerHTML = `<div class="table-wrap"><table class="table"><thead><tr><th>Endpoint</th><th class="num">Today</th><th class="num">Rate</th></tr></thead><tbody>${rows.join("")}</tbody></table></div>`;
  } catch (e) {
    $("#usage").textContent = e.message;
  }
});

/* ---------------- boot ---------------- */
let started = false;
function start() {
  show("app");
  if (started) return;
  started = true;
  fillPresetSelect();
  refreshDrafts();
  newProposal();
  showTab(store.get("tab", "dashboard"));
}

let cfg = null; // { supabaseUrl, supabaseKey } from /api/config

async function initSupabase() {
  let res;
  try {
    res = await fetch("/api/config");
  } catch {
    throw new Error("Can't reach the ADB Sales Hub server. Check your connection and try again.");
  }
  const data = await res.json().catch(() => null);
  if (!res.ok || !data) throw new Error(data?.error || `Could not load app settings (server returned ${res.status}).`);
  if (!data.supabaseUrl || !data.supabaseKey) throw new Error("App settings are incomplete: the Supabase URL or key is missing.");
  if (!window.supabase?.createClient) throw new Error("The sign-in library didn't load. Reload the page.");
  cfg = data;
  sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseKey, {
    auth: { flowType: "pkce", persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
  });
  // Fires once with the current session (including right after the Google redirect),
  // then on sign-in / sign-out. Token refreshes don't need a re-render.
  sb.auth.onAuthStateChange((event, session) => {
    if (event === "TOKEN_REFRESHED" || event === "USER_UPDATED") return;
    setTimeout(() => onSession(session), 0); // don't await Supabase calls inside the callback
  });
}

/** Resolves to "" if Supabase Auth answers and Google is enabled, else a message for the user. */
async function checkAuthService() {
  let res;
  try {
    res = await fetch(`${cfg.supabaseUrl}/auth/v1/settings`, { headers: { apikey: cfg.supabaseKey } });
  } catch {
    return "Can't reach the sign-in service (Supabase). The project may be paused or deleted, or SUPABASE_URL in Netlify is wrong.";
  }
  if (!res.ok) return `The sign-in service (Supabase) returned ${res.status}. Check SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY in Netlify.`;
  const s = await res.json().catch(() => ({}));
  if (s.external && !s.external.google) return "Google sign-in isn't enabled in Supabase (Authentication → Providers → Google).";
  return "";
}

/** An OAuth error (e.g. ?error_description=...) or a failed code exchange comes back in the URL. */
function takeRedirectError() {
  const url = new URL(window.location.href);
  const hash = new URLSearchParams(url.hash.slice(1));
  const msg = url.searchParams.get("error_description") || hash.get("error_description") ||
    url.searchParams.get("error") || hash.get("error");
  if (!msg && !url.searchParams.has("code")) return "";
  ["error", "error_code", "error_description", "code"].forEach((k) => url.searchParams.delete(k));
  window.history.replaceState(window.history.state, "", url.pathname + url.search);
  return msg ? `Google sign-in failed: ${msg}` : "";
}

(async function boot() {
  try {
    await initSupabase();
  } catch (e) {
    return loginError(e.message);
  }
  // Check Supabase in parallel: if it's unreachable, restoring a saved session can retry for
  // ~30s, and the page would otherwise stay blank. Don't pull an already-open app away.
  const health = checkAuthService();
  health.then((problem) => {
    if (!problem) return;
    $("#login-error").textContent = problem;
    if ($("#app").hidden && $("#pending").hidden) show("login");
  });
  // initialize() is already running; awaiting it surfaces a failed PKCE code exchange.
  const { error } = await sb.auth.initialize();
  const redirectError = takeRedirectError();
  if (error || redirectError) loginError((await health) || redirectError || `Google sign-in failed: ${error.message}`);
})();
