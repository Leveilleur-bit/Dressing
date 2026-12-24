// Choix de la tenue : on génère des combinaisons et on garde les mieux notées.
import { COLORS, CATS, ACC_TYPES } from "./catalog.js";
import { styleScore, STYLES } from "./styles.js";
import { layerOf, isOpenLayer, summerOnly, yearRoundBase } from "./layers.js";

// jambes nues : short, bermuda, jupe courte… jamais quand il fait froid, même à la maison
const BARE = /(^|[^a-z])(short|bermuda|cycliste|mini-jupe|minijupe|jupe courte|pantacourt|corsaire)/;
const plain = (t) => String(t || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
export const isBareLegs = (it) => (it.cat === "bas" || it.cat === "robe") && BARE.test(plain(it.name));

export function seasonOf(dateStr) {
  const d = new Date(dateStr + "T12:00:00");
  const m = d.getMonth() + 1, day = d.getDate();
  const md = m * 100 + day;
  // saisons « météo » : l'hiver commence le 1er décembre, pas le 21 (on s'habille déjà pour l'hiver)
  if (md >= 301 && md < 601) return "printemps";
  if (md >= 601 && md < 901) return "ete";
  if (md >= 901 && md < 1201) return "automne";
  return "hiver";
}

/** Épaisseur visée selon la température ressentie */
export function warmthFor(feels) {
  if (feels == null) return 2;
  if (feels < 9) return 3;
  if (feels < 19) return 2;
  return 1;
}

export function daysBetween(fromIso, toDay) {
  if (!fromIso) return null;
  const a = new Date(fromIso.slice(0, 10) + "T12:00:00");
  const b = new Date(toDay + "T12:00:00");
  return Math.round((b - a) / 864e5);
}

const knitWords = /cardigan|gilet|pull|maille|tricot/i;
export const isKnit = (p) => p.material === "maille" || knitWords.test(p.name || "");
const isOpenKnit = (p) => /cardigan|gilet/i.test(p.name || "");

export const clashKey = (a, b) => (a < b ? a + "|" + b : b + "|" + a);
export const isOuter = (p) => p.cat === "veste" || p.cat === "manteau";
export const comboKey = (pieces) => pieces.map((p) => p.id).sort().join("|");

/**
 * ctx : {day, season, occ, mood, important, restDays,
 *        w: {morning, afternoon, rain, wind, snow}}  (températures ressenties)
 * data : {items, feedback}
 */
export function suggest(data, ctx, avoidKeys, opts = {}) {
  const home = ctx.occ === "maison";
  // une pièce réservée à la maison ne sort jamais
  const homeOnly = (i) => (i.occ || []).length > 0 && i.occ.every((o) => o === "maison");
  const must = opts.must || null; // « Que porter avec… ? » : cette pièce doit faire partie de la tenue
  const all = data.items.filter((i) => !i.deleted && (!i.wish || (must && i.id === must.id)) && (!i.repair || (must && i.id === must.id)) && (!i.stored || opts.includeStored || (must && i.id === must.id)) && (!i.dirty || (must && i.id === must.id)) && (home || !homeOnly(i) || (must && i.id === must.id)));
  const items = all.filter((i) => i.cat !== "accessoire");
  const accessories = all.filter((i) => i.cat === "accessoire");
  const fb = data.feedback || {};
  const disliked = new Set(Object.keys(fb).filter((k) => fb[k].v === -1));
  const liked = new Set(Object.keys(fb).filter((k) => fb[k].v === 1));
  // raisons des refus : une pièce qui déplaît, ou un défaut qui revient (trop de couleurs…)
  const pieceNo = new Map(); const why = {};
  for (const k of Object.keys(fb)) {
    const f = fb[k]; if (f.v !== -1) continue;
    if (f.why) why[f.why] = (why[f.why] || 0) + 1;
    if (f.piece) pieceNo.set(f.piece, (pieceNo.get(f.piece) || 0) + 1);
  }

  // apprentissage par paires : une paire présente dans des tenues aimées / refusées
  // les pièces que tu as dit ne pas aller ensemble
  const clash = new Set(Object.keys(data.clash || {}).filter((k) => data.clash[k] && !data.clash[k].deleted));
  const pairScore = new Map();
  for (const k of Object.keys(fb)) {
    if (!fb[k].v) continue;
    const ids = k.split("|");
    for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
      const pk = ids[i] < ids[j] ? ids[i] + "|" + ids[j] : ids[j] + "|" + ids[i];
      pairScore.set(pk, (pairScore.get(pk) || 0) + fb[k].v);
    }
  }

  // à la maison, on compte sur le chauffage : ressenti ramené entre 13 et 24°, pas de pluie
  const w = home ? { ...ctx.w, morning: Math.min(24, Math.max(13, ctx.w.morning)), afternoon: Math.min(24, Math.max(13, ctx.w.afternoon ?? ctx.w.morning)), rain: false, snow: false, wind: 0 } : ctx.w;
  const cold = w.morning;               // ressenti du matin
  const warm = w.afternoon ?? w.morning; // ressenti de l'après-midi
  const swing = warm - cold;
  const layered = swing >= 7;
  // la base (haut/bas) suit l'après-midi quand il y a un gros écart, la veste couvre le matin
  const baseTarget = warmthFor(layered ? (cold + warm) / 2 + 2 : (cold + warm) / 2);
  const needJacket = !home && (cold < 15 || w.rain || w.snow);
  const allowJacket = home ? cold < 16 : needJacket || cold < 21 || w.wind >= 35;

  const by = (c) => items.filter((i) => i.cat === c);
  // partenaires de superposition, gardés même quand « Que porter avec… » impose le haut
  const baseLayers = by("haut").filter((t) => layerOf(t) === "base" && (cold < 14 ? !summerOnly(t) : true));
  const midLayers = by("haut").filter((t) => layerOf(t) === "mid");
  const layeringStyle = (ctx.styles || []).includes("layering") && !home;
  let tops = by("haut"), bottoms = by("bas"), dresses = by("robe"), jackets = items.filter(isOuter), shoes = by("chaussures");
  if (must) {
    if (must.cat === "haut") { tops = [must]; dresses = []; }
    if (must.cat === "bas") { bottoms = [must]; dresses = []; }
    if (must.cat === "robe") { dresses = [must]; tops = []; bottoms = []; }
    if (isOuter(must)) jackets = [must];
    if (must.cat === "chaussures") shoes = [must];
  }

  const bases = [];
  tops.forEach((t) => bottoms.forEach((b) => bases.push([t, b])));
  dresses.forEach((d) => bases.push([d]));
  if (!bases.length) { tops.forEach((t) => bases.push([t])); bottoms.forEach((b) => bases.push([b])); }
  if (!bases.length && !opts.evaluate) return null;

  const restDays = ctx.restDays ?? 3;

  const itemScore = (it) => {
    let s = 0;
    const wm = it.warmth || 2;
    if (isOuter(it)) {
      s -= 1.2 * Math.abs(wm - warmthFor(cold));
      // un manteau quand il fait vraiment froid, une veste quand c'est doux
      if (it.cat === "manteau") s += cold < 8 ? 1.5 : cold > 14 ? -2 : 0;
    }
    else if (it.cat === "chaussures") {
      if (w.rain || w.snow || cold < 6) s += wm >= 2 ? 1 : -2;
      else if (warm > 24) s += wm <= 2 ? 1 : -2;
    } else if (it.cat === "bas") s -= (home ? 0.6 : 1) * Math.abs(wm - baseTarget); // un jean se porte très bien en hiver
    else if (it.cat !== "haut") s -= (home ? 0.8 : 1.8) * Math.abs(wm - baseTarget);

    if (isBareLegs(it)) { if (cold < 16) s -= 14; else if (cold < 20) s -= home ? 1 : 3; }

    // saison
    const off = it.seasons && it.seasons.length && !it.seasons.includes(ctx.season);
    if (it.seasons && it.seasons.length) s += off ? -5 : 1;
    // et selon le vrai temps : une pièce de printemps-été quand il fait froid, une pièce d'hiver quand il fait chaud
    if (it.seasons && it.seasons.length && it.cat !== "accessoire") {
      const warmOnly = !it.seasons.some((x) => x === "automne" || x === "hiver");
      const coldOnly = !it.seasons.some((x) => x === "printemps" || x === "ete");
      if (warmOnly && cold < 10 && !yearRoundBase(it)) s -= 3;
      if (coldOnly && warm > 22) s -= 3;
    }

    // occasion
    s += (it.occ || []).includes(ctx.occ) ? (home ? 3 : 2) : home ? -5 : -3.5;

    // pluie
    if (w.rain || w.snow) {
      if (it.rain === "fragile") s -= 5;
      if (it.rain === "impermeable" && (isOuter(it) || it.cat === "chaussures")) s += 2.5;
    }

    // humeur / importance
    const o = it.occ || [];
    if (ctx.mood === "confort") { if (o.includes("quotidien") || o.includes("sport")) s += 1.2; if (o.includes("soiree") && !o.includes("quotidien")) s -= 1.2; }
    if (ctx.mood === "classe" || ctx.important) { if (o.includes("travail") || o.includes("soiree")) s += 1.5; if (o.includes("sport")) s -= 3; }

    // rotation (désactivée pour la valise : on réutilise volontiers)
    if (!opts.noRotation) {
      const d = daysBetween(it.lastWorn, ctx.day);
      if (d !== null && d < restDays) s -= 4 + (restDays - d);
      // une pièce jamais portée ou oubliée depuis longtemps remonte nettement
      // (sauf hors saison : une pièce d'été oubliée en hiver ne doit pas remonter, sauf en sous-couche)
      else s += Math.min(d === null ? 35 : d, 45) * 0.1 * ((off && !yearRoundBase(it)) || (isBareLegs(it) && cold < 16) ? 0.2 : 1);
    }
    // valise : réutiliser ce qui est déjà dans la valise, éviter de remettre la même chose deux jours de suite
    // (un bas ou une veste se remettent facilement, un haut beaucoup moins)
    if (opts.packed && opts.packed.has(it.id)) s += { chaussures: 4, veste: 4, manteau: 4, bas: 3, haut: 1.5, robe: 1.5 }[it.cat] || 2;
    // adapter une tenue préparée : un léger avantage aux pièces déjà choisies
    if (opts.keep && opts.keep.has(it.id)) s += 1.2;
    if (opts.prev && opts.prev.has(it.id)) s -= { haut: 6, robe: 6, bas: 2 }[it.cat] || 0;
    // déjà proposée récemment (autres idées de ce matin, propositions des jours d'avant) : place aux autres
    if (opts.shown && opts.shown.has(it.id)) s -= Math.min(3, opts.shown.get(it.id)) * ({ haut: 2.2, robe: 2.2, bas: 2.6, chaussures: 0.8, veste: 0.6, manteau: 0.4 }[it.cat] || 0);
    return s;
  };

  const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
  const combos = new Map();
  // opts.evaluate : on note des tenues données (changer une seule pièce) au lieu d'en tirer au hasard
  const evals = opts.evaluate || null;
  const tries = evals ? evals.length : Math.min(900, bases.length * Math.max(1, shoes.length) * (jackets.length + 1) * 3);
  for (let i = 0; i < tries; i++) {
    let pieces;
    if (evals) pieces = evals[i].slice();
    else {
      pieces = pick(bases).slice();
      // superposition : une sous-couche sous un pull ou un gilet, ou un pull sur un t-shirt
      const top = pieces.find((p) => p.cat === "haut");
      if (top) {
        const L = layerOf(top);
        const pUnder = layeringStyle ? 0.95 : cold < 12 ? 0.75 : cold < 18 ? 0.45 : 0.15;
        const pOver = layeringStyle ? 0.8 : cold < 12 ? 0.55 : cold < 17 ? 0.3 : 0.05;
        if (L === "mid" && baseLayers.length && (isOpenLayer(top) || Math.random() < pUnder)) pieces.splice(pieces.indexOf(top) + 1, 0, pick(baseLayers));
        else if (L === "base" && midLayers.length && Math.random() < pOver) pieces.splice(pieces.indexOf(top), 0, pick(midLayers));
      }
      if (jackets.length && ((must && isOuter(must)) || (allowJacket && (needJacket || Math.random() < 0.4)))) pieces.unshift(pick(jackets));
      if (shoes.length) pieces.push(pick(shoes));
    }
    const key = comboKey(pieces);
    if (combos.has(key) || (!evals && disliked.has(key))) continue;
    if (evals && disliked.has(key)) { combos.set(key, { key, pieces, score: -99, style: { score: 0, reasons: [] } }); continue; }
    let s = pieces.reduce((a, p) => a + itemScore(p), 0);
    if (clash.size) for (let a = 0; a < pieces.length; a++) for (let b = a + 1; b < pieces.length; b++) if (clash.has(clashKey(pieces[a].id, pieces[b].id))) s -= 12;

    // le haut du corps : chaleur de l'ensemble des couches, et règles de superposition
    const hauts = pieces.filter((p) => p.cat === "haut");
    if (hauts.length) {
      const mids = hauts.filter((p) => layerOf(p) === "mid"), basesL = hauts.filter((p) => layerOf(p) === "base");
      const top = mids[0] || hauts[0];
      const under = mids.length && basesL.length ? basesL[0] : null;
      const eff = (top.warmth || 2) + (under ? ((under.warmth || 2) >= 2 ? 0.8 : 0.5) : 0);
      s -= (home ? 0.8 : 1.8) * Math.abs(eff - baseTarget);
      // une sous-couche d'été portée sous un pull n'est plus « hors saison »
      // un t-shirt d'été sous un pull n'est plus « hors saison »… mais pas une chemise en lin ou un polo
      if (under && cold < 17 && yearRoundBase(under) && under.seasons && under.seasons.length && !under.seasons.includes(ctx.season)) s += 5;
      if (under && cold < 14 && summerOnly(under)) s -= 4;
      if (hauts.length > 2) s -= 6;
      if (mids.length > 1) s -= 6;
      if (basesL.length > 1) s -= 5;
      if (mids.some(isOpenLayer) && !under) s -= 6; // un gilet, une surchemise ouverts : jamais sans rien dessous
      if (under && (under.warmth || 2) > (top.warmth || 2)) s -= 1.5;
      if (mids.length && warm > 22) s -= 3;
      if (under) s += cold < 12 ? 1.2 : cold < 17 ? 0.4 : -1;
      if (layeringStyle) s += under ? 1.5 + (pieces.some(isOuter) ? 1 : 0) : -1;
    }

    // couleurs : une couleur vive au plus sur une base neutre
    const accents = new Set(pieces.map((p) => p.color).filter((c) => COLORS[c] && !COLORS[c][2]));
    if (accents.size === 1) s += ctx.mood === "couleur" ? 3 : 1;
    if (accents.size === 0 && ctx.mood === "couleur") s -= 2.5;
    if (accents.size > 1) s -= 2.5 * (accents.size - 1);

    // harmonie : 3 couleurs au plus (neutres compris), et quelques mariages à éviter
    const cols = new Set(pieces.filter((p) => p.cat !== "accessoire").map((p) => p.color));
    if (cols.size > 3) s -= 3.5 * (cols.size - 3);
    if (cols.has("noir") && cols.has("marron")) s -= 1.5;
    if (cols.has("noir") && cols.has("marine")) s -= 1;
    if (accents.size > 1) s -= 1.5 * (accents.size - 1); // en plus de la pénalité ci-dessus
    // ce que les refus ont appris
    if (why.couleurs >= 2 && cols.size > 2) s -= 1.5 * (cols.size - 2);
    if (why.couleurs >= 2 && accents.size) s -= 0.8;
    for (const p of pieces) if (pieceNo.has(p.id)) s -= 2.5 * Math.min(3, pieceNo.get(p.id));

    // deux mailles ouvertes l'une sur l'autre, ou un gilet comme protection contre la pluie
    const jk = pieces.find(isOuter);
    // sous la pluie, une couche extérieure qui ne protège pas perd des points
    if (jk && (w.rain || w.snow) && jk.rain !== "impermeable") s -= 1.5;
    if (jk && isKnit(jk)) {
      if (pieces.some((p) => p.cat === "haut" && isOpenKnit(p))) s -= 5;
      if ((w.rain || w.snow) && jk.rain !== "impermeable") s -= 4;
    }

    // motifs : un seul à la fois
    const motifs = pieces.filter((p) => p.pattern === "motif").length;
    if (motifs > 1) s -= 4 * (motifs - 1);

    // couches
    const hasJacket = pieces.some(isOuter);
    if (needJacket && !hasJacket) s -= 4;
    if (w.wind >= 40 && pieces.some((p) => p.cat === "robe" && (p.warmth || 2) === 1)) s -= 2;
    if (pieces.some((p) => p.cat === "robe") && cold < 5) s -= 1.5;

    // goûts appris
    const st = home ? { score: 0, reasons: [] } : styleScore(pieces, ctx.styles || [], COLORS);
    // la place du style : une touche, équilibré, ou très marqué
    s += st.score * ({ leger: 0.6, equilibre: 1.3, fort: 3.2 }[ctx.styleForce] || 1.3);

    if (liked.has(key)) s += 3;
    // Une combinaison exacte déjà proposée récemment perd progressivement la priorité.
    if (opts.recentCombos && opts.recentCombos.has(key)) s -= Math.min(7, opts.recentCombos.get(key) * 2.2);
    for (let a = 0; a < pieces.length; a++) for (let b = a + 1; b < pieces.length; b++) {
      const x = pieces[a].id, y = pieces[b].id;
      const ps = pairScore.get(x < y ? x + "|" + y : y + "|" + x);
      if (ps) s += Math.max(-4, Math.min(4, ps * 1.2));
    }
    combos.set(key, { key, pieces, score: s, style: st });
  }

  const ranked = [...combos.values()].sort((a, b) => b.score - a.score);
  if (evals) return ranked.map((r) => ({ ...r, reasons: explain(r, ctx, { needJacket, layered, liked, pairScore, pieceNo }) }));
  if (!ranked.length) return null;
  const fresh = ranked.filter((c) => !avoidKeys.includes(c.key));
  const cands = fresh.length ? fresh : ranked;
  // on varie entre des tenues presque aussi bonnes que la meilleure, les meilleures ayant plus de chances
  const styleTolerance = ({ leger: 3.5, equilibre: 2.5, fort: 1.2 }[ctx.styleForce] ?? 2.5);
  const shortlist = cands.slice(0, 6);
  const withinStyle = shortlist.filter((c) => c.score >= cands[0].score - styleTolerance);
  // Même avec un style très marqué, garder quelques alternatives évite de figer la styliste sur un seul look.
  // Les meilleures restent favorisées par les poids, mais la variété n'est pas sacrifiée.
  const pool = withinStyle.length >= Math.min(3, shortlist.length)
    ? withinStyle
    : shortlist.slice(0, Math.min(3, shortlist.length));
  const weights = pool.map((c) => Math.exp((c.score - cands[0].score) / 1.2));
  let r = Math.random() * weights.reduce((a, b) => a + b, 0), chosen = pool[0];
  for (let i = 0; i < pool.length; i++) { r -= weights[i]; if (r <= 0) { chosen = pool[i]; break; } }
  const accOk = accessories.filter((a) => !chosen.pieces.some((p) => clash.has(clashKey(a.id, p.id))));
  const acc = home ? { pieces: [], reasons: [] } : pickAccessories(accOk, chosen.pieces, ctx, w, opts);
  if (must && must.cat === "accessoire" && !acc.pieces.some((a) => a.id === must.id)) acc.pieces.push(must);
  const reasons = explain(chosen, ctx, { needJacket, layered, liked, pairScore, pieceNo });
  const popAcc = acc.pieces.some((a) => COLORS[a.color] && !COLORS[a.color][2]);
  const base = popAcc ? reasons.filter((r) => !r.startsWith("Tout en tons neutres")) : reasons;
  return { ...chosen, pieces: chosen.pieces.concat(acc.pieces), reasons: base.concat(acc.reasons) };
}

/** Ajoute 0 à 3 accessoires qui vont avec la tenue. */
function pickAccessories(accs, pieces, ctx, w, opts) {
  if (!accs.length) return { pieces: [], reasons: [] };
  const cold = w.morning, warm = w.afternoon ?? w.morning;
  const accents = new Set(pieces.map((p) => p.color).filter((c) => COLORS[c] && !COLORS[c][2]));
  const score = (a) => {
    let s = Math.random() * 0.6;
    s += (a.occ || []).includes(ctx.occ) ? 2 : -3;
    if (a.seasons && a.seasons.length) s += a.seasons.includes(ctx.season) ? 0.5 : -3;
    const neutral = COLORS[a.color] && COLORS[a.color][2];
    if (neutral) s += 0.5;
    else if (accents.has(a.color)) s += 1.5;
    else if (accents.size === 0) s += ctx.mood === "couleur" ? 2 : 0.5;
    else s -= 3;
    if (a.pattern === "motif" && pieces.some((p) => p.pattern === "motif")) s -= 3;
    if ((w.rain || w.snow) && a.rain === "fragile") s -= 5;
    if (!opts.noRotation) { const d = daysBetween(a.lastWorn, ctx.day); if (d !== null && d < 1) s -= 1; }
    if (opts.packed && opts.packed.has(a.id)) s += 2;
    return s;
  };
  const best = (type) => accs.filter((a) => a.acc === type).map((a) => ({ a, s: score(a) })).sort((x, y) => y.s - x.s)[0];
  const out = [], why = [];
  const warmNames = [];
  const want = { echarpe: cold < 10, bonnet: cold < 5 || (w.snow), gants: cold < 3 };
  for (const t of ["echarpe", "bonnet", "gants"]) {
    if (!want[t]) continue;
    const b = best(t); if (b && b.s > -3) { out.push(b.a); warmNames.push(b.a.name.toLowerCase()); }
  }
  if (warmNames.length) why.push(`Il fait ${Math.round(cold)}° ressentis le matin : ${warmNames.join(", ")}.`);
  const sunny = !w.rain && !w.snow && warm >= 22;
  if (sunny) {
    const l = best("lunettes"); if (l && l.s > -1) out.push(l.a);
    const h = accs.filter((a) => a.acc === "chapeau" && (a.warmth || 2) === 1).map((a) => ({ a, s: score(a) })).sort((x, y) => y.s - x.s)[0];
    if (h && h.s > 0) out.push(h.a);
  }
  const extras = ["sac", "ceinture", "bijou"].map(best).filter((b) => b && b.s > 0.5).sort((x, y) => y.s - x.s);
  for (const b of extras) {
    if (out.length >= 4) break;
    if (b.a.acc === "ceinture" && !pieces.some((p) => p.cat === "bas")) continue;
    out.push(b.a);
  }
  const pop = out.find((a) => COLORS[a.color] && !COLORS[a.color][2] && accents.size === 0);
  if (pop) why.push(`${pop.name} apporte la touche de couleur.`);
  return { pieces: out, reasons: why };
}

/**
 * Valise : une tenue par jour, en réutilisant au maximum les mêmes pièces.
 * days : [{day, season, occ, w}]  →  {outfits:[{day, pieces, reasons}], packed:[items]}
 */
export function planTrip(data, days, base) {
  const packed = new Set();
  const outfits = [];
  let prev = new Set();
  const avoid = [];
  for (const d of days) {
    const ctx = { ...base, ...d, restDays: 0 };
    const r = suggest(data, ctx, avoid, { noRotation: true, packed, prev, includeStored: base.includeStored !== false });
    if (!r) { outfits.push({ day: d.day, pieces: [], reasons: [] }); continue; }
    r.pieces.forEach((p) => packed.add(p.id));
    prev = new Set(r.pieces.map((p) => p.id));
    avoid.push(r.key);
    outfits.push({ day: d.day, pieces: r.pieces, reasons: r.reasons });
  }
  const byId = new Map(data.items.map((i) => [i.id, i]));
  return { outfits, packed: [...packed].map((id) => byId.get(id)).filter(Boolean) };
}

function explain(c, ctx, info) {
  const out = [];
  const home = ctx.occ === "maison";
  const w = home ? { ...ctx.w, rain: false, snow: false, wind: 0 } : ctx.w;
  if (home) out.push("Tenue pour rester à la maison ou bricoler : on privilégie le confort.");
  const jacket = c.pieces.find(isOuter);
  if (home) { /* pas de commentaire météo */ }
  else if (jacket && info.layered) out.push(`Gros écart dans la journée (${Math.round(w.morning)}° ressentis le matin, ${Math.round(w.afternoon)}° l'après-midi) : ${jacket.name.toLowerCase()} à enlever en route.`);
  else if (jacket && (w.rain || w.snow) && jacket.rain === "impermeable") out.push(`${jacket.name} : il protège de la ${w.snow ? "neige" : "pluie"}.`);
  else if (jacket && (w.rain || w.snow) && isKnit(jacket)) out.push(`Attention, ${w.snow ? "neige" : "pluie"} annoncée : ${jacket.name.toLowerCase()} ne protège pas, prends un parapluie ou ajoute un manteau à ton dressing.`);
  else if (jacket && (w.rain || w.snow)) out.push(`${jacket.cat === "manteau" ? "Un manteau" : "Une veste"} pour la ${w.snow ? "neige" : "pluie"}.`);
  else if (jacket && info.needJacket) out.push(`Une couche en plus pour ${Math.round(w.morning)}° ressentis le matin.`);
  if (w.wind >= 40) out.push(`Vent fort annoncé (${Math.round(w.wind)} km/h).`);
  const hs = c.pieces.filter((p) => p.cat === "haut");
  const mid = hs.find((p) => layerOf(p) === "mid"), under = hs.find((p) => layerOf(p) === "base");
  if (mid && under) out.push(`Superposition : ${under.name.toLowerCase()} sous ${mid.name.toLowerCase()}${isOpenLayer(mid) ? ", porté ouvert" : ""}${jacket ? ", puis " + jacket.name.toLowerCase() : ""}.`);

  const pieces = c.pieces.filter((p) => p.cat !== "chaussures");
  const oldest = pieces.map((p) => ({ p, d: daysBetween(p.lastWorn, ctx.day) }))
    .sort((a, b) => (b.d ?? 999) - (a.d ?? 999))[0];
  if (oldest) {
    if (oldest.d === null) out.push(`${oldest.p.name} : pas encore porté, c'est l'occasion.`);
    else if (oldest.d >= 10) out.push(`${oldest.p.name} : pas porté depuis ${oldest.d} jours.`);
  }

  const accents = [...new Set(c.pieces.map((p) => p.color).filter((x) => COLORS[x] && !COLORS[x][2]))];
  if (accents.length === 1) out.push(`Une seule couleur vive, ${COLORS[accents[0]][3]}, sur une base neutre.`);
  else if (accents.length === 0) out.push("Tout en tons neutres, facile à porter.");
  const motif = c.pieces.find((p) => p.pattern === "motif");
  if (motif) out.push(`${motif.name} porte le seul motif de la tenue.`);

  if (c.style && c.style.reasons.length) out.push(...c.style.reasons);
  else if (c.style && c.style.score >= 3 && ctx.styles && ctx.styles.length) {
    const names = STYLES.filter((s) => ctx.styles.includes(s.id)).map((s) => s.name);
    out.push("Dans l'esprit " + names.join(" / ") + ".");
  }
  if (info.liked.has(c.key)) out.push("Tu as aimé cette tenue.");
  // rendre l'apprentissage visible sans transformer les explications en journal de refus
  const learnedPairs = [];
  for (let a = 0; a < c.pieces.length; a++) for (let b = a + 1; b < c.pieces.length; b++) {
    const x = c.pieces[a], y = c.pieces[b];
    const key = x.id < y.id ? x.id + "|" + y.id : y.id + "|" + x.id;
    const score = info.pairScore.get(key) || 0;
    if (score >= 1.2) learnedPairs.push({ score, text: x.name + " avec " + y.name + " : une association que tu as appréciée." });
    else if (score <= -1.2) learnedPairs.push({ score, text: x.name + " avec " + y.name + " : une association moins appréciée auparavant." });
  }
  learnedPairs.sort((a, b) => Math.abs(b.score) - Math.abs(a.score));
  learnedPairs.slice(0, 2).forEach((pair) => out.push(pair.text));
  const previouslyDeclined = c.pieces.filter((p) => info.pieceNo.has(p.id));
  if (previouslyDeclined.length) out.push("Certaines pièces restent proposées faute d'alternative : " + previouslyDeclined.map((p) => p.name).join(", ") + ".");
  if (ctx.important) out.push("Jour important dans ton agenda : on reste habillé.");

  const missOcc = c.pieces.filter((p) => !(p.occ || []).includes(ctx.occ));
  if (missOcc.length) out.push(`Pas idéal pour l'occasion : ${missOcc.map((p) => p.name).join(", ")}.`);
  // une sous-couche portée sous un pull n'est pas « hors saison »
  const layeredUnder = mid && under && (w.morning ?? 20) < 17 ? under.id : null;
  const offSeason = c.pieces.filter((p) => p.id !== layeredUnder && p.seasons && p.seasons.length && !p.seasons.includes(ctx.season));
  if (offSeason.length) out.push(`Hors saison, faute de mieux : ${offSeason.map((p) => p.name).join(", ")}.`);
  if ((w.rain || w.snow) && c.pieces.some((p) => p.rain === "fragile")) out.push("Attention, une pièce craint la pluie.");
  return out;
}

export function missingNote(items, ctx) {
  const homeOnly = (i) => (i.occ || []).length > 0 && i.occ.every((o) => o === "maison");
  const ok = items.filter((i) => !i.deleted && !i.dirty && !i.stored && !i.repair && i.cat !== "accessoire" && (ctx.occ === "maison" || !homeOnly(i)));
  const has = (c) => ok.some((i) => i.cat === c);
  const miss = [];
  if (!has("robe") && !has("haut")) miss.push("un haut");
  if (!has("robe") && !has("bas")) miss.push("un bas");
  if (!has("chaussures")) miss.push("des chaussures");
  if (ctx.occ !== "maison" && (ctx.w.morning < 15 || ctx.w.rain) && !has("veste") && !has("manteau")) miss.push(ctx.w.morning < 8 ? "un manteau" : "une veste");
  if (!miss.length) return "";
  return "Ajoute " + miss.join(", ") + " pour compléter les tenues" + (items.some((i) => i.dirty && !i.deleted) ? " (les pièces au sale sont mises de côté)." : ".");
}

export { CATS };

/** Plusieurs tenues différentes (ex. « Que porter avec… ? »). */
export function suggestMany(data, ctx, n, opts = {}) {
  const out = [], avoid = [];
  for (let i = 0; i < n * 2 && out.length < n; i++) {
    const r = suggest(data, ctx, avoid, opts);
    if (!r) break;
    if (avoid.includes(r.key)) break;
    avoid.push(r.key);
    out.push(r);
  }
  return out;
}

/**
 * Contrôle d'une tenue proposée par la styliste avec les règles de l'appli.
 * Renvoie la liste des problèmes (vide si tout va bien).
 */
export function checkOutfit(pieces, ctx, data = {}) {
  const out = [];
  const main = pieces.filter((p) => p.cat !== "accessoire");
  const cold = Math.min(ctx.w.morning, ctx.w.afternoon), warm = Math.max(ctx.w.morning, ctx.w.afternoon);
  const has = (c) => main.some((p) => p.cat === c);
  if (!has("robe") && !(has("haut") && has("bas"))) out.push("il manque un haut ou un bas");
  if (!has("chaussures")) out.push("pas de chaussures");
  if (cold < 12 && !main.some(isOuter) && ctx.occ !== "maison") out.push("pas de veste ni de manteau par " + Math.round(cold) + "°");
  const hauts = main.filter((p) => p.cat === "haut");
  const mids = hauts.filter((p) => layerOf(p) === "mid"), bases = hauts.filter((p) => layerOf(p) === "base");
  const open = mids.find(isOpenLayer);
  if (open && !bases.length) out.push(open.name + " porté sans rien dessous");
  if (mids.length > 1) out.push("deux pulls ou gilets l'un sur l'autre");
  if (bases.length > 1 && !mids.length) out.push("deux sous-couches sans pull");
  if (main.filter(isOuter).length > 1) out.push("veste et manteau ensemble");
  const cols = new Set(main.map((p) => p.color));
  if (cols.size > 3) out.push(cols.size + " couleurs (3 au maximum)");
  if (cols.has("noir") && cols.has("marron")) out.push("noir avec marron");
  const motifs = main.filter((p) => p.pattern === "motif");
  if (motifs.length > 1) out.push("plusieurs motifs");
  const under = mids.length && bases.length ? bases[0] : null;
  for (const p of main) {
    if (p === under && yearRoundBase(p)) continue;
    if (p.seasons && p.seasons.length && !p.seasons.includes(ctx.season)) out.push(p.name + " hors saison");
    else if (cold < 10 && p.seasons && p.seasons.length && !p.seasons.some((x) => x === "automne" || x === "hiver") && p.cat !== "accessoire") out.push(p.name + " trop légère pour le froid");
  }
  if ((ctx.w.rain || ctx.w.snow) && main.some((p) => p.rain === "fragile")) out.push("une pièce qui craint la pluie");
  const bare = main.find(isBareLegs); if (bare && cold < 16) out.push(bare.name + " par " + Math.round(cold) + "°");
  for (const p of pieces) { if (p.dirty) out.push(p.name + " est au sale"); if (p.stored) out.push(p.name + " est rangée"); if (p.repair) out.push(p.name + " est à réparer"); }
  const clash = data.clash || {};
  for (let a = 0; a < pieces.length; a++) for (let b = a + 1; b < pieces.length; b++) {
    const c = clash[clashKey(pieces[a].id, pieces[b].id)];
    if (c && !c.deleted) out.push(pieces[a].name + " et " + pieces[b].name + " : tu as dit qu'ils n'allaient pas ensemble");
  }
  if (warm > 22 && mids.length) out.push("un pull alors qu'il fait " + Math.round(warm) + "°");
  return out;
}
