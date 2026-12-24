// Profils, cache local et synchronisation avec le dépôt GitHub de chaque personne.
import { Repo, GitHubError } from "./github.js";

const FILE = "dressing.json";
const LS = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } },
  del(k) { try { localStorage.removeItem(k); } catch (e) {} }
};
export { LS };

export const emptyDoc = () => ({ app: "dressing-du-matin", version: 1, items: [], history: [], feedback: {}, agenda: {}, prefs: { styles: [], note: "", t: 0 }, trips: {}, outfits: {}, looks: {} });

export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

// ---------- profils ----------
export function getProfiles() { return LS.get("dressing:profiles", []); }
export function saveProfiles(list) { LS.set("dressing:profiles", list); }
export function getActiveId() { return LS.get("dressing:active", null); }
export function setActiveId(id) { LS.set("dressing:active", id); }

// ---------- fusion ----------
function mergeMap(a = {}, b = {}) {
  const out = { ...a };
  for (const k of Object.keys(b)) if (!out[k] || (b[k].t || 0) > (out[k].t || 0)) out[k] = b[k];
  return out;
}
export function merge(local, remote) {
  if (!remote) return local;
  if (!local) return { ...emptyDoc(), ...remote };
  const items = new Map();
  for (const it of remote.items || []) items.set(it.id, it);
  for (const it of local.items || []) {
    const r = items.get(it.id);
    if (!r || (it.updatedAt || 0) > (r.updatedAt || 0)) items.set(it.id, it);
  }
  const hist = new Map();
  for (const h of [...(remote.history || []), ...(local.history || [])]) {
    const r = hist.get(h.id);
    if (!r || (h.t || 0) > (r.t || 0)) hist.set(h.id, h);
  }
  return {
    ...emptyDoc(), ...remote,
    items: [...items.values()],
    history: [...hist.values()].sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : (b.t || 0) - (a.t || 0))).slice(0, 400),
    feedback: mergeMap(remote.feedback, local.feedback),
    agenda: mergeMap(remote.agenda, local.agenda),
    trips: mergeMap(remote.trips, local.trips),
    picks: mergeMap(remote.picks, local.picks),
    outfits: mergeMap(remote.outfits, local.outfits),
    looks: mergeMap(remote.looks, local.looks),
    clash: mergeMap(remote.clash, local.clash),
    migr: { ...(remote.migr || {}), ...(local.migr || {}) },
    aiChoices: [...new Map([...(remote.aiChoices || []), ...(local.aiChoices || [])].map((x) => [x.t + x.key, x])).values()].sort((a, b) => a.t - b.t).slice(-30),
    audit: ((local.audit && local.audit.t) || 0) > ((remote.audit && remote.audit.t) || 0) ? local.audit : remote.audit || null,
    capsule: ((local.capsule && local.capsule.t) || 0) > ((remote.capsule && remote.capsule.t) || 0) ? local.capsule : remote.capsule || null,
    week: ((local.week && local.week.t) || 0) > ((remote.week && remote.week.t) || 0) ? local.week : remote.week || null,
    prefs: ((local.prefs && local.prefs.t) || 0) > ((remote.prefs && remote.prefs.t) || 0) ? local.prefs : remote.prefs || emptyDoc().prefs
  };
}

// ---------- synchronisation ----------
export class Sync {
  constructor(profile, { onData, onStatus, repo = new Repo(profile) }) {
    this.profile = profile;
    this.repo = repo;
    this.onData = onData; this.onStatus = onStatus;
    this.key = "dressing:data:" + profile.id;
    const saved = LS.get(this.key, null);
    const cached = saved && saved.doc && Array.isArray(saved.doc.items) ? saved : null;
    this.doc = cached ? cached.doc : emptyDoc();
    this.sha = cached ? cached.sha : null;
    this.pending = cached ? !!cached.pending : false;
    this.loaded = !!cached;
    this.localSaved = !!cached;
    this.timer = null; this.busy = false; this.again = false; this.rev = 0;
    this.photoUrls = new Map();
    this.onOnline = () => this.sync();
    window.addEventListener("online", this.onOnline);
  }
  destroy() { window.removeEventListener("online", this.onOnline); clearTimeout(this.timer); for (const u of this.photoUrls.values()) URL.revokeObjectURL(u); }

  persist() {
    const snapshot = { doc: this.doc, sha: this.sha, pending: this.pending };
    if (LS.set(this.key, snapshot)) {
      this.localSaved = true;
      return true;
    }
    // Stockage presque plein : réduire l'historique avant de renoncer.
    const compact = { ...this.doc, history: (this.doc.history || []).slice(0, 60) };
    this.localSaved = LS.set(this.key, { doc: compact, sha: this.sha, pending: this.pending });
    return this.localSaved;
  }

  status(state, msg) { this.onStatus && this.onStatus(state, msg); }

  /** Applique une modification locale puis enregistre sur GitHub. */
  change(mutator) {
    mutator(this.doc);
    this.rev++;
    this.pending = true;
    const savedLocally = this.persist();
    this.onData(this.doc);
    clearTimeout(this.timer);
    this.status(savedLocally ? "saving" : "storage");
    this.timer = setTimeout(() => this.sync(), 900);
  }

  async sync() {
    if (this.busy) { this.again = true; return; }
    this.busy = true;
    try {
      let completed = false;
      for (let attempt = 0; attempt < 4; attempt++) {
        const remote = await this.repo.getJson(FILE);
        const merged = merge(this.pending ? this.doc : null, remote.data) || this.doc;
        const remoteStr = JSON.stringify(remote.data);
        this.loaded = true;
        if (!this.pending && remote.data) {
          this.doc = merge(null, remote.data); this.sha = remote.sha;
          this.persist(); this.onData(this.doc); this.status("ok");
          completed = true;
          break;
        }
        if (remote.data && JSON.stringify(merged) === remoteStr) {
          this.doc = merged; this.sha = remote.sha; this.pending = false;
          this.persist(); this.onData(this.doc); this.status("ok");
          completed = true;
          break;
        }
        try {
          const rev = this.rev;
          this.sha = await this.repo.putJson(FILE, merged, remote.sha, "Mise à jour du dressing");
          if (this.rev === rev) { this.doc = merged; this.pending = false; this.status("ok"); }
          else { this.doc = merge(this.doc, merged); this.again = true; } // modifié pendant l'envoi : on renverra
          this.persist(); this.onData(this.doc);
          completed = true;
          break;
        } catch (e) {
          if ((e.status === 409 || e.status === 422) && attempt < 3) continue; // modifié ailleurs entre-temps : on refusionne
          throw e;
        }
      }
      if (!completed) {
        this.pending = true;
        this.persist();
        this.status("error", "Le dressing change sur plusieurs appareils. Les modifications restent en attente ; réessaie dans un instant.");
      }
    } catch (e) {
      if (this.pending && !this.localSaved) this.status("storage", e.message);
      else if (e instanceof GitHubError && e.status === 0) this.status("offline");
      else if (e instanceof GitHubError && (e.status === 401 || e.status === 403)) this.status("auth", e.message);
      else if (e instanceof GitHubError && e.status === 404) this.status("notfound");
      else this.status("error", e.message);
    } finally {
      this.busy = false;
      if (this.again) { this.again = false; this.sync(); }
    }
  }

  // ---------- photos ----------
  cacheKey(path) { return "https://dressing.photos/" + this.profile.id + "/" + path; }

  async uploadPhoto(blob, itemId, suffix = "", dir = "photos/") {
    const ext = blob.type === "image/png" ? ".png" : ".jpg";
    const path = dir + itemId + "-" + Date.now().toString(36) + suffix + ext;
    await this.repo.putBlob(path, blob, "Photo : " + itemId);
    await this.cachePut(path, blob);
    this.photoUrls.set(path, URL.createObjectURL(blob));
    return path;
  }

  async cachePut(path, blob) {
    try { const c = await caches.open("dressing-photos"); await c.put(this.cacheKey(path), new Response(blob, { headers: { "Content-Type": blob.type || (path.endsWith(".png") ? "image/png" : "image/jpeg") } })); } catch (e) {}
  }

  async photoUrl(path) {
    if (this.photoUrls.has(path)) return this.photoUrls.get(path);
    let blob = null;
    try { const c = await caches.open("dressing-photos"); const r = await c.match(this.cacheKey(path)); if (r) blob = await r.blob(); } catch (e) {}
    if (!blob) { blob = await this.repo.getBlob(path); await this.cachePut(path, blob); }
    const url = URL.createObjectURL(blob);
    this.photoUrls.set(path, url);
    return url;
  }

  async deletePhoto(path) {
    try { await this.repo.deleteFile(path, "Suppression d'une photo"); } catch (e) {}
    try { const c = await caches.open("dressing-photos"); await c.delete(this.cacheKey(path)); } catch (e) {}
  }
}
