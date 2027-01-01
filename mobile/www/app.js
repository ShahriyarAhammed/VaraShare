/* VaraShare frontend */
const $ = (s) => document.querySelector(s);
const $$ = (s) => document.querySelectorAll(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const stars = (r) => r == null ? "No ratings" : `<span class="stars">${"★".repeat(Math.round(r))}${"☆".repeat(5 - Math.round(r))}</span> ${r}`;
const fmtWhen = (iso) => iso ? new Date(iso).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : "Instant";
const toIsoOrNull = (localVal) => {
  if (!localVal) return null;
  const d = new Date(localVal); // datetime-local is local time
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};
const telHref = (phone) => {
  const cleaned = String(phone || "").trim().replace(/[^\d+]/g, "");
  return cleaned ? `tel:${cleaned}` : "";
};

const GENDER_LABELS = {
  male: "Male",
  female: "Female",
  other: "Other",
  prefer_not_to_say: "Prefer not to say",
};
const genderLabel = (g) => GENDER_LABELS[g] || (g ? String(g) : "Not specified");
const fmtDate = (iso) => {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "—" : d.toLocaleDateString([], { year: "numeric", month: "short", day: "numeric" });
};

function initialsOf(name) {
  const parts = String(name || "").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "";
  return parts.slice(0, 2).map((w) => w[0].toUpperCase()).join("");
}

const PERSON_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="4"></circle><path d="M4 20a8 8 0 0 1 16 0"></path></svg>`;

function safeAvatarSrc(url) {
  const u = String(url || "").trim();
  return /^(data:image\/(jpeg|png|webp);base64,|https?:\/\/|\/)/i.test(u) ? u : "";
}

function avatarHtml(url, name, sizeCls = "") {
  const src = safeAvatarSrc(url);
  const init = initialsOf(name);
  const fallback = init ? esc(init) : PERSON_SVG;
  return `<span class="avatar ${sizeCls}"><span class="avatar-fallback">${fallback}</span>${src ? `<img src="${esc(src)}" alt="${init ? esc(name) : "Profile photo"}" loading="lazy" onerror="this.remove()" />` : ""}</span>`;
}

function trustBlockHtml({ url, name, gender, createdAt, completed, large = false }) {
  return `<div class="trust-block${large ? " first" : ""}">
    ${avatarHtml(url, name, large ? "lg" : "")}
    <div class="trust-info">
      ${name ? `<div class="trust-name">${esc(name)}</div>` : ""}
      <div class="trust-chips">
        <span class="trust-chip">${esc(genderLabel(gender))}</span>
        <span class="trust-chip">✅ ${Number(completed || 0)} completed ${Number(completed) === 1 ? "ride" : "rides"}</span>
      </div>
      <div class="trust-since">Member since ${esc(fmtDate(createdAt))}</div>
    </div>
  </div>`;
}

/* Client-side avatar compression: resize to max ~360px, JPEG, target < 150 KB */
const ALLOWED_IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"];
async function loadDrawable(file) {
  if (window.createImageBitmap) {
    try { return await createImageBitmap(file); } catch {}
  }
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("Could not read image file")); };
    img.src = url;
  });
}

function dataUrlBytes(dataUrl) {
  const b64 = String(dataUrl).split(",")[1] || "";
  return Math.floor((b64.length * 3) / 4);
}

async function compressAvatar(file, maxDim = 360, targetBytes = 150 * 1024) {
  if (!file || !ALLOWED_IMAGE_TYPES.includes((file.type || "").toLowerCase())) {
    throw new Error("Only JPEG, PNG, or WEBP images are allowed");
  }
  const drawable = await loadDrawable(file);
  const w0 = drawable.width || drawable.naturalWidth;
  const h0 = drawable.height || drawable.naturalHeight;
  if (!w0 || !h0) {
    if (drawable.close) drawable.close();
    throw new Error("Invalid image dimensions");
  }
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  try {
    const passes = [[maxDim, [0.85, 0.75, 0.65]], [300, [0.75, 0.6, 0.45]], [220, [0.6, 0.45]]];
    for (const [dim, qualities] of passes) {
      const scale = Math.min(1, dim / Math.max(w0, h0));
      canvas.width = Math.max(1, Math.round(w0 * scale));
      canvas.height = Math.max(1, Math.round(h0 * scale));
      ctx.fillStyle = "#FFFFFF";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(drawable, 0, 0, canvas.width, canvas.height);
      for (const q of qualities) {
        const dataUrl = canvas.toDataURL("image/jpeg", q);
        if (dataUrlBytes(dataUrl) <= targetBytes) return dataUrl;
      }
    }
    return canvas.toDataURL("image/jpeg", 0.4);
  } finally {
    if (drawable.close) drawable.close();
  }
}

async function uploadAvatarDataUrl(dataUrl) {
  return api("/api/users/me/avatar", { method: "POST", json: { data_url: dataUrl } });
}

let token = localStorage.getItem("token");
let me = null;
let requestsUnread = 0;

function updateRequestsBadge() {
  document.querySelectorAll("[data-view='requests'] .nav-badge").forEach((b) => {
    b.textContent = requestsUnread > 99 ? "99+" : String(requestsUnread);
    b.classList.toggle("hidden", requestsUnread <= 0);
  });
}

function resetRequestsBadge() {
  requestsUnread = 0;
  updateRequestsBadge();
}

let toastTimer = null;
function toast(msg, duration = 2500) {
  const t = $("#toast"); t.textContent = msg; t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), duration);
}

/* Subtle in-app notification sound + optional Capacitor Local Notifications */
let notifyAudioCtx = null;
function playNotifySound() {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    notifyAudioCtx = notifyAudioCtx || new Ctx();
    if (notifyAudioCtx.state === "suspended") notifyAudioCtx.resume().catch(() => {});
    const now = notifyAudioCtx.currentTime;
    const osc = notifyAudioCtx.createOscillator();
    const gain = notifyAudioCtx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(880, now);
    osc.frequency.setValueAtTime(1174, now + 0.09);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(0.05, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.28);
    osc.connect(gain); gain.connect(notifyAudioCtx.destination);
    osc.start(now);
    osc.stop(now + 0.3);
  } catch {}
}

async function tryNativeNotification(title, body, extra = {}) {
  try {
    // Only use Local Notifications if the plugin is already present on native bridge.
    const ln = window.Capacitor?.Plugins?.LocalNotifications;
    if (!ln || !IS_NATIVE) return false;
    const check = await ln.checkPermissions?.();
    let granted = check?.display === "granted";
    if (!granted && ln.requestPermissions) {
      const req = await ln.requestPermissions();
      granted = req?.display === "granted";
    }
    if (!granted) return false;
    await ln.schedule({
      notifications: [{
        id: Math.floor(Date.now() % 2000000000),
        title,
        body: body || title,
        extra,
      }],
    });
    return true;
  } catch {
    return false; // Safe fallback: in-app notification was already shown.
  }
}

function notifyUserInApp(message, opts = {}) {
  toast(message, opts.duration || 5200);
  playNotifySound();
  tryNativeNotification("VaraShare", message, opts.extra || {}).catch(() => {});
}

function handleRideNotification(msg) {
  const text = msg.message || "Ride request update";
  notifyUserInApp(text, { extra: { type: msg.type, requestId: msg.request_id } });
  const onRequests = !$("#panel-requests").classList.contains("hidden");
  const rideEnded = ["completion_finalized", "request_cancelled", "cancelled"].includes(msg.type);
  if (rideEnded) {
    // Completed/cancelled rides invalidate cached matches and active route lists.
    refreshRidesAndRequests().catch(() => {});
  } else if (onRequests) {
    loadRequests().catch(() => {});
  }
  if (!onRequests) {
    requestsUnread += 1;
    updateRequestsBadge();
  }
  if (msg.type === "completion_finalized" && msg.other_user_id) {
    // Partner confirmed completion -> open review modal automatically.
    promptReview(msg.other_user_id, msg.other_name || "your ride partner");
  }
}

const IS_NATIVE = !!window.Capacitor?.isNativePlatform?.();
// Hardcoded production backend for both web and native builds (HTTP API + WebSockets).
const API_BASE = "https://varashare.onrender.com";
localStorage.removeItem("apiBase"); // clear legacy user-configured server URLs

async function api(path, opts = {}) {
  const headers = opts.headers || {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (opts.json) { headers["Content-Type"] = "application/json"; opts.body = JSON.stringify(opts.json); }
  const res = await fetch(API_BASE + path, { ...opts, headers });
  if (res.status === 401 && token) { logout(); throw new Error("Session expired"); }
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const d = data.detail;
    throw new Error(Array.isArray(d) ? d.map((x) => x.msg).join(", ") : d || "Request failed");
  }
  return data;
}

/* ---------------- AUTH (FR-01) ---------------- */
function setAuthTab(tabName) {
  $$(".tab").forEach((x) => x.classList.toggle("active", x.dataset.tab === tabName));
  $("#login-form").classList.toggle("hidden", tabName !== "login");
  $("#signup-form").classList.toggle("hidden", tabName !== "signup");
  $("#auth-error").textContent = "";
}
$$(".tab").forEach((t) => t.onclick = () => setAuthTab(t.dataset.tab));
$$("[data-switch-tab]").forEach((b) => b.onclick = () => setAuthTab(b.dataset.switchTab));

$("#login-form").onsubmit = async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  const body = new URLSearchParams({ username: f.get("email"), password: f.get("password") });
  try {
    const r = await api("/api/auth/login", { method: "POST", body });
    setToken(r.access_token);
  } catch (err) { $("#auth-error").textContent = err.message; }
};

$("#signup-form").onsubmit = async (e) => {
  e.preventDefault();
  const payload = Object.fromEntries(new FormData(e.target));
  if (!payload.gender) { $("#auth-error").textContent = "Please select your gender."; return; }
  try {
    const r = await api("/api/auth/signup", { method: "POST", json: payload });
    setToken(r.access_token);
  } catch (err) { $("#auth-error").textContent = err.message; }
};

function setToken(t) { token = t; localStorage.setItem("token", t); boot(); }
function logout() { token = null; localStorage.removeItem("token"); if (ws) ws.close(); location.reload(); }
$("#logout").onclick = logout;

/* ---------------- NAV ---------------- */
let invalidateTimer = null;
$$(".nav").forEach((n) => n.onclick = () => {
  const view = n.dataset.view;
  $$(".nav").forEach((x) => x.classList.toggle("active", x.dataset.view === view));
  ["post", "requests", "reviews", "profile"].forEach((v) => $(`#panel-${v}`).classList.toggle("hidden", v !== view));
  if (view === "requests") { resetRequestsBadge(); loadRequests(); }
  if (view === "reviews") loadReviewsPage();
  if (view === "profile") loadProfile();
  // Keep Leaflet tiles/layout sized cleanly after tab & sheet transitions
  requestAnimationFrame(() => { map.invalidateSize({ animate: false, pan: false }); syncSheetHeight(); });
  clearTimeout(invalidateTimer);
  invalidateTimer = setTimeout(() => { map.invalidateSize({ animate: false, pan: false }); syncSheetHeight(); }, 140);
});

/* ---------------- PROFILE & AVAILABILITY (FR-01, FR-06) ---------------- */
async function loadMe() {
  me = await api("/api/users/me");
  $("#availability").checked = me.is_available;
  $(".switch span").textContent = me.is_available ? "Available" : "Unavailable";
}

async function loadProfile() {
  await loadMe();
  const f = $("#profile-form");
  f.name.value = me.name; f.phone.value = me.phone || ""; f.gender.value = me.gender || "";
  $("#profile-trust").innerHTML = trustBlockHtml({
    url: me.avatar_url, name: me.name, gender: me.gender,
    createdAt: me.created_at, completed: me.completed_rides_count, large: true,
  });
  $("#profile-rating").innerHTML = `<b>${esc(me.email)}</b><br>📞 ${esc(me.phone || "No phone")}<br>Gender: ${esc(genderLabel(me.gender))} · Member since ${esc(fmtDate(me.created_at))}<br>Completed rides: <b>${Number(me.completed_rides_count || 0)}</b><br>Rating: ${stars(me.avg_rating)} (${me.review_count} reviews)`;
  $("#profile-reviews").innerHTML = me.reviews.length ? me.reviews.map(reviewHtml).join("") : '<li class="muted">No reviews yet.</li>';
}

const reviewHtml = (r) => `<li>${stars(r.rating)}<br>${esc(r.comment) || "<i class='muted'>No comment</i>"}
  <div class="muted">${r.reviewer_name ? "by " + esc(r.reviewer_name) + " · " : ""}${new Date(r.created_at).toLocaleDateString()}</div></li>`;

$("#profile-form").onsubmit = async (e) => {
  e.preventDefault();
  const f = e.target;
  const name = f.name.value.trim();
  const phone = f.phone.value.trim();
  const gender = f.gender.value;
  if (!name) { toast("Name cannot be empty"); return; }
  if (!gender) { toast("Please select your gender"); return; }
  try {
    await api("/api/users/me", { method: "PATCH", json: { name, phone, gender } });
    toast("Profile saved"); loadProfile();
  } catch (err) { toast(err.message); }
};

$("#profile-avatar-input").onchange = async (e) => {
  const file = e.target.files && e.target.files[0];
  if (!file) return;
  const status = $("#avatar-status");
  try {
    status.textContent = "Compressing…";
    const dataUrl = await compressAvatar(file);
    status.textContent = "Uploading…";
    await uploadAvatarDataUrl(dataUrl);
    await loadProfile();
    status.textContent = "";
    toast("Profile photo updated");
  } catch (err) {
    status.textContent = "";
    toast("Photo upload failed: " + err.message, 4000);
  } finally {
    e.target.value = "";
  }
};

$("#availability").onchange = async (e) => {
  try {
    await api("/api/users/me/availability", { method: "PATCH", json: { is_available: e.target.checked } });
    await loadMe();
    toast(me.is_available ? "You are now available" : "Availability OFF — incoming requests blocked");
    loadRequests().catch(() => {});
  } catch (err) { toast(err.message); e.target.checked = !e.target.checked; }
};

/* ---------------- BOTTOM SHEET (mobile, shared across all tabs) ---------------- */
const SHEET_EXPANDED_VH = 0.69; // default on open: slightly higher than old 55%
const SHEET_COLLAPSED_PEEK = 72; // visible peek above bottom nav (handle + a bit of content)
let sheetState = "expanded";
let sheetHeightPx = null;

function isMobileSheet() { return window.matchMedia("(max-width: 768px)").matches; }

function sheetLimits() {
  const main = document.querySelector("main");
  const h = main ? main.getBoundingClientRect().height : window.innerHeight * 0.7;
  const nav = document.querySelector(".bottom-nav");
  const navH = (isMobileSheet() && nav) ? nav.getBoundingClientRect().height : 0;
  const maxH = Math.min(h * 0.9, h - 56); // leave map visible at top
  const minH = Math.min(navH + SHEET_COLLAPSED_PEEK, maxH);
  const expanded = Math.max(minH, Math.min(h * SHEET_EXPANDED_VH, maxH));
  return { minH, maxH, expanded, containerH: h };
}

function applySheetHeight(px, animate = true) {
  const sidebar = $("#sidebar");
  if (!sidebar || !isMobileSheet()) return;
  const { minH, maxH } = sheetLimits();
  sheetHeightPx = Math.max(minH, Math.min(maxH, px));
  sidebar.classList.toggle("snapping", animate);
  sidebar.classList.toggle("dragging", !animate);
  sidebar.style.height = `${Math.round(sheetHeightPx)}px`;
}

function setSheetState(state, animate = true) {
  if (!isMobileSheet()) return;
  sheetState = state;
  const { minH, expanded } = sheetLimits();
  applySheetHeight(state === "collapsed" ? minH : expanded, animate);
  // Let Leaflet adapt to changed visible area.
  requestAnimationFrame(() => map?.invalidateSize({ animate: false, pan: false }));
  setTimeout(() => map?.invalidateSize({ animate: false, pan: false }), animate ? 320 : 80);
}

function syncSheetHeight() {
  if (!isMobileSheet()) {
    const sidebar = $("#sidebar");
    if (sidebar) { sidebar.style.height = ""; sidebar.classList.remove("snapping", "dragging"); }
    return;
  }
  if (sheetHeightPx == null) setSheetState("expanded", false);
  else applySheetHeight(sheetState === "collapsed" ? sheetLimits().minH : Math.max(sheetHeightPx, sheetLimits().expanded), false);
}

function initBottomSheet() {
  const sidebar = $("#sidebar");
  const handle = $("#sheet-handle");
  if (!sidebar || !handle) return;

  const onResize = () => {
    if (!isMobileSheet()) { syncSheetHeight(); return; }
    // Re-clamp to current viewport/orientation.
    const { minH, expanded } = sheetLimits();
    if (sheetState === "collapsed") applySheetHeight(minH, false);
    else applySheetHeight(expanded, false);
  };
  window.addEventListener("resize", onResize);
  window.addEventListener("orientationchange", () => setTimeout(onResize, 120));

  let dragging = false;
  let startY = 0;
  let startH = 0;
  let pointerId = null;
  let moved = false;

  const begin = (e) => {
    if (!isMobileSheet()) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    dragging = true; moved = false;
    pointerId = e.pointerId;
    startY = e.clientY;
    startH = sidebar.getBoundingClientRect().height;
    sidebar.classList.add("dragging");
    sidebar.classList.remove("snapping");
    handle.setPointerCapture?.(e.pointerId);
  };

  const move = (e) => {
    if (!dragging || e.pointerId !== pointerId) return;
    const dy = startY - e.clientY; // drag up => taller
    if (Math.abs(dy) > 6) moved = true;
    applySheetHeight(startH + dy, false);
    e.preventDefault();
  };

  const end = (e) => {
    if (!dragging || (pointerId != null && e.pointerId !== pointerId)) return;
    dragging = false;
    sidebar.classList.remove("dragging");
    const { minH, expanded, maxH } = sheetLimits();
    const current = sidebar.getBoundingClientRect().height;
    // Tap toggles when there was no meaningful drag.
    if (!moved) {
      setSheetState(sheetState === "collapsed" ? "expanded" : "collapsed");
      return;
    }
    // Snap to nearest state (collapsed or expanded). Allow "extra expanded" if dragged very high.
    const mid = (minH + expanded) / 2;
    if (current > expanded + (maxH - expanded) * 0.45) {
      applySheetHeight(maxH, true); sheetState = "expanded";
    } else if (current >= mid) {
      setSheetState("expanded");
    } else {
      setSheetState("collapsed");
    }
  };

  handle.addEventListener("pointerdown", begin);
  handle.addEventListener("pointermove", move);
  handle.addEventListener("pointerup", end);
  handle.addEventListener("pointercancel", end);
  handle.addEventListener("click", (e) => {
    // Keyboard/click accessibility (pointer tap handled above via moved flag).
    if (e.detail === 0) setSheetState(sheetState === "collapsed" ? "expanded" : "collapsed");
  });
  handle.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setSheetState(sheetState === "collapsed" ? "expanded" : "collapsed"); }
  });
}

/* ---------------- MAP (FR-02, FR-03) ---------------- */
const map = L.map("map", {
  zoomControl: true,
  preferCanvas: false,
  zoomSnap: 1,
  zoomDelta: 1,
  wheelPxPerZoomLevel: 120,
  maxZoom: 21,
}).setView([23.8103, 90.4125], 12);
// Free, keyless tile servers — automatically falls back if one fails/blocks.
// Primary is the default OpenStreetMap map (original road colors/labels).
// Keep maxZoom 21 for close-in readability on phones, with maxNativeZoom 19
// to match OSM's native tile availability (Leaflet scales the last native zoom).
const TILE_SOURCES = [
  ["https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 21, maxNativeZoom: 19, attribution: "&copy; OpenStreetMap contributors" }],
  ["https://{s}.tile.openstreetmap.fr/hot/{z}/{x}/{y}.png", { subdomains: "abc", maxZoom: 21, maxNativeZoom: 19, attribution: "&copy; OpenStreetMap France" }],
  ["https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}", { maxZoom: 21, maxNativeZoom: 19, attribution: "Tiles &copy; Esri" }],
];
let tileIdx = 0, tileErrors = 0, tileLayer = null;
function loadTiles() {
  if (tileLayer) map.removeLayer(tileLayer);
  const [url, opts] = TILE_SOURCES[tileIdx];
  tileErrors = 0;
  tileLayer = L.tileLayer(url, {
    ...opts,
    crossOrigin: true,
    updateWhenIdle: false,
    keepBuffer: 2,
  }).addTo(map);
  tileLayer.on("tileerror", () => {
    if (++tileErrors > 4 && tileIdx < TILE_SOURCES.length - 1) { tileIdx++; loadTiles(); }
  });
}
loadTiles();
// The map is created while hidden (login screen) — recompute size whenever its container changes.
new ResizeObserver(() => { map.invalidateSize({ animate: false }); syncSheetHeight(); }).observe($("#map"));
window.addEventListener("resize", () => { map.invalidateSize({ animate: false }); }, { passive: true });
window.addEventListener("orientationchange", () => setTimeout(() => map.invalidateSize({ animate: false }), 120));
document.addEventListener("visibilitychange", () => { if (!document.hidden) setTimeout(() => map.invalidateSize({ animate: false }), 60); });

const pin = (fill, ring) => L.divIcon({ className: "", iconSize: [22, 22], iconAnchor: [11, 11],
  html: `<div style="box-sizing:border-box;width:22px;height:22px;border-radius:50%;background:${fill};border:4px solid ${ring};box-shadow:0 2px 6px rgba(31,36,51,.35)"></div>` });
const startIcon = pin("#FFFFFF", "#4F46E5");
const endIcon = pin("#E5484D", "#FFFFFF");
const points = { start: null, end: null };
const markers = { start: null, end: null };
let routeLine = null, radiusCircles = [], polyline = [], matchLayers = L.layerGroup().addTo(map);
let pickMode = null;
let userHasMovedMap = false;
let initialLocateDone = false;
let locatingInFlight = false;
let userLocationMarker = null;
let userLocationAccuracy = null;

function markUserMapInteraction(e) {
  // Only treat real user interaction as "manual map move" (ignore programmatic moves).
  if (e && e.originalEvent) userHasMovedMap = true;
}
map.on("dragstart zoomstart", markUserMapInteraction);

function canAutoCenterOnUser() {
  if (!token) return false;
  if ($("#app-view")?.classList.contains("hidden")) return false;
  if (userHasMovedMap) return false;
  if (initialLocateDone) return false;
  if (pickMode) return false;
  if (points.start || points.end) return false;
  return true;
}

function showUserLocation(lat, lng, accuracy) {
  const latlng = [lat, lng];
  if (!userLocationMarker) {
    userLocationMarker = L.circleMarker(latlng, {
      radius: 7, color: "#FFFFFF", weight: 3, fillColor: "#3B82F6", fillOpacity: 1,
    }).addTo(map).bindTooltip("Your location");
  } else {
    userLocationMarker.setLatLng(latlng);
  }
  const radius = Math.max(20, Math.min(Number(accuracy) || 40, 250));
  if (!userLocationAccuracy) {
    userLocationAccuracy = L.circle(latlng, {
      radius, color: "#3B82F6", weight: 1, fillColor: "#3B82F6", fillOpacity: 0.12,
    }).addTo(map);
  } else {
    userLocationAccuracy.setLatLng(latlng);
    userLocationAccuracy.setRadius(radius);
  }
}

async function getCurrentPositionSafe() {
  // Prefer Capacitor Geolocation when available (proper Android runtime prompt via plugin bridge).
  try {
    const mod = await import("@capacitor/geolocation");
    const Geo = mod?.Geolocation;
    if (Geo?.getCurrentPosition) {
      try {
        // Request/check permissions when API exists; ignore failures and still attempt.
        if (Geo.requestPermissions) {
          await Geo.requestPermissions({ permissions: ["location"] });
        } else if (Geo.checkPermissions) {
          await Geo.checkPermissions();
        }
      } catch {}
      const pos = await Geo.getCurrentPosition({
        enableHighAccuracy: true,
        timeout: 10000,
        maximumAge: 300000,
      });
      const lat = pos?.coords?.latitude;
      const lng = pos?.coords?.longitude;
      const accuracy = pos?.coords?.accuracy;
      if (Number.isFinite(lat) && Number.isFinite(lng)) return { lat, lng, accuracy };
    }
  } catch {
    // Plugin not installed/available; fall back to browser geolocation.
  }

  if (!("geolocation" in navigator)) return null;
  return await new Promise((resolve) => {
    navigator.geolocation.getCurrentPosition((pos) => {
      const lat = pos?.coords?.latitude;
      const lng = pos?.coords?.longitude;
      const accuracy = pos?.coords?.accuracy;
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) { resolve(null); return; }
      resolve({ lat, lng, accuracy });
    }, () => resolve(null), {
      enableHighAccuracy: true,
      timeout: 10000,
      maximumAge: 300000,
    });
  });
}

async function locateUser({ reason = "auto" } = {}) {
  if (locatingInFlight) return false;
  if (reason === "auto" && !canAutoCenterOnUser()) return false;

  locatingInFlight = true;
  try {
    // Ensure map layout is correct before moving (sheet/layout transitions).
    try { map.invalidateSize({ animate: false, pan: false }); } catch {}
    syncSheetHeight?.();

    const pos = await getCurrentPositionSafe();
    if (!pos) {
      if (reason === "auto") initialLocateDone = true; // don't retry aggressively
      return false;
    }

    // Always show blue-dot + accuracy ring when we have a fix (non-blocking UI).
    // Only auto-center on first lock when user hasn't manually moved/selected points.
    const allowCenter = canAutoCenterOnUser();
    if (reason === "auto" && !allowCenter && initialLocateDone) return false;
    showUserLocation(pos.lat, pos.lng, pos.accuracy);

    if (reason === "auto") {
      if (allowCenter) {
        const targetZoom = Math.max(map.getZoom() || 12, 16);
        map.setView([pos.lat, pos.lng], targetZoom, { animate: false });
        initialLocateDone = true;
      } else {
        // Got a fix but user already interacted/chose points; don't override view.
        initialLocateDone = true;
      }
    } else if (allowCenter) {
      const targetZoom = Math.max(map.getZoom() || 12, 16);
      map.setView([pos.lat, pos.lng], targetZoom, { animate: true });
    }
    return true;
  } catch {
    if (reason === "auto") initialLocateDone = true;
    return false;
  } finally {
    locatingInFlight = false;
  }
}

function setPoint(which, lat, lng, name) {
  points[which] = { lat, lng, name };
  $(`#${which}-input`).value = name;
  if (markers[which]) map.removeLayer(markers[which]);
  markers[which] = L.marker([lat, lng], { icon: which === "start" ? startIcon : endIcon, draggable: true })
    .addTo(map).bindTooltip(name);
  markers[which].on("dragend", async (ev) => {
    const { lat, lng } = ev.target.getLatLng();
    setPoint(which, lat, lng, (await reverseGeocode(lat, lng)) || points[which].name);
  });
  if (points.start && points.end) drawRoute();
  else { clearRouteLine(); drawRadius(); map.setView([lat, lng], 14); }
}

async function reverseGeocode(lat, lng) {
  try {
    const r = await fetch(`https://nominatim.openstreetmap.org/reverse?format=json&lat=${lat}&lon=${lng}&zoom=17`);
    const d = await r.json();
    return d.name || (d.display_name || "").split(",").slice(0, 2).join(",");
  } catch { return null; }
}

// Place search
function setupSearch(which) {
  const input = $(`#${which}-input`), list = $(`#${which}-sugg`);
  let timer;
  input.oninput = () => {
    clearTimeout(timer);
    const q = input.value.trim();
    if (q.length < 3) { list.innerHTML = ""; return; }
    timer = setTimeout(async () => {
      const c = map.getCenter();
      const r = await fetch(`https://nominatim.openstreetmap.org/search?format=json&limit=6&q=${encodeURIComponent(q)}&viewbox=${c.lng - 1},${c.lat + 1},${c.lng + 1},${c.lat - 1}`);
      const items = await r.json();
      list.innerHTML = items.length
        ? items.map((i, k) => `<li data-k="${k}">${esc(i.display_name)}</li>`).join("")
        : `<li data-none>Not found — use "Choose on Map"</li>`;
      list.querySelectorAll("li[data-k]").forEach((li) => li.onclick = () => {
        const i = items[li.dataset.k];
        setPoint(which, +i.lat, +i.lon, i.display_name.split(",").slice(0, 2).join(","));
        map.setView([+i.lat, +i.lon], 14);
        list.innerHTML = "";
      });
      list.querySelector("li[data-none]")?.addEventListener("click", () => startPick(which));
    }, 400);
  };
  input.onblur = () => setTimeout(() => (list.innerHTML = ""), 200);
}
setupSearch("start"); setupSearch("end");

// "Choose on Map" — center pin overlay + "Tap icon to select"
let pickNoteTimer = null;
let suspendedPick = null; // { which, point, marker, hadRoute }

function showPickNote(briefMs = 2200) {
  const label = $("#pick-label");
  if (!label) return;
  label.classList.remove("hidden", "faded");
  clearTimeout(pickNoteTimer);
  if (briefMs > 0) {
    pickNoteTimer = setTimeout(() => {
      // Only hide if still in pick mode.
      if (pickMode) label.classList.add("faded");
    }, briefMs);
  }
}
function hidePickNote() {
  const label = $("#pick-label");
  clearTimeout(pickNoteTimer);
  pickNoteTimer = null;
  if (label) { label.classList.add("hidden"); label.classList.remove("faded"); }
}

function clearRouteLine() {
  if (routeLine) { map.removeLayer(routeLine); routeLine = null; }
  polyline = [];
  const info = $("#route-info");
  if (info) info.textContent = "";
}

function clearRouteState({ resetForm = false } = {}) {
  // Cancel any in-progress map pick and restore nothing (we're clearing).
  if (pickMode) cancelPick(false);
  suspendedPick = null;

  ["start", "end"].forEach((w) => {
    if (markers[w]) { map.removeLayer(markers[w]); markers[w] = null; }
    points[w] = null;
    const input = $(`#${w}-input`);
    if (resetForm && input) input.value = "";
  });

  clearRouteLine();
  if (radiusCircles.length) {
    radiusCircles.forEach((c) => map.removeLayer(c));
    radiusCircles = [];
  }
  matchLayers.clearLayers();

  if (resetForm) {
    ["start", "end"].forEach((w) => {
      const r = $(`#${w}-radius`);
      const rv = $(`#${w}-radius-val`);
      if (r) { r.value = 2; syncRangeFill(r); }
      if (rv) rv.textContent = "2";
    });
    const dep = $("#departure-time"); if (dep) dep.value = "";
    const seats = $("#seats"); if (seats) seats.value = 1;
    const notes = $("#notes"); if (notes) notes.value = "";
    $("#start-sugg") && ($("#start-sugg").innerHTML = "");
    $("#end-sugg") && ($("#end-sugg").innerHTML = "");
  }

  // Keep map crisp after layout/state changes.
  try { map.invalidateSize({ animate: false, pan: false }); } catch {}
}

function restoreSuspendedPick() {
  if (!suspendedPick) return;
  const { which, point, marker } = suspendedPick;
  // Restore only if that field wasn't already replaced by a confirmed selection.
  if (point && !markers[which]) {
    points[which] = point;
    markers[which] = marker;
    if (marker && !map.hasLayer(marker)) marker.addTo(map);
    $(`#${which}-input`).value = point.name || "";
  }
  suspendedPick = null;
  drawRoute();
}

function suspendMarkerForPick(which) {
  // Save current marker/point for this field so cancel can restore it.
  suspendedPick = {
    which,
    point: points[which] ? { ...points[which] } : null,
    marker: markers[which] || null,
  };
  // Hide only this field's marker; keep the other field visible.
  if (markers[which]) {
    map.removeLayer(markers[which]);
    markers[which] = null;
  }
  // Temporarily clear this point so stale route/radius doesn't linger.
  points[which] = null;
  clearRouteLine();
  drawRadius();
}

function startPick(which) {
  // If already picking another/ same field, restore its previous marker first.
  if (pickMode) restoreSuspendedPick();
  pickMode = which;
  suspendMarkerForPick(which);
  // Push a history state so Android/web back can cancel pick mode first.
  try {
    const st = history.state || {};
    if (!st.vsPick) history.pushState({ ...st, vsPick: true }, "");
  } catch {}

  const label = which === "start" ? "starting point" : "destination";
  $("#pick-hint").textContent = `Drag map to position the ${label}, then tap the pin icon`;
  $("#pick-hint").classList.remove("hidden");
  $("#map-pick-overlay").classList.remove("hidden");
  $("#map-pick-overlay").setAttribute("aria-hidden", "false");
  showPickNote(2600);
  // Collapse sheet so the map is visible (never fully hidden).
  if (isMobileSheet()) setSheetState("collapsed");
}
$$("[data-pick]").forEach((b) => b.onclick = () => startPick(b.dataset.pick));

function cancelPick(restore = true) {
  hidePickNote();
  $("#map-pick-overlay").classList.add("hidden");
  $("#map-pick-overlay").setAttribute("aria-hidden", "true");
  $("#pick-hint").classList.add("hidden");
  const wasPicking = pickMode;
  pickMode = null;
  if (restore && wasPicking) restoreSuspendedPick();
  else suspendedPick = null;
  try { history.replaceState({ ...(history.state || {}), vsPick: false }, ""); } catch {}
}

function getPickLatLng() {
  // Use the exact visual tip of the pin (bottom-center of #pick-pin-btn) in map-container coordinates.
  const pin = $("#pick-pin-btn");
  const mapEl = map?.getContainer?.();
  if (pin && mapEl) {
    const pinRect = pin.getBoundingClientRect();
    const mapRect = mapEl.getBoundingClientRect();
    const tipX = (pinRect.left - mapRect.left) + (pinRect.width / 2);
    const tipY = (pinRect.bottom - mapRect.top); // bottom tip
    const ll = map.containerPointToLatLng([tipX, tipY]);
    if (ll && Number.isFinite(ll.lat) && Number.isFinite(ll.lng)) return ll;
  }
  return map.getCenter();
}

async function confirmPick() {
  if (!pickMode) return;
  const which = pickMode;
  const c = getPickLatLng();
  const btn = $("#pick-pin-btn");
  if (btn) btn.disabled = true;
  hidePickNote();
  try {
    const suggested = (await reverseGeocode(c.lat, c.lng)) || `${c.lat.toFixed(5)}, ${c.lng.toFixed(5)}`;
    openModal(`
      <h3>Name this location</h3>
      <p class="muted">This custom name is saved only for this ride.</p>
      <input id="custom-name" value="${esc(suggested)}" placeholder="e.g. Gate 2, My Office" />
      <div class="row"><button class="btn primary" id="cn-ok">Use this location</button>
      <button class="btn" id="cn-cancel">Cancel</button></div>`);
    $("#custom-name").focus();
    $("#cn-cancel").onclick = () => { closeModal(); /* keep pick mode active so user can adjust */ showPickNote(1800); };
    $("#cn-ok").onclick = () => {
      const name = $("#custom-name").value.trim();
      if (!name) return;
      // Confirmed selection replaces suspended marker for this field.
      suspendedPick = null;
      setPoint(which, c.lat, c.lng, name);
      closeModal();
      cancelPick(false);
      if (isMobileSheet()) setSheetState("expanded");
    };
  } finally {
    if (btn) btn.disabled = false;
  }
}

$("#pick-pin-btn").onclick = confirmPick;
$("#pick-label").onclick = confirmPick;
$("#pick-cancel").onclick = () => { cancelPick(true); if (isMobileSheet()) setSheetState("expanded"); };

// Show the note briefly after the user finishes dragging the map (unobtrusive).
map.on("moveend", () => { if (pickMode) showPickNote(1800); });

/* ---------------- BACK BUTTON / ESCAPE (Android + web) ---------------- */
function hasActiveRouteSelection() {
  return !!(points.start || points.end || markers.start || markers.end || routeLine || (radiusCircles && radiusCircles.length) || suspendedPick || pickMode);
}

function handleBackAction() {
  // 1) Modal open -> close
  const modal = $("#modal");
  if (modal && !modal.classList.contains("hidden")) { closeModal(); return true; }
  // 2) Active map pick mode -> cancel and restore previous point
  if (pickMode) { cancelPick(true); if (isMobileSheet()) setSheetState("expanded"); return true; }
  // 3) Mobile sheet expanded -> collapse (keeps user in map/home context)
  if (isMobileSheet() && sheetState !== "collapsed") { setSheetState("collapsed"); return true; }
  // 4) Temporary selected route/points/markers -> clear map state
  if (hasActiveRouteSelection()) {
    clearRouteState({ resetForm: true });
    selectedRide = null;
    $$("#my-rides li").forEach((li) => li.classList.remove("selected"));
    clearMatches();
    return true;
  }
  // 5) Nothing active: allow default behavior (exit/minimize on native, browser history on web)
  return false;
}

window.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && handleBackAction()) e.preventDefault();
});

// Web/PWA fallback for hardware/browser back.
function ensureBackState() {
  try {
    const st = history.state || {};
    if (!st.vsRoot) history.replaceState({ ...st, vsRoot: true, vsPick: false }, "");
  } catch {}
}
ensureBackState();
window.addEventListener("popstate", () => {
  // If we consumed a pick-state entry, just normalize.
  const st = history.state || {};
  if (st.vsPick && !pickMode) { try { history.replaceState({ ...st, vsPick: false }, ""); } catch {} }
  if (handleBackAction()) {
    // Re-push root state so next back press can be handled in-app.
    try { history.pushState({ ...(history.state || {}), vsRoot: true, vsPick: false }, ""); } catch {}
  } else {
    // Default home state: allow exit. Re-add sentinel if browser didn't navigate away.
    setTimeout(() => {
      if (!document.hidden) { try { history.pushState({ ...(history.state || {}), vsRoot: true, vsPick: false }, ""); } catch {} }
    }, 0);
  }
});

async function setupNativeBackButton() {
  try {
    const mod = await import("@capacitor/app");
    const App = mod?.App;
    if (!App?.addListener) return;
    App.addListener("backButton", () => {
      if (handleBackAction()) return;
      // Clean default state: exit/minimize app.
      try { App.exitApp(); } catch {}
    });
  } catch {
    // Capacitor App plugin not available in plain web build; popstate fallback above applies.
  }
}
setupNativeBackButton();

// Keep old direct-click behavior as a fallback when no overlay is active (desktop / safety).
map.on("click", async (e) => {
  if (!pickMode) return;
  // When overlay is active, let users pan the map; selection happens via tapping the pin icon.
  if (!$("#map-pick-overlay").classList.contains("hidden")) return;
  const which = pickMode; pickMode = null;
  const suggested = (await reverseGeocode(e.latlng.lat, e.latlng.lng)) || "";
  openModal(`
    <h3>Name this location</h3>
    <p class="muted">This custom name is saved only for this ride.</p>
    <input id="custom-name" value="${esc(suggested)}" placeholder="e.g. Gate 2, My Office" />
    <div class="row"><button class="btn primary" id="cn-ok">Use this location</button>
    <button class="btn" id="cn-cancel">Cancel</button></div>`);
  $("#custom-name").focus();
  $("#cn-cancel").onclick = closeModal;
  $("#cn-ok").onclick = () => {
    const name = $("#custom-name").value.trim();
    if (!name) return;
    setPoint(which, e.latlng.lat, e.latlng.lng, name);
    closeModal();
  };
});

function syncRangeFill(input) {
  if (!input) return;
  const min = Number(input.min || 0);
  const max = Number(input.max || 100);
  const val = Number(input.value || 0);
  const pct = ((val - min) / (max - min || 1)) * 100;
  input.style.setProperty("--range-pct", pct + "%");
}

function initRangeSliders() {
  ["start", "end"].forEach((w) => {
    const input = $(`#${w}-radius`);
    const out = $(`#${w}-radius-val`);
    if (!input) return;
    const update = () => {
      if (out) out.textContent = input.value;
      syncRangeFill(input);
      drawRadius();
    };
    input.addEventListener("input", update);
    // initialize fill for default value
    if (out) out.textContent = input.value;
    syncRangeFill(input);
  });
}
initRangeSliders();

function drawRadius() {
  radiusCircles.forEach((c) => map.removeLayer(c)); radiusCircles = [];
  ["start", "end"].forEach((w) => points[w] && radiusCircles.push(
    L.circle([points[w].lat, points[w].lng], { radius: +$(`#${w}-radius`).value * 1000, color: w === "start" ? "#4F46E5" : "#E5484D", weight: 1, fillOpacity: .08 }).addTo(map)));
}

async function drawRoute() {
  drawRadius();
  if (!points.start || !points.end) return;
  const { start: s, end: e } = points;
  try {
    const r = await fetch(`https://router.project-osrm.org/route/v1/driving/${s.lng},${s.lat};${e.lng},${e.lat}?overview=full&geometries=geojson`);
    const d = await r.json();
    const route = d.routes[0];
    polyline = route.geometry.coordinates.map(([lng, lat]) => [lat, lng]);
    $("#route-info").textContent = `Distance: ${(route.distance / 1000).toFixed(1)} km · ~${Math.round(route.duration / 60)} min`;
  } catch {
    polyline = [[s.lat, s.lng], [e.lat, e.lng]];
    $("#route-info").textContent = "Routing unavailable — showing straight line.";
  }
  if (routeLine) map.removeLayer(routeLine);
  routeLine = L.featureGroup([
    L.polyline(polyline, { color: "#FFFFFF", weight: 9, opacity: 1 }),
    L.polyline(polyline, { color: "#4F46E5", weight: 5, opacity: 1 }),
  ]).addTo(map);
  map.fitBounds(routeLine.getBounds(), { padding: [40, 40] });
}

// Downsample polyline to keep payload small (~200 points)
const simplify = (pts, max = 200) => pts.length <= max ? pts : pts.filter((_, i) => i % Math.ceil(pts.length / max) === 0).concat([pts[pts.length - 1]]);

/* ---------------- RIDES & MATCHES (FR-02, FR-04, FR-05) ---------------- */
let selectedRide = null;
let myRides = [];

function routeBodyFromForm() {
  return {
    start_name: points.start.name, start_lat: points.start.lat, start_lng: points.start.lng,
    end_name: points.end.name, end_lat: points.end.lat, end_lng: points.end.lng,
    start_radius_km: +$("#start-radius").value, end_radius_km: +$("#end-radius").value,
    gender_pref: $("#gender-pref").value, departure_time: toIsoOrNull($("#departure-time").value),
    polyline: simplify(polyline),
  };
}

function clearMatches(message = "Search or select a route to see matches.") {
  matchLayers.clearLayers();
  const list = $("#matches");
  if (list) list.innerHTML = `<li class="muted">${esc(message)}</li>`;
}

async function refreshRidesAndRequests() {
  // Drop cached match results/layers and re-sync active routes and requests.
  selectedRide = null;
  clearMatches();
  $$("#my-rides li").forEach((li) => li.classList.remove("selected"));
  await Promise.allSettled([loadMyRides(), loadRequests()]);
}

function renderMatches(ms) {
  matchLayers.clearLayers();
  $("#matches").innerHTML = ms.length ? ms.map((m) => `
    <li data-id="${m.ride_id}">
      ${trustBlockHtml({ url: m.avatar_url, name: null, gender: m.gender, createdAt: m.owner_created_at, completed: m.completed_rides_count })}
      <div>🟢 ${esc(m.start_name)}</div><div>🔴 ${esc(m.end_name)}</div>
      <div class="muted">🕒 ${esc(fmtWhen(m.departure_time))}</div>
      <div>${stars(m.avg_rating)} <span class="muted">(${m.review_count})</span></div>
      <div class="muted">Start ${m.start_distance_km} km · End ${m.end_distance_km} km away</div>
      <div class="row"><button class="btn small" data-act="rev">View Reviews</button>
      <button class="btn small" data-act="show">Show on map</button>
      <button class="btn small" data-act="req">Send Request</button></div></li>`).join("")
    : '<li class="muted">No matching users found yet. Try a larger radius.</li>';
  ms.forEach((m) => {
    const pts = Array.isArray(m.polyline) && m.polyline.length >= 2
      ? m.polyline
      : [[m.start_lat, m.start_lng], [m.end_lat, m.end_lng]];
    matchLayers.addLayer(L.polyline(pts, { color: "#4F46E5", weight: 3, opacity: .6, dashArray: "6 6" }));
  });
  $$("#matches li[data-id]").forEach((li) => {
    const m = ms.find((x) => x.ride_id === +li.dataset.id);
    li.querySelector("[data-act=rev]").onclick = () => showReviews(m.ride_id);
    li.querySelector("[data-act=show]").onclick = () => map.fitBounds([[m.start_lat, m.start_lng], [m.end_lat, m.end_lng]], { padding: [40, 40] });
    li.querySelector("[data-act=req]").onclick = async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      try {
        const fromRideId = await ensureRequestFromRideId();
        await api(`/api/rides/${m.ride_id}/requests`, { method: "POST", json: { from_ride_id: fromRideId } });
        btn.textContent = "Requested";
        toast("Request sent");
        loadRequests().catch(() => {});
      } catch (err) {
        btn.disabled = false;
        toast(err.message);
      }
    };
  });
}

async function ensureRequestFromRideId() {
  // Reuse the currently selected active published route if it still matches the map points.
  if (selectedRide && points.start && points.end) {
    const r = myRides.find((x) => x.id === selectedRide && x.is_active);
    if (r && Math.abs(r.start_lat - points.start.lat) < 1e-6
        && Math.abs(r.start_lng - points.start.lng) < 1e-6
        && Math.abs(r.end_lat - points.end.lat) < 1e-6
        && Math.abs(r.end_lng - points.end.lng) < 1e-6) {
      return r.id;
    }
  }
  // Otherwise create from_ride_id on demand (only happens when sending a request).
  if (!points.start || !points.end) throw new Error("Select both starting point and destination.");
  const ride = await api("/api/rides", { method: "POST", json: routeBodyFromForm() });
  selectedRide = ride.id;
  await loadMyRides();
  return ride.id;
}

// Publish own route explicitly ("Post this route").
$("#post-ride").onclick = async () => {
  $("#post-error").textContent = "";
  if (!points.start || !points.end) { $("#post-error").textContent = "Select both starting point and destination."; return; }
  const btn = $("#post-ride");
  btn.disabled = true;
  try {
    const ride = await api("/api/rides", { method: "POST", json: routeBodyFromForm() });
    toast("Route posted");
    selectedRide = ride.id;
    await loadMyRides();
    await selectRide(ride.id);
  } catch (err) { $("#post-error").textContent = err.message; }
  finally { btn.disabled = false; }
};

// Browse matches read-only via GET /api/rides/search — creates no DB rows.
$("#search-matches").onclick = async () => {
  $("#post-error").textContent = "";
  if (!points.start || !points.end) { $("#post-error").textContent = "Select both starting point and destination."; return; }
  const btn = $("#search-matches");
  btn.disabled = true;
  try {
    const params = new URLSearchParams({
      start_lat: String(points.start.lat),
      start_lng: String(points.start.lng),
      end_lat: String(points.end.lat),
      end_lng: String(points.end.lng),
      radius_km: String(Math.max(+$("#start-radius").value, +$("#end-radius").value)),
      gender_pref: $("#gender-pref").value,
    });
    const depIso = toIsoOrNull($("#departure-time").value);
    if (depIso) params.set("departure_time", depIso);
    const ms = await api(`/api/rides/search?${params.toString()}`);
    selectedRide = null;
    $$("#my-rides li").forEach((li) => li.classList.remove("selected"));
    renderMatches(ms);
  } catch (err) { $("#post-error").textContent = err.message; }
  finally { btn.disabled = false; }
};
async function loadMyRides() {
  myRides = (await api("/api/rides/mine")).filter((r) => r.is_active);
  $("#my-rides").innerHTML = myRides.length ? myRides.map((r) => `
    <li data-id="${r.id}" class="${r.id === selectedRide ? "selected" : ""}">
      <b>${esc(r.start_name)}</b> → <b>${esc(r.end_name)}</b>
      <div class="muted">🕒 ${esc(fmtWhen(r.departure_time))}</div>
      <div class="muted">Start ±${r.start_radius_km} km · Dest ±${r.end_radius_km} km · pref: ${r.gender_pref}</div>
      <div class="row"><button class="btn small" data-act="sel">Show matches</button>
      <button class="btn small" data-act="del">Remove</button></div></li>`).join("")
    : '<li class="muted">No active routes.</li>';
  $$("#my-rides li[data-id]").forEach((li) => {
    li.querySelector("[data-act=sel]").onclick = () => selectRide(+li.dataset.id);
    li.querySelector("[data-act=del]").onclick = async () => {
      try {
        await api(`/api/rides/${li.dataset.id}`, { method: "DELETE" });
      } catch (err) { toast(err.message); return; }
      if (selectedRide === +li.dataset.id) {
        selectedRide = null;
        clearMatches();
        clearRouteState({ resetForm: true });
      }
      await loadMyRides();
    };
  });
}

async function selectRide(id) {
  const ride = myRides.find((r) => r.id === id);
  // Clear stale map layers first, then apply the selected ride.
  clearRouteState({ resetForm: false });
  selectedRide = id;
  if (ride) {
    ["start", "end"].forEach((w) => {
      const input = $(`#${w}-radius`);
      if (input) { input.value = ride[`${w}_radius_km`]; syncRangeFill(input); }
      const val = $(`#${w}-radius-val`);
      if (val) val.textContent = ride[`${w}_radius_km`];
    });
    $("#gender-pref").value = ride.gender_pref;
    const depInput = $("#departure-time");
    if (depInput) {
      const d = ride.departure_time ? new Date(ride.departure_time) : null;
      if (d && !Number.isNaN(d.getTime())) {
        const pad = (n) => String(n).padStart(2, "0");
        depInput.value = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
      } else depInput.value = "";
    }
    setPoint("start", ride.start_lat, ride.start_lng, ride.start_name);
    setPoint("end", ride.end_lat, ride.end_lng, ride.end_name);
  }
  $$("#my-rides li").forEach((li) => li.classList.toggle("selected", +li.dataset.id === id));
  await loadMatches();
}

async function loadMatches() {
  if (!selectedRide) return;
  matchLayers.clearLayers();
  try {
    const ms = await api(`/api/rides/${selectedRide}/matches`);
    renderMatches(ms);
  } catch (err) { $("#matches").innerHTML = `<li class="error">${esc(err.message)}</li>`; }
}

async function showReviews(rideId) {
  const rs = await api(`/api/rides/${rideId}/reviews`);
  openModal(`<h3>Reviews</h3><ul class="list">${rs.length ? rs.map(reviewHtml).join("") : '<li class="muted">No reviews yet.</li>'}</ul>
    <button class="btn" onclick="closeModal()">Close</button>`);
}

/* ---------------- REQUESTS ---------------- */
async function loadRequests() {
  const rs = await api("/api/requests");
  $("#requests").innerHTML = rs.length ? rs.map((r) => {
    const phoneHref = telHref(r.other_phone);
    const callBtn = ["accepted", "completed"].includes(r.status)
      ? (phoneHref
        ? `<a class="btn small" href="${phoneHref}" data-act="call">📞 Call</a>`
        : `<button class="btn small" data-act="call" disabled>📞 Call</button>`)
      : "";
    let completionHtml = "";
    if (r.status === "accepted") {
      if (!r.completion_requested_by) {
        completionHtml = `<button class="btn small" data-act="completed">Mark Completed</button>`;
      } else if (r.completion_requested_by === me?.id) {
        completionHtml = `<span class="muted" style="font-size:12px;width:100%">⏳ Completion requested — waiting for partner confirmation</span>`;
      } else {
        completionHtml = `<span class="badge pending" style="align-self:center">Partner marked completed</span><button class="btn small" data-act="completed">Confirm Completed</button>`;
      }
    }
    return `
    <li data-id="${r.id}">
      <span class="badge ${r.status}">${r.status}</span> <span class="muted">${r.direction}</span>
      ${trustBlockHtml({ url: r.other_avatar_url, name: r.other_name, gender: r.other_gender, createdAt: r.other_created_at, completed: r.other_completed_rides_count })}
      <div>🟢 ${esc(r.other_start_name)}</div><div>🔴 ${esc(r.other_end_name)}</div>
      <div class="muted">🕒 ${esc(fmtWhen(r.other_departure_time))}</div>
      <div>${stars(r.other_avg_rating)}</div>
      ${r.other_phone ? `<div>📞 ${esc(r.other_phone)}</div>` : ""}
      <div class="row">
        ${r.direction === "incoming" && r.status === "pending" ? `<button class="btn small" data-act="accepted">Accept</button><button class="btn small" data-act="rejected">Reject</button>` : ""}
        ${callBtn}
        ${["accepted", "completed"].includes(r.status) ? `<button class="btn small" data-act="review">⭐ Review</button><button class="btn small report" data-act="report">Report</button>` : ""}
        ${r.status === "accepted" ? `<button class="btn small" data-act="cancelled">Cancel</button>` : ""}
        ${completionHtml}
      </div></li>`;
  }).join("") : '<li class="muted">No requests yet.</li>';
  $$("#requests li[data-id]").forEach((li) => {
    const r = rs.find((x) => x.id === +li.dataset.id);
    li.querySelectorAll("[data-act]").forEach((b) => b.onclick = async () => {
      const act = b.dataset.act;
      if (act === "call") return; // native tel: link handles dialing
      if (act === "review") return promptReview(r.other_user_id, r.other_name);
      if (act === "report") return promptReport(r.id);
      b.disabled = true;
      try {
        const updated = await api(`/api/requests/${r.id}`, { method: "PATCH", json: { status: act } });
        if (act === "cancelled" || (act === "completed" && updated.status === "completed")) {
          await refreshRidesAndRequests();
        } else {
          await loadRequests();
        }
        if (act === "accepted") {
          askAvailabilityOff();
          toast("Ride request accepted", 3000);
        } else if (act === "cancelled") {
          toast("Ride request cancelled", 3200);
        } else if (act === "completed") {
          if (updated.status === "completed") {
            // Both parties confirmed -> COMPLETED -> open Review modal.
            toast("Ride completed! Please rate your ride partner.", 4200);
            playNotifySound();
            askAvailabilityOff();
            promptReview(r.other_user_id, r.other_name);
          } else {
            // Step 1 recorded only; waiting for the other user to confirm.
            notifyUserInApp("Completion requested — waiting for your partner to confirm.", { duration: 4800 });
          }
        }
      } catch (err) {
        toast(err.message, 3800);
        b.disabled = false;
      }
    });
  });
}

function promptReport(requestId) {
  openModal(`
    <h3>Report ride partner</h3>
    <p class="muted">Reports are confidential and help keep VaraShare safe.</p>
    <label>Reason</label>
    <select id="rp-reason" required>
      <option value="Unsafe driving">Unsafe driving</option>
      <option value="No-show">No-show / did not arrive</option>
      <option value="Inappropriate behavior">Inappropriate behavior / harassment</option>
      <option value="Fake or misleading ride">Fake or misleading ride</option>
      <option value="Other">Other</option>
    </select>
    <label>Details <span class="muted">(at least 10 characters)</span></label>
    <textarea id="rp-details" rows="4" minlength="10" maxlength="2000" placeholder="Describe what happened…" required></textarea>
    <p id="rp-err" class="error"></p>
    <div class="row">
      <button class="btn danger" id="rp-submit">Submit Report</button>
      <button class="btn" id="rp-cancel">Cancel</button>
    </div>`);
  $("#rp-cancel").onclick = closeModal;
  $("#rp-submit").onclick = async () => {
    const reason = $("#rp-reason").value;
    const details = $("#rp-details").value.trim();
    $("#rp-err").textContent = "";
    if (details.length < 10) { $("#rp-err").textContent = "Details must be at least 10 characters."; return; }
    $("#rp-submit").disabled = true;
    try {
      await api(`/api/requests/${requestId}/report`, { method: "POST", json: { reason, details } });
      closeModal();
      toast("Report submitted. Thank you.", 3500);
    } catch (err) {
      $("#rp-err").textContent = err.message;
      $("#rp-submit").disabled = false;
    }
  };
}

function askAvailabilityOff() {
  if (!me.is_available) return;
  openModal(`<h3>Ride confirmed 🎉</h3><p>Turn your availability <b>OFF</b> to block new incoming requests?</p>
    <div class="row"><button class="btn primary" id="av-off">Turn OFF</button><button class="btn" onclick="closeModal()">Keep ON</button></div>`);
  $("#av-off").onclick = async () => {
    $("#availability").checked = false;
    $("#availability").dispatchEvent(new Event("change"));
    closeModal();
  };
}

/* ---------------- RATING & REVIEW (FR-07) ---------------- */
function promptReview(userId, name) {
  if (!userId) return;
  let rating = 0;
  openModal(`<h3>Rate ${esc(name || "your ride partner")}</h3>
    <div class="star-input">${[1, 2, 3, 4, 5].map((i) => `<span data-v="${i}">★</span>`).join("")}</div>
    <textarea id="rv-comment" rows="3" placeholder="Write a review (optional)"></textarea>
    <p id="rv-err" class="error"></p>
    <div class="row"><button class="btn primary" id="rv-ok">Submit</button><button class="btn" onclick="closeModal()">Skip</button></div>`);
  $$(".star-input span").forEach((s) => s.onclick = () => {
    rating = +s.dataset.v;
    $$(".star-input span").forEach((x) => x.classList.toggle("on", +x.dataset.v <= rating));
  });
  $("#rv-ok").onclick = async () => {
    if (!rating) { $("#rv-err").textContent = "Please choose a rating."; return; }
    try {
      await api("/api/reviews", { method: "POST", json: { reviewee_id: userId, rating, comment: $("#rv-comment").value } });
      closeModal(); toast("Thanks for your review!");
      if (!$("#panel-reviews").classList.contains("hidden")) loadReviewsPage();
    } catch (err) { $("#rv-err").textContent = err.message; }
  };
}

/* ---------------- RATINGS & REVIEWS PAGE ---------------- */
async function loadReviewsPage() {
  const [profile, partners, given] = await Promise.all([
    api("/api/users/me"), api("/api/partners"), api("/api/reviews/given")]);
  $("#rv-summary").innerHTML = `My rating: ${stars(profile.avg_rating)} <span class="muted">(${profile.review_count} reviews)</span>`;
  $("#rv-partners").innerHTML = partners.length ? partners.map((p) => `
    <li>👤 <b>${esc(p.name)}</b> ${p.reviewed ? '<span class="badge completed">reviewed</span>' : ""}
      <div class="row"><button class="btn small" data-uid="${p.id}" data-name="${esc(p.name)}">⭐ ${p.reviewed ? "Review again" : "Rate & Review"}</button></div></li>`).join("")
    : '<li class="muted">No ride partners yet. Accept a ride request first.</li>';
  $$("#rv-partners [data-uid]").forEach((b) => b.onclick = () => promptReview(+b.dataset.uid, b.dataset.name));
  $("#rv-received").innerHTML = profile.reviews.length ? profile.reviews.map(reviewHtml).join("") : '<li class="muted">No reviews yet.</li>';
  $("#rv-given").innerHTML = given.length ? given.map((r) => `<li>To <b>${esc(r.reviewee_name)}</b>: ${stars(r.rating)}<br>${esc(r.comment)}</li>`).join("") : '<li class="muted">You have not reviewed anyone yet.</li>';
}

/* ---------------- MODAL ---------------- */
function openModal(html) { $("#modal-body").innerHTML = html; $("#modal").classList.remove("hidden"); }
function closeModal() { $("#modal").classList.add("hidden"); }
window.closeModal = closeModal;

/* ---------------- IN-APP VOICE CALL (WebRTC, FR-07) ---------------- */
let ws = null, pc = null, localStream = null, callPeer = null, callPeerName = null, pendingOffer = null;
const RTC_CFG = { iceServers: [{ urls: "stun:stun.l.google.com:19302" }] };

function connectWS() {
  // Derive WebSocket scheme from API_BASE (https: -> wss:, http: -> ws:).
  const base = new URL(API_BASE);
  const proto = base.protocol === "https:" ? "wss" : "ws";
  ws = new WebSocket(`${proto}://${base.host}/ws?token=${encodeURIComponent(token)}`);
  ws.onmessage = (e) => handleSignal(JSON.parse(e.data));
  ws.onclose = () => { if (token) setTimeout(connectWS, 3000); };
}

function sendSignal(to, msg) {
  if (to && ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ ...msg, to }));
}

function showCall(status, incoming = false) {
  $("#call-ui").classList.remove("hidden");
  $("#call-status").textContent = status;
  $("#call-accept").classList.toggle("hidden", !incoming);
}

async function createPC() {
  pc = new RTCPeerConnection(RTC_CFG);
  localStream = await navigator.mediaDevices.getUserMedia({ audio: true });
  localStream.getTracks().forEach((t) => pc.addTrack(t, localStream));
  pc.onicecandidate = (e) => e.candidate && sendSignal(callPeer, { type: "ice", candidate: e.candidate });
  pc.ontrack = (e) => { $("#remote-audio").srcObject = e.streams[0]; };
  pc.onconnectionstatechange = () => {
    if (pc?.connectionState === "connected") $("#call-status").textContent = `In call with ${callPeerName}`;
    if (["failed", "disconnected"].includes(pc?.connectionState)) endCall(true);
  };
}

async function startCall(userId, name) {
  if (pc) return toast("Already in a call");
  callPeer = userId; callPeerName = name;
  try {
    await createPC();
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    sendSignal(userId, { type: "call-offer", sdp: offer });
    showCall(`Calling ${name}…`);
  } catch (err) { toast("Microphone error: " + err.message); cleanupCall(); }
}

async function handleSignal(msg) {
  if (["request_created", "request_updated", "completion_requested", "completion_finalized", "request_cancelled", "cancelled"].includes(msg.type)) {
    handleRideNotification(msg);
    return;
  }
  switch (msg.type) {
    case "call-offer":
      if (pc) return sendSignal(msg.from, { type: "call-end", reason: "busy" });
      callPeer = msg.from; callPeerName = msg.from_name; pendingOffer = msg.sdp;
      showCall(`📞 Incoming call from ${msg.from_name}`, true);
      break;
    case "call-answer":
      await pc?.setRemoteDescription(msg.sdp);
      break;
    case "ice":
      try { await pc?.addIceCandidate(msg.candidate); } catch {}
      break;
    case "call-end":
      if (msg.reason === "busy") toast("User is busy");
      endCall(false);
      break;
    case "call-error":
      toast(msg.reason); cleanupCall();
      break;
  }
}

$("#call-accept").onclick = async () => {
  try {
    await createPC();
    await pc.setRemoteDescription(pendingOffer);
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    sendSignal(callPeer, { type: "call-answer", sdp: answer });
    showCall("Connecting…");
  } catch (err) { toast("Microphone error: " + err.message); endCall(true); }
};

$("#call-hangup").onclick = () => endCall(true);

function endCall(notify) {
  const peer = callPeer, name = callPeerName, wasConnected = !!pc;
  if (notify && peer) sendSignal(peer, { type: "call-end" });
  cleanupCall();
  // Automatically prompt Rating & Review after a call ends
  if (peer && wasConnected) promptReview(peer, name);
}

function cleanupCall() {
  pc?.close(); pc = null;
  localStream?.getTracks().forEach((t) => t.stop()); localStream = null;
  callPeer = null; callPeerName = null; pendingOffer = null;
  $("#call-ui").classList.add("hidden");
}

/* ---------------- ONBOARDING (first visit only) ---------------- */
const ONBOARDING_KEY = "varashare_onboarding_done";

function initOnboarding() {
  const view = $("#onboarding-view");
  const track = $("#onboarding-track");
  const viewport = $("#onboarding-viewport");
  const dots = $$("#onboarding-dots .onboarding-dot");
  const nextBtn = $("#onboarding-next");
  const skipBtn = $("#onboarding-skip");
  if (!view || !track || !viewport || !nextBtn || !skipBtn) return;

  let index = 0;
  const total = dots.length || 3;

  function render() {
    track.style.transform = `translateX(-${index * 100}%)`;
    dots.forEach((d, i) => d.classList.toggle("active", i === index));
    nextBtn.textContent = index === total - 1 ? "Get Started" : "Next";
  }

  function goTo(i) {
    index = Math.max(0, Math.min(total - 1, i));
    render();
  }

  function completeOnboarding() {
    localStorage.setItem(ONBOARDING_KEY, "true");
    view.classList.add("hidden");
    $("#auth-view").classList.remove("hidden");
  }

  nextBtn.onclick = () => {
    if (index >= total - 1) completeOnboarding();
    else goTo(index + 1);
  };
  skipBtn.onclick = completeOnboarding;
  dots.forEach((d) => d.onclick = () => goTo(Number(d.dataset.slide || 0)));

  // Swipe / pointer drag support
  let dragging = false;
  let startX = 0;
  let startY = 0;
  let dx = 0;
  let pointerId = null;
  let locked = null; // 'h' | 'v' | null

  const onDown = (e) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    dragging = true; locked = null; dx = 0;
    startX = e.clientX; startY = e.clientY; pointerId = e.pointerId;
    viewport.classList.add("dragging");
    viewport.setPointerCapture?.(e.pointerId);
  };
  const onMove = (e) => {
    if (!dragging || e.pointerId !== pointerId) return;
    const rawDx = e.clientX - startX;
    const rawDy = e.clientY - startY;
    if (!locked) {
      if (Math.abs(rawDx) < 6 && Math.abs(rawDy) < 6) return;
      locked = Math.abs(rawDx) >= Math.abs(rawDy) ? "h" : "v";
    }
    if (locked === "v") return; // allow vertical page behavior, no carousel drag
    dx = rawDx;
    const base = -index * viewport.clientWidth;
    track.style.transform = `translateX(${base + dx}px)`;
    e.preventDefault();
  };
  const onUp = (e) => {
    if (!dragging || (pointerId != null && e.pointerId !== pointerId)) return;
    dragging = false;
    viewport.classList.remove("dragging");
    const threshold = Math.min(80, viewport.clientWidth * 0.2);
    if (locked === "h" && Math.abs(dx) > threshold) {
      if (dx < 0 && index < total - 1) index += 1;
      else if (dx > 0 && index > 0) index -= 1;
    }
    dx = 0;
    render();
  };

  viewport.addEventListener("pointerdown", onDown);
  viewport.addEventListener("pointermove", onMove);
  viewport.addEventListener("pointerup", onUp);
  viewport.addEventListener("pointercancel", onUp);

  render();
}

function startApp() {
  // First-visit: show onboarding before login/signup. Logged-in or returning users bypass.
  if (!token && !localStorage.getItem(ONBOARDING_KEY)) {
    $("#auth-view").classList.add("hidden");
    const onboarding = $("#onboarding-view");
    onboarding.classList.remove("hidden");
    // Subtle one-time entrance animation for the first onboarding screen only.
    const reduceMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!reduceMotion) {
      onboarding.classList.add("entering");
      setTimeout(() => onboarding.classList.remove("entering"), 450);
    }
    initOnboarding();
    return;
  }
  $("#onboarding-view")?.classList.add("hidden");
  $("#auth-view").classList.toggle("hidden", !!token);
  boot();
}

/* ---------------- BOOT ---------------- */
async function boot() {
  if (!token) return;
  try {
    await loadMe();
    $("#auth-view").classList.add("hidden");
    $("#app-view").classList.remove("hidden");
    initBottomSheet();
    syncSheetHeight();
    setTimeout(() => { map.invalidateSize({ animate: false, pan: false }); syncSheetHeight(); }, 60);
    setTimeout(() => { map.invalidateSize({ animate: false, pan: false }); }, 260);
    // Best-effort: center on user's current location once after authenticated map is active.
    // No blocking prompt/error; falls back to default center on denial/unavailable.
    setTimeout(() => { locateUser({ reason: "auto" }); }, 450);
    await loadMyRides();
    connectWS();
  } catch { logout(); }
}
startApp();
