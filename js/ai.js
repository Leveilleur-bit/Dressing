// Styliste IA : demande des tenues à Claude à partir du dressing (liste écrite + planche photo numérotée).
import { layerOf, isOpenLayer } from "./layers.js";
import { COLORS, CATS, OCCS, SEASONS, ACC_TYPES } from "./catalog.js";
import { STYLES, STYLE_TAGS, MATERIALS } from "./styles.js";
import { daysBetween } from "./engine.js";

/** Convertit l'historique des choix de la personne en comparaisons lisibles pour le prompt. */
export function formatStylistChoices(history = [], items = []) {
  const safeHistory = Array.isArray(history) ? history.filter((choice) => choice && typeof choice === "object").slice(-8).reverse() : [];
  const safeItems = Array.isArray(items) ? items.filter((item) => item && typeof item.id === "string" && typeof item.name === "string") : [];
  const byId = new Map(safeItems.map((item) => [item.id, item]));
  const clean = (value, max = 80) => typeof value === "string" ? value.replace(/\\r?\\n/g, " ").trim().slice(0, max) : "";
  const names = (ids) => (Array.isArray(ids) ? ids : []).filter((id) => typeof id === "string")
    .map((id) => byId.get(id)).filter(Boolean).map((item) => clean(item.name)).filter(Boolean);
  return safeHistory.map((choice) => {
    const key = Array.isArray(choice.key) ? choice.key.join("|") : clean(choice.key, 500);
    const selected = names(key.split("|"));
    if (!selected.length) return "";
    const rejected = (Array.isArray(choice.rejected) ? choice.rejected : [])
      .map((ids) => names(ids).join(" + ")).filter(Boolean);
    const legacy = Array.isArray(choice.over) ? choice.over.map((value) => clean(value, 50).toLowerCase()).filter(Boolean) : [];
    const alternatives = rejected.length ? rejected.join(" / ") : legacy.join(" / ");
    const context = choice.context && typeof choice.context === "object" ? choice.context : {};
    const contextParts = [
      clean(choice.ask, 200) ? "à sa demande « " + clean(choice.ask, 200) + " »" : "",
      clean(context.occ) ? "occasion " + clean(context.occ, 50) : "",
      clean(context.season) ? "saison " + clean(context.season, 30) : "",
      clean(context.mood) ? "envie " + clean(context.mood, 50) : "",
      Array.isArray(context.styles) && context.styles.length ? "styles " + context.styles.map((style) => clean(style, 30)).filter(Boolean).slice(0, 4).join("/") : "",
      clean(context.styleForce) ? "intensité " + clean(context.styleForce, 20) : "",
      Number.isFinite(context.morning) ? "matin " + Math.round(context.morning) + "°" : "",
      Number.isFinite(context.afternoon) ? "après-midi " + Math.round(context.afternoon) + "°" : "",
      context.rain ? "pluie" : "",
      context.snow ? "neige" : "",
      Number.isFinite(context.wind) && context.wind >= 30 ? "vent " + Math.round(context.wind) + " km/h" : "",
      context.liveWeather === false ? "météo renseignée manuellement" : "",
      context.important ? "journée importante" : ""
    ].filter(Boolean);
    return "Choisie : " + selected.join(" + ") + " (" + (clean(choice.angle, 50).toLowerCase() || "proposition") + ")" +
      (alternatives ? " ; préférée à : " + alternatives : "") +
      (contextParts.length ? " ; contexte : " + contextParts.join(", ") : "");
  }).filter(Boolean);
}

export const AI_MODEL = "claude-sonnet-5-5";

export class AiError extends Error {
  constructor(kind, message) { super(message); this.kind = kind; }
}

// ---------------- journal des demandes (gardé sur cet appareil, pour vérifier que tout marche) ----------------
let curLog = null;
export function readAiLog() { try { return JSON.parse(localStorage.getItem("dressing:ai-log") || "[]"); } catch (e) { return []; } }
function startLog(kind, extra = {}) { curLog = { t: Date.now(), kind, calls: 0, inTok: 0, outTok: 0, ok: null, ...extra }; return curLog; }
function endLog(ok, extra = {}) {
  if (!curLog) return;
  Object.assign(curLog, extra, { ok, ms: Date.now() - curLog.t });
  try { const l = readAiLog(); l.unshift(curLog); localStorage.setItem("dressing:ai-log", JSON.stringify(l.slice(0, 15))); } catch (e) {}
  curLog = null;
}

async function call(key, body) {
  let res;
  try {
    res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": key,
        "anthropic-version": "2023-06-01",
        "anthropic-dangerous-direct-browser-access": "true"
      },
      body: JSON.stringify(body)
    });
  } catch (e) { throw new AiError("network", "Pas de connexion"); }
  if (!res.ok) {
    let msg = res.statusText;
    try { const j = await res.json(); msg = (j.error && j.error.message) || msg; } catch (e) {}
    const kind = res.status === 401 ? "auth" : res.status === 429 ? "rate" : res.status === 400 && /credit|billing/i.test(msg) ? "credit" : res.status === 529 || res.status >= 500 ? "busy" : "other";
    throw new AiError(kind, msg);
  }
  const j = await res.json();
  if (curLog) { curLog.calls++; curLog.inTok += (j.usage && j.usage.input_tokens) || 0; curLog.outTok += (j.usage && j.usage.output_tokens) || 0; curLog.model = j.model || curLog.model; }
  return j;
}

/**
 * Réponse structurée garantie : on oblige le modèle à « appeler un outil » dont le schéma décrit
 * exactement la réponse attendue. Plus de JSON tronqué ou entouré de texte.
 */
async function structured(key, { system, content, name, description, schema, maxTokens = 1500 }) {
  // ce modèle ne permet pas d'imposer l'outil : on le propose avec une consigne ferme, et on garde un secours en texte
  const body = {
    model: AI_MODEL, max_tokens: Math.max(maxTokens, 4000),
    system: system + "\nTu réponds UNIQUEMENT en appelant l'outil " + name + ", sans texte avant ni après.",
    tools: [{ name, description, input_schema: schema }],
    tool_choice: { type: "auto" },
    messages: [{ role: "user", content }]
  };
  let j = await call(key, body);
  const got = (r) => (r.content || []).find((b) => b.type === "tool_use" && b.name === name);
  if (!got(j) && !(j.content || []).some((b) => b.type === "text" && /\{[\s\S]*\}/.test(b.text))) {
    // une seconde chance, en rappelant la consigne
    j = await call(key, { ...body, messages: [...body.messages, { role: "assistant", content: j.content && j.content.length ? j.content : [{ type: "text", text: "…" }] }, { role: "user", content: "Appelle maintenant l'outil " + name + " avec ta réponse." }] });
  }
  const use = (j.content || []).find((b) => b.type === "tool_use" && b.name === name);
  if (use && use.input && typeof use.input === "object") return use.input;
  // secours : un JSON dans le texte
  const t = (j.content || []).filter((b) => b.type === "text").map((b) => b.text).join("");
  const m = t.match(/\{[\s\S]*\}/);
  if (m) { try { return JSON.parse(m[0]); } catch (e) {} }
  if (j.stop_reason === "max_tokens") throw new AiError("format", "réponse trop longue");
  throw new AiError("format", "réponse illisible");
}

// schémas volontairement simples : une valeur absente s'écrit "" (chaîne vide)
const S = { str: { type: "string" }, strOrNull: { type: "string", description: "chaîne vide si inconnu" }, strList: { type: "array", items: { type: "string" } } };
const enumOrNull = (vals) => ({ type: "string", enum: [...vals, ""], description: "chaîne vide si sans objet" });
function itemSchema(withBox) {
  const p = {
    nom: { type: "string", description: "nom court et précis, 2 à 5 mots" },
    categorie: { type: "string", enum: CATS.map((x) => x.id) },
    accessoire: enumOrNull(ACC_TYPES.map((x) => x.id)),
    couleur: { type: "string", enum: Object.keys(COLORS) },
    motif: { type: "string", enum: ["uni", "motif"] },
    matiere: enumOrNull(MATERIALS.map((x) => x.id)),
    epaisseur: { type: "integer", enum: [1, 2, 3], description: "1 léger, 2 moyen, 3 chaud" },
    saisons: { type: "array", items: { type: "string", enum: SEASONS.map((x) => x.id) } },
    occasions: { type: "array", items: { type: "string", enum: OCCS.map((x) => x.id) } },
    styles: { type: "array", items: { type: "string", enum: STYLE_TAGS.map((x) => x.id) }, maxItems: 2 },
    pluie: { type: "string", enum: ["normal", "impermeable", "fragile"] },
    marque: { ...S.strOrNull, description: "seulement si un logo ou une étiquette est lisible" }
  };
  const req = ["nom", "categorie", "couleur", "motif", "epaisseur", "saisons", "occasions", "pluie"];
  if (withBox) { p.boite = { type: "array", items: { type: "number" }, minItems: 4, maxItems: 4, description: "[gauche, haut, droite, bas] en millièmes de l'image (0 à 1000)" }; req.unshift("boite"); }
  return { type: "object", properties: p, required: req };
}

export async function testKey(key) {
  await call(key, { model: AI_MODEL, max_tokens: 5, messages: [{ role: "user", content: "Réponds juste OK." }] });
}

const label = (list, id) => (list.find((x) => x.id === id) || {}).label || id;

function describeItem(it, day, num) {
  const d = daysBetween(it.lastWorn, day);
  const parts = [
    it.cat === "accessoire" ? "accessoire (" + label(ACC_TYPES, it.acc || "sac").toLowerCase() + ")" : label(CATS, it.cat).toLowerCase(),
    (COLORS[it.color] || ["?"])[0].toLowerCase(),
    it.pattern === "motif" ? "à motif" : "uni",
    ["", "léger", "épaisseur moyenne", "chaud"][it.warmth || 2],
    it.cat === "haut" ? (layerOf(it) === "base" ? "sous-couche" : isOpenLayer(it) ? "couche intermédiaire portée ouverte" : "couche intermédiaire") : null,
    it.material ? label(MATERIALS, it.material).toLowerCase() : null,
    (it.styles || []).length ? "style " + it.styles.map((s) => label(STYLE_TAGS, s).toLowerCase()).join("/") : null,
    "saisons " + (it.seasons || []).map((s) => label(SEASONS, s).toLowerCase()).join("/"),
    "occasions " + (it.occ || []).map((o) => label(OCCS, o).toLowerCase()).join("/"),
    it.rain === "impermeable" ? "imperméable" : it.rain === "fragile" ? "craint la pluie" : null,
    it.brand ? "marque " + it.brand : null,
        d === null ? "jamais porté" : d <= 0 ? "porté aujourd'hui" : "porté il y a " + d + " j"
  ].filter(Boolean);
  return `[${num}] ${it.name} : ${parts.join(", ")}`;
}

/**
 * Demande une tenue. Renvoie {ids, title, why:[], tip}.
 */
export async function askStylist(key, { items, ask = "", before = null, unavailable = [], ctx, weather, prefs, clashes = [], looks = [], loadLook, choices = [], liked = [], disliked = [], lessons = [], noPieces = [], worn = [], composed = [], current, loadImage }) {
  const homeOnly = (i) => (i.occ || []).length > 0 && i.occ.every((o) => o === "maison");
  let clean = items.filter((i) => !i.dirty && (ctx.occ === "maison" || !homeOnly(i)));
  // au-delà de 48 pièces, on garde celles de la saison et de l'occasion pour que la planche reste lisible
  if (clean.length > 48) {
    const fit = (i) => (!(i.seasons || []).length || i.seasons.includes(ctx.season)) && (!(i.occ || []).length || i.occ.includes(ctx.occ));
    // chacune des catégories à tour de rôle, les pièces oubliées d'abord : sinon ce sont toujours les mêmes 48
    const age = (i) => daysBetween(i.lastWorn, ctx.day) ?? 999;
    const plain = (t) => String(t || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
    const words = plain(ask + " " + ((before && before.ask) || "")).split(/[^a-z0-9]+/).filter((x) => x.length > 3);
    const shown = new Set((before && before.ids) || []);
    const cited = (i) => (shown.has(i.id) ? 10 : 0) + words.filter((x) => plain(i.name).includes(x.replace(/s$/, ""))).length; // les pièces dont tu parles passent devant
    const byCat = CATS.map((c) => clean.filter((i) => i.cat === c.id).sort((a, b) => cited(b) - cited(a) || fit(b) - fit(a) || age(b) - age(a)));
    const picked = [];
    for (let r = 0; picked.length < 48 && byCat.some((l) => l.length > r); r++) for (const l of byCat) if (l[r] && picked.length < 48) picked.push(l[r]);
    clean = picked;
  }
  startLog(ask ? "Tenues sur demande" : "Tenues", { pieces: clean.length, total: items.length });
  let sheet = null, sheetInfo = { drawn: 0, total: clean.length };
  if (loadImage) { try { sheet = await contactSheet(clean, loadImage, sheetInfo); } catch (e) { sheet = null; sheetInfo.error = String(e.message || e); } }
  if (curLog) curLog.photos = sheet ? (sheetInfo.drawn || 0) + " photo" + ((sheetInfo.drawn || 0) > 1 ? "s" : "") + " sur " + sheetInfo.total + " pièces" : "planche impossible" + (sheetInfo.error ? " (" + sheetInfo.error + ")" : "");
  const styleNames = STYLES.filter((s) => (prefs.styles || []).includes(s.id));
  const w = ctx.w;
  const weatherText = weather
    ? `ressenti ${Math.round(weather.morning.feels)}° à 8 h et ${Math.round(weather.afternoon.feels)}° à 15 h, ${weather.sky.toLowerCase()}, pluie ${weather.rainProb} %, vent ${weather.wind} km/h${weather.snow ? ", neige" : ""}`
    : `environ ${w.morning}° le matin et ${w.afternoon}° l'après-midi${w.rain ? ", pluie" : ""} (réglage manuel)`;

  const system = [
    "Tu es une styliste personnelle française, précise et bienveillante.",
    "Tu proposes TROIS tenues complètes et vraiment différentes, uniquement avec les pièces listées (numéros entre crochets), jamais avec des pièces inventées :",
    "- 1re « La sûre » : la plus juste et la plus facile pour ce jour ;",
    "- 2e « La plus osée » : plus de caractère (une couleur, une association inattendue, un niveau d'habillé différent), toujours dans les règles d'harmonie ;",
    "- 3e « La redécouverte » : construite autour d'une pièce peu ou pas portée depuis longtemps.",
    "DIVERSITÉ OBLIGATOIRE : les trois tenues ne doivent pas partager plus de deux pièces principales (haut, bas, robe, chaussures, veste ou manteau ; les accessoires ne comptent pas). Évite de simplement changer un accessoire ou une couleur : chaque proposition doit avoir une silhouette ou une association réellement différente. Si le dressing le permet, varie aussi le niveau d'habillé.",
    "Une tenue = un haut et un bas, ou une robe ; des chaussures s'il y en a ; une seule couche extérieure (veste OU manteau) si la météo le demande : manteau quand il fait froid, veste quand c'est doux. Tu peux superposer deux hauts : une sous-couche sous une couche intermédiaire.",
    "Jamais de short, bermuda ou jupe courte quand il fait moins de 16° le matin, même pour rester à la maison.",
    "SUPERPOSITIONS (layering) :",
    "- Une couche intermédiaire portée ouverte (gilet, cardigan, surchemise, sweat zippé) va TOUJOURS sur une sous-couche (t-shirt, chemise, col roulé fin) : jamais seule.",
    "- Par temps froid, superpose : sous-couche + couche intermédiaire + veste ou manteau. Un t-shirt marqué printemps-été se porte très bien en hiver sous un pull : c'est même le bon moyen de faire tourner les t-shirts.",
    "- Jamais deux couches intermédiaires (deux pulls) ni deux sous-couches ensemble ; la sous-couche est plus fine que ce qu'elle a par-dessus.",
    "- Quand une sous-couche dépasse (col, bas, poignets), elle compte dans les 3 couleurs : choisis-la neutre ou dans la même famille.",
    "Ajoute un à trois accessoires listés (sac, écharpe, bonnet, ceinture, bijou…) quand ils complètent bien la tenue ou que le froid les demande.",
    "Respecte strictement la météo, l'occasion et la saison. Une pièce dont la liste « occasions » est renseignée ne doit être utilisée que si elle contient l'occasion du jour ; si aucune combinaison complète n'est possible, choisis le compromis le plus proche et signale clairement la limite. Évite les pièces portées ces derniers jours et ne réutilise pas une tenue déjà portée ou refusée à l'identique.",
    ask ? "DEMANDE DU JOUR : la personne te dit ce qu'elle veut. C'est ta première priorité : les TROIS tenues doivent y répondre, chacune à sa façon. Elle passe avant l'occasion cochée, le style, la rotation, les goûts passés et, si elle le dit clairement, avant les règles d'harmonie. Seuls passent avant elle la météo (ni trop peu couverte, ni sans protection sous la pluie) et les associations à ne jamais proposer. Si elle nomme une pièce de la liste, mets-la dans les trois tenues ; si elle exclut une couleur ou une pièce, elle n'apparaît nulle part. Si une pièce demandée est indisponible ou si le dressing ne permet pas d'y répondre, dis-le dans « reponse » et propose le plus proche." : "",
    "RÈGLES D'HARMONIE, à respecter strictement :",
    "- 3 couleurs au maximum dans toute la tenue, neutres compris (noir, blanc, gris, beige, marine, marron, denim…), dont UNE seule couleur vive.",
    "- Les chaussures et le sac s'accordent avec le reste : pas une nouvelle couleur juste pour eux.",
    "- Pas de noir avec du marron ni du marine, sauf si c'est clairement voulu et élégant.",
    "- Un seul gilet ou cardigan : jamais deux mailles ouvertes l'une sur l'autre.",
    "- S'il pleut, la couche extérieure doit protéger (manteau, trench, imperméable, parka), pas un gilet en maille.",
    "- Si le dressing ne permet pas de respecter ces règles, choisis le meilleur compromis et dis-le franchement dans une raison.",
    "L'occasion « maison / travaux » désigne une tenue pour rester chez soi ou bricoler : confort avant tout, pièces de maison (pilou, vieux jean, sweat) bienvenues, pas besoin de manteau ni de style.",
    ({ leger: "Les styles et créatrices aimés donnent une touche discrète : chaque tenue doit contenir au moins un indice identifiable (couleur, matière, coupe, détail ou association). Ne force pas un total look.",
       fort: "PRIORITÉ AU STYLE : chacune des trois tenues doit être immédiatement identifiable comme fidèle aux styles et créatrices aimés. Cherche au moins deux indices concordants dans des pièces différentes (coupe, couleur, matière, détail ou association signature), sans inventer de vêtement. Si plusieurs styles sont sélectionnés, respecte chacun sans les mélanger artificiellement dans une même tenue : propose une interprétation cohérente. Le style passe après la météo et les règles de sécurité vestimentaire. Explique les indices précis.",
       equilibre: "Le style doit être lisible dans chaque tenue grâce à au moins deux indices concordants quand le dressing le permet (coupe, couleur, matière, détail ou association signature). Si plusieurs styles sont sélectionnés, privilégie une interprétation cohérente plutôt qu'un mélange forcé. Explique les indices précis." })[ctx.styleForce] || "Le style doit être lisible dans chaque tenue grâce à des indices concrets du dressing. Explique lesquels sans inventer de pièce.",
    "Les tenues réellement portées, composées à la main et aimées montrent le goût réel de la personne : reprends leurs associations de couleurs, de formes et de niveau d'habillé, sans les copier telles quelles. Tiens compte des raisons de refus.",
    "JUSTIFICATION DE STYLISTE : chaque raison doit être concrète et vérifiable dans le dressing ou le contexte du jour (ex. contraste précis, matière, coupe, rappel de couleur, chaleur adaptée, pièce longtemps délaissée). Évite les compliments vagues comme « très joli » ou « parfait ». N'invente jamais une matière, une coupe, une couleur ou une propriété absente des descriptions/photos.\n" +
    "Donne ta réponse avec l'outil proposer_tenues : pour chaque tenue, l'angle, les numéros des pièces, un titre de 4 à 6 mots, 2 à 4 raisons courtes et une astuce de portage (ou chaîne vide)." +
    (ask ? " Dans « reponse », réponds à la demande en une phrase de 25 mots maximum, en tutoyant la personne." : "")
  ].filter(Boolean).join("\n");

  const user = [
    `Jour : ${new Date(ctx.day + "T12:00:00").toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" })} (${label(SEASONS, ctx.season).toLowerCase()}).`,
    `Météo : ${weatherText}.`,
    `Occasion : ${label(OCCS, ctx.occ).toLowerCase()}${ctx.important ? ", jour important" : ""}${ctx.agenda && ctx.agenda.note ? " (" + ctx.agenda.note + ")" : ""}.`,
    ctx.mood ? `Envie du jour : ${ctx.mood === "couleur" ? "de la couleur" : ctx.mood}.` : "",
    styleNames.length ? "Styles et créatrices aimés :\n" + styleNames.map((s) => `- ${s.hint}`).join("\n") : "Aucun style précisé.",
    prefs.note ? `En ses mots : « ${prefs.note} »` : "",
    worn.length ? "Tenues réellement portées (son style réel, le meilleur indice) :\n" + worn.map((l) => "- " + l).join("\n") : "",
    composed.length ? "Tenues composées à la main par la personne :\n" + composed.map((l) => "- " + l).join("\n") : "",
    liked.length ? "Tenues aimées :\n" + liked.slice(0, 12).map((l) => "- " + l).join("\n") : "",
    disliked.length ? "Tenues refusées, avec la raison quand elle est connue (à ne pas reproposer) :\n" + disliked.slice(0, 12).map((l) => "- " + l).join("\n") : "",
    clashes.length ? "Associations à NE JAMAIS proposer (la personne les trouve mal assorties) :\n" + clashes.map((l) => "- " + l).join("\n") : "",
    choices.length ? "Ses choix parmi tes propositions précédentes (ce qu'elle préfère vraiment). Compare les pièces et les silhouettes retenues aux alternatives. Repère les préférences concrètes (couleurs, coupes, proportions, matières, niveau d'habillé). Une préférence répétée dans plusieurs choix est un signal fort ; un choix isolé est une piste à tester, pas une règle. Si les choix divergent, cherche ce qui dépend du contexte (météo, occasion, humeur) au lieu de conclure à une contradiction. Réutilise les préférences sans reproduire systématiquement le même look :\n" + choices.map((l) => "- " + l).join("\n") : "",
    lessons.length ? "Raisons de refus qui reviennent, à corriger en priorité : " + lessons.join(", ") + "." : "",
    noPieces.length ? "Pièces que la personne n'aime pas porter (à éviter sauf si indispensable) : " + noPieces.join(", ") + "." : "",
    before ? "Tes trois propositions précédentes" + (before.ask ? " (pour la demande « " + before.ask + " »)" : "") + ", que la personne veut ajuster ; garde ce qu'elle ne critique pas :\n" + before.list.join("\n") : "",
    ask ? "DEMANDE DU JOUR, à suivre en priorité : « " + ask + " »" : "",
    ask && unavailable.length ? "Pièces indisponibles en ce moment (ne pas les proposer) : " + unavailable.slice(0, 40).join(", ") + "." : "",
    current && !ask ? `L'appli proposait déjà : ${current}. Propose autre chose si tu peux faire mieux, sinon améliore-la.` : "",
    "Pièces disponibles (propres) :",
    clean.map((it, i) => describeItem(it, ctx.day, i + 1)).join("\n")
  ].filter(Boolean).join("\n\n");

  // looks d'inspiration : les 4 plus récents en image, les autres en description
  const lookImgs = [];
  if (loadLook) for (const l of looks.slice(0, 4)) { try { const b = await loadLook(l); if (b) lookImgs.push(await toJpegB64(b, 640)); } catch (e) {} }
  const lookText = looks.length ? "Looks d'inspiration que la personne aime" + (lookImgs.length ? " (les " + lookImgs.length + " premiers sont en photo ci-dessus, après la planche)" : "") + " : reprends leur esprit (couleurs, proportions, niveau d'habillé) avec ses propres pièces.\n" +
    looks.slice(0, 12).map((l, i) => "- Look " + (i + 1) + (l.desc ? " : " + l.desc : "") + (l.note ? " — ce qui lui plaît : « " + l.note + " »" : "")).join("\n") : "";
  const intro = (sheet ? "La première image est la planche photo de toutes les pièces disponibles : chaque photo porte le numéro de la pièce. Fie-toi aux photos pour les vraies couleurs, matières et formes ; la description écrite peut être imprécise.\n" : "") +
    (lookImgs.length ? "Les images suivantes sont des looks d'inspiration (pas ses vêtements).\n" : "");
  const userAll = [lookText, user].filter(Boolean).join("\n\n");
  const content = sheet || lookImgs.length
    ? [...(sheet ? [{ type: "image", source: { type: "base64", media_type: "image/jpeg", data: sheet } }] : []),
       ...lookImgs.map((d) => ({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: d } })),
       { type: "text", text: intro + "\n" + userAll }]
    : userAll;
  const tenueSchema = { type: "object", required: ["angle", "pieces", "titre", "pourquoi"], properties: {
    angle: { type: "string", enum: ["La sûre", "La plus osée", "La redécouverte"] },
    pieces: { type: "array", items: { type: "integer" }, description: "numéros des pièces choisies (entre crochets dans la liste)" },
    titre: S.str, pourquoi: { ...S.strList, maxItems: 5 }, conseil: S.str } };
  let out;
  try { out = await structured(key, {
    system, content, name: "proposer_tenues", description: "Propose trois tenues composées de pièces du dressing.", maxTokens: 4000,
    schema: { type: "object", required: ["tenues"], properties: { ...(ask ? { reponse: { ...S.str, description: "réponse à la demande, une phrase" } } : {}), tenues: { type: "array", minItems: 1, maxItems: 3, items: tenueSchema } } }
  }); }
  catch (e) { endLog(false, { err: (e.kind ? e.kind + " : " : "") + e.message, looks: lookImgs.length }); throw e; }
  // Lecture tolérante : le modèle renvoie parfois les tenues ou les numéros sous forme de texte
  // ("[3, 5, 8]", "3 - Pull marine", {"numero": 3}…). On accepte toutes ces formes.
  const norm = (x) => String(x).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim();
  const parseMaybe = (v) => { if (typeof v !== "string") return v; try { return JSON.parse(v); } catch (e) { return v; } };
  const oneId = (v) => {
    if (v && typeof v === "object") v = v.numero ?? v.num ?? v.n ?? v.piece ?? v.id ?? v.nom ?? v.name ?? "";
    if (typeof v === "number") return clean[v - 1] ? clean[v - 1].id : null;
    const t = String(v).trim();
    const m = t.match(/^\[?\s*(\d+)\s*\]?/); // "3", "[3]", "3 - Pull", "[3] Pull"
    if (m && clean[+m[1] - 1]) return clean[+m[1] - 1].id;
    const byId = clean.find((i) => i.id === t); if (byId) return byId.id;
    const n = norm(t.replace(/^\[?\d+\]?\s*[-:.)]?\s*/, ""));
    const byName = clean.find((i) => norm(i.name) === n) || (n.length > 3 ? clean.find((i) => norm(i.name).includes(n) || n.includes(norm(i.name))) : null);
    return byName ? byName.id : null;
  };
  const toList = (v) => { v = parseMaybe(v); if (Array.isArray(v)) return v; if (typeof v === "string") return v.match(/\d+/g) ? v.split(/[,;+\n]/) : [v]; return v != null ? [v] : []; };
  const toIds = (list) => [...new Set(toList(list).map(oneId).filter(Boolean))];
  const readOptions = (o) => {
    let t = parseMaybe(o && (o.tenues ?? o.tenue ?? o.propositions ?? o.outfits));
    if (t && !Array.isArray(t) && typeof t === "object") t = [t];
    const raw = Array.isArray(t) ? t.map(parseMaybe).filter((x) => x && typeof x === "object") : o && o.pieces ? [o] : [];
    const options = raw.map((t, i) => ({
      ids: toIds(t.pieces ?? t.pièces ?? t.numeros ?? t.ids),
      angle: String(t.angle || ["La sûre", "La plus osée", "La redécouverte"][i] || ""),
      title: String(t.titre || t.title || "La proposition de la styliste"),
      why: toList(t.pourquoi ?? t.raisons).filter(Boolean).map(String).slice(0, 5),
      tip: t.conseil ? String(t.conseil) : ""
    })).filter((x) => x.ids.length);
    return { raw, options };
  };
  let { raw, options } = readOptions(out);
  if (!options.length) {
    // une seconde chance, en rappelant précisément la forme attendue
    if (curLog) curLog.firstReply = JSON.stringify(out).slice(0, 400);
    try {
      const again = await structured(key, {
        system, name: "proposer_tenues", description: "Propose trois tenues composées de pièces du dressing.", maxTokens: 4000,
        content: (Array.isArray(content) ? content : [{ type: "text", text: content }]).concat([{ type: "text", text: "IMPORTANT : dans l'outil proposer_tenues, « tenues » est une liste, et « pieces » est une liste de NOMBRES entiers entre 1 et " + clean.length + " (les numéros entre crochets), par exemple [3, 12, 7, 21]." }]),
        schema: { type: "object", required: ["tenues"], properties: { ...(ask ? { reponse: { ...S.str, description: "réponse à la demande, une phrase" } } : {}), tenues: { type: "array", minItems: 1, maxItems: 3, items: tenueSchema } } }
      });
      ({ raw, options } = readOptions(again)); out = again;
      if (!options.length && curLog) curLog.reply = JSON.stringify(again).slice(0, 400);
    } catch (e) { if (curLog) curLog.reply = "relance impossible : " + e.message; }
  }
  const asked = raw.reduce((a, t) => a + toList(t.pieces).length, 0), kept = options.reduce((a, o) => a + o.ids.length, 0);
  if (!options.length) { endLog(false, { err: "aucune pièce reconnue dans la réponse", looks: lookImgs.length, reply: (curLog && curLog.reply) || JSON.stringify(out).slice(0, 400) }); throw new AiError("format", "aucune pièce reconnue"); }
  endLog(true, { looks: lookImgs.length, result: options.length + " proposition" + (options.length > 1 ? "s" : ""), dropped: Math.max(0, asked - kept) });
  return { options, answer: ask && typeof out.reponse === "string" ? out.reponse.trim().slice(0, 300) : "", ...options[0] };
}

// ---------------- reconnaissance par photo ----------------
async function toJpegB64(blob, max = 900) {
  const bmp = window.createImageBitmap ? await createImageBitmap(blob) : await new Promise((res, rej) => { const u = URL.createObjectURL(blob); const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = u; });
  const r = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const c = document.createElement("canvas");
  c.width = Math.round(bmp.width * r); c.height = Math.round(bmp.height * r);
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, c.width, c.height); // fond blanc sous une photo détourée
  ctx.drawImage(bmp, 0, 0, c.width, c.height);
  const out = await new Promise((res) => c.toBlob(res, "image/jpeg", 0.85));
  const buf = new Uint8Array(await out.arrayBuffer());
  let s = ""; for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
  return btoa(s);
}

async function askVision(key, blob, system, text, { maxTokens = 1200, size = 900, name, schema, description = "" } = {}) {
  const data = await toJpegB64(blob, size);
  const KIND = { decrire_vetement: "Reconnaître un vêtement", lire_etiquette: "Lire une étiquette", decrire_look: "Décrire un look", lire_fiche_produit: "Capture de boutique", lister_vetements: "Plusieurs vêtements" };
  startLog(KIND[name] || name, { photos: "1" });
  try { const r = await structured(key, { system, name, schema, description, maxTokens, content: [{ type: "image", source: { type: "base64", media_type: "image/jpeg", data } }, { type: "text", text }] }); endLog(true); return r; }
  catch (e) { endLog(false, { err: (e.kind ? e.kind + " : " : "") + e.message }); throw e; }
}

const ids = (list) => list.map((x) => x.id).join(", ");

/** Reconnaît un vêtement sur une photo et remplit la fiche. */
export async function recognizeItem(key, blob) {
  const system = "Tu catalogues des vêtements pour un dressing en ligne. Tu réponds uniquement en JSON strict, en français, sans texte autour.";
  const text = [
    "Décris ce vêtement (ou accessoire) photographié.",
    "Réponds avec ce JSON, en utilisant UNIQUEMENT les valeurs proposées entre crochets :",
    "{",
    '"nom": "nom court et précis, 2 à 5 mots, ex. « Cardigan en grosse maille écru »",',
    `"categorie": [${ids(CATS)}],`,
    `"accessoire": [${ids(ACC_TYPES)}] ou null,`,
    `"couleur": [${Object.keys(COLORS).join(", ")}],`,
    '"motif": ["uni", "motif"],',
    `"matiere": [${ids(MATERIALS)}] ou null,`,
    '"epaisseur": [1 = léger, 2 = moyen, 3 = chaud],',
    `"saisons": liste parmi [${ids(SEASONS)}],`,
    `"occasions": liste parmi [${ids(OCCS)}],`,
    `"styles": liste de 0 à 2 parmi [${ids(STYLE_TAGS)}],`,
    '"pluie": ["normal", "impermeable", "fragile"] (fragile = daim, soie, toile claire…),',
    '"marque": la marque seulement si un logo ou une étiquette est lisible sur la photo, sinon null',
    "}",
    "Si la photo ne montre pas un vêtement, réponds {\"erreur\": \"pas un vêtement\"}."
  ].join("\n");
  const sch = itemSchema(false);
  sch.properties.erreur = { ...S.strOrNull, description: "« pas un vêtement » si la photo ne montre pas de vêtement, sinon null" };
  sch.required = [];
  const r = await askVision(key, blob, system, text + "\nRéponds avec l'outil decrire_vetement.", { name: "decrire_vetement", schema: sch, description: "Décrit le vêtement photographié." });
  if (r.erreur && !r.nom) throw new AiError("notcloth", r.erreur);
  return normalizeItem(r);
}

function normalizeItem(r) {
  const one = (v, list) => (list.some((x) => (x.id ?? x) === v) ? v : null);
  const many = (v, list) => (Array.isArray(v) ? v.filter((x) => list.some((y) => y.id === x)) : []);
  return {
    name: typeof r.nom === "string" ? r.nom.slice(0, 60) : "",
    cat: one(r.categorie, CATS),
    acc: one(r.accessoire, ACC_TYPES),
    color: Object.keys(COLORS).includes(r.couleur) ? r.couleur : null,
    pattern: r.motif === "motif" ? "motif" : r.motif === "uni" ? "uni" : null,
    material: one(r.matiere, MATERIALS),
    warmth: [1, 2, 3].includes(+r.epaisseur) ? +r.epaisseur : null,
    seasons: many(r.saisons, SEASONS),
    occ: many(r.occasions, OCCS),
    styles: many(r.styles, STYLE_TAGS).slice(0, 2),
    rain: ["normal", "impermeable", "fragile"].includes(r.pluie) ? r.pluie : null,
    brand: typeof r.marque === "string" && r.marque.trim() ? r.marque.trim().slice(0, 40) : null
  };
}

/** Lit une étiquette : marque, taille, composition, entretien. */
export async function readLabel(key, blob) {
  const system = "Tu lis des étiquettes de vêtements. Tu réponds uniquement en JSON strict, en français, sans texte autour. Tu n'inventes rien : ce qui n'est pas lisible vaut null.";
  const text = [
    "Lis cette étiquette de vêtement et réponds avec ce JSON :",
    "{",
    '"marque": "nom de la marque" ou null,',
    '"taille": "taille telle qu\'écrite (ex. M, 38, 42 EU)" ou null,',
    '"composition": [{"matiere": "laine", "pourcentage": 70}, …] (traduire en français, matière principale d\'abord) ou [],',
    '"entretien": ["Lavage à 30°", "Pas de sèche-linge", …] (traduire les symboles en phrases courtes) ou []',
    "}",
    "Si ce n'est pas une étiquette lisible, réponds {\"erreur\": \"étiquette illisible\"}."
  ].join("\n");
  const r = await askVision(key, blob, system, text + "\nRéponds avec l'outil lire_etiquette.", { name: "lire_etiquette", description: "Ce qui est lisible sur l'étiquette.", schema: {
    type: "object", properties: {
      marque: S.strOrNull, taille: S.strOrNull,
      composition: { type: "array", items: { type: "object", properties: { matiere: S.str, pourcentage: { type: "number", description: "0 si non indiqué" } }, required: ["matiere"] } },
      entretien: S.strList, erreur: { ...S.strOrNull, description: "« étiquette illisible » si rien n'est lisible" }
    } } });
  if (r.erreur && !r.marque && !(r.composition || []).length) throw new AiError("unreadable", r.erreur);
  const comp = Array.isArray(r.composition) ? r.composition.filter((c) => c && c.matiere).map((c) => ({ m: String(c.matiere).toLowerCase(), p: +c.pourcentage || null })) : [];
  return {
    brand: typeof r.marque === "string" && r.marque.trim() ? r.marque.trim().slice(0, 40) : null,
    size: typeof r.taille === "string" && r.taille.trim() ? r.taille.trim().slice(0, 20) : null,
    composition: comp,
    care: Array.isArray(r.entretien) ? r.entretien.filter((x) => typeof x === "string").map((x) => x.slice(0, 60)).slice(0, 8) : []
  };
}

/** Composition → matière de la fiche + épaisseur conseillée. */
export function materialFromComposition(comp) {
  if (!comp || !comp.length) return {};
  const main = comp[0].m;
  const map = [["cachemire", "maille"], ["mohair", "maille"], ["alpaga", "maille"], ["laine", "laine"], ["lin", "lin"], ["soie", "soie"], ["cuir", "cuir"], ["daim", "daim"], ["velours", "velours"], ["coton", "coton"], ["polyester", "technique"], ["polyamide", "technique"], ["nylon", "technique"], ["élasthanne", "technique"], ["viscose", "soie"]];
  const hit = map.find(([w]) => main.includes(w));
  const wool = comp.filter((c) => /laine|cachemire|mohair|alpaga/.test(c.m)).reduce((a, c) => a + (c.p || 0), 0);
  return { material: hit ? hit[1] : null, warmth: wool >= 50 ? 3 : main.includes("lin") ? 1 : null };
}

/** Plusieurs vêtements sur une même photo (penderie, pile, lit) : liste + position de chacun. */
export async function detectMany(key, blob) {
  const system = "Tu catalogues des vêtements pour un dressing en ligne. Tu réponds uniquement en JSON strict, en français, sans texte autour.";
  const text = [
    "Liste TOUS les vêtements et accessoires distincts visibles sur cette photo (penderie, pile ou vêtements étalés), au maximum 30.",
    "Ignore les cintres, meubles, personnes et objets qui ne sont pas des vêtements. Ne compte pas deux fois la même pièce.",
    "Pour chaque pièce, donne sa position dans l'image : \"boite\": [gauche, haut, droite, bas] en millièmes de la largeur et de la hauteur (0 à 1000), en englobant la partie visible de la pièce.",
    "Réponds avec ce JSON :",
    '{"pieces": [{',
    '"boite": [g, h, d, b],',
    '"nom": "nom court et précis, 2 à 5 mots",',
    `"categorie": [${ids(CATS)}], "accessoire": [${ids(ACC_TYPES)}] ou null,`,
    `"couleur": [${Object.keys(COLORS).join(", ")}], "motif": ["uni", "motif"],`,
    `"matiere": [${ids(MATERIALS)}] ou null, "epaisseur": 1 | 2 | 3,`,
    `"saisons": [${ids(SEASONS)}], "occasions": [${ids(OCCS)}], "styles": 0 à 2 parmi [${ids(STYLE_TAGS)}],`,
    '"pluie": "normal" | "impermeable" | "fragile", "marque": si lisible sinon null',
    "}]}",
    "Si aucun vêtement n'est visible, réponds {\"pieces\": []}."
  ].join("\n");
  const r = await askVision(key, blob, system, text + "\nRéponds avec l'outil lister_vetements.", { maxTokens: 8000, size: 1400, name: "lister_vetements", description: "Liste des vêtements visibles et leur position.",
    schema: { type: "object", required: ["pieces"], properties: { pieces: { type: "array", maxItems: 30, items: itemSchema(true) } } } });
  const list = Array.isArray(r.pieces) ? r.pieces : [];
  return list.slice(0, 30).map((p) => {
    const b = Array.isArray(p.boite) && p.boite.length === 4 ? p.boite.map((v) => Math.max(0, Math.min(1000, +v || 0)) / 1000) : null;
    const box = b && b[2] > b[0] && b[3] > b[1] ? b : null;
    return { ...normalizeItem(p), box };
  }).filter((x) => x.name || x.cat);
}

/** Planche contact : toutes les pièces en vignettes numérotées, sur une seule image. */
async function contactSheet(items, loadImage, info = {}) {
  const n = items.length; if (!n) return null;
  const cols = n <= 12 ? 4 : n <= 30 ? 5 : 6;
  const cell = 230, pad = 8, rows = Math.ceil(n / cols);
  const c = document.createElement("canvas");
  c.width = cols * cell; c.height = rows * cell;
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, c.width, c.height);
  const blobs = await Promise.all(items.map((it) => loadImage(it).catch(() => null)));
  for (let i = 0; i < n; i++) {
    const it = items[i], x = (i % cols) * cell, y = Math.floor(i / cols) * cell;
    ctx.strokeStyle = "#dddddd"; ctx.strokeRect(x + 0.5, y + 0.5, cell - 1, cell - 1);
    let drawn = false;
    if (blobs[i]) {
      try {
        const bmp = await createImageBitmap(blobs[i]);
        const r = Math.min((cell - 2 * pad) / bmp.width, (cell - 2 * pad - 22) / bmp.height);
        const w = bmp.width * r, h = bmp.height * r;
        ctx.drawImage(bmp, x + (cell - w) / 2, y + pad + (cell - 2 * pad - 22 - h) / 2, w, h);
        drawn = true; info.drawn = (info.drawn || 0) + 1;
      } catch (e) {}
    }
    if (!drawn) {
      // pas de photo : une pastille de la couleur indiquée
      ctx.fillStyle = (COLORS[it.color] || COLORS.gris)[1];
      ctx.fillRect(x + cell / 2 - 50, y + 50, 100, 100);
      ctx.strokeStyle = "#999"; ctx.strokeRect(x + cell / 2 - 50.5, y + 49.5, 101, 101);
    }
    ctx.fillStyle = "#222"; ctx.font = "15px sans-serif"; ctx.textAlign = "center";
    ctx.fillText(it.name.length > 26 ? it.name.slice(0, 25) + "…" : it.name, x + cell / 2, y + cell - 10);
    ctx.textAlign = "left";
    // numéro bien visible
    ctx.fillStyle = "#111"; ctx.beginPath(); ctx.arc(x + 22, y + 22, 18, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = "#fff"; ctx.font = "bold 18px sans-serif"; ctx.textAlign = "center"; ctx.fillText(String(i + 1), x + 22, y + 28); ctx.textAlign = "left";
  }
  const out = await new Promise((res) => c.toBlob(res, "image/jpeg", 0.8));
  return toJpegB64(out, 1568);
}

/** Décrit un look d'inspiration en une phrase, pour que la styliste s'en souvienne sans renvoyer l'image. */
export async function describeLook(key, blob) {
  const out = await askVision(key, blob,
    "Tu es une styliste. On te montre un look qui plaît à la personne (capture d'Instagram, photo de magazine…). Décris-le en français, de façon utile pour recomposer cet esprit avec d'autres vêtements.",
    "Décris ce look avec l'outil decrire_look.",
    { size: 768, maxTokens: 800, name: "decrire_look", description: "Décrit un look d'inspiration.",
      schema: { type: "object", required: ["resume"], properties: {
        resume: { type: "string", description: "une phrase de 25 mots maximum : les pièces, les couleurs, les proportions et l'esprit (ex. « Pull crème oversize, jean droit brut, mocassins marron : chic décontracté, palette neutre chaude »)" } } } });
  return String(out.resume || "").trim();
}

/**
 * Bilan du dressing : pièces orphelines, doublons, pièces à ressortir, à questionner, achats utiles.
 * items : toutes les pièces (avec wears = nombre de ports sur 6 mois).
 */
export async function auditWardrobe(key, { items, prefs, looks = [], loadImage, day }) {
  const list = items.slice(0, 150); // la planche photo montre les 48 premières, la liste les décrit toutes
  let sheet = null;
  if (loadImage) { try { sheet = await contactSheet(list.slice(0, 48), loadImage); } catch (e) { sheet = null; } }
  const styleNames = STYLES.filter((s) => (prefs.styles || []).includes(s.id));
  const system = [
    "Tu es une styliste personnelle française, franche et bienveillante. Tu fais le bilan complet d'un dressing.",
    "Tu raisonnes en tenues : une pièce utile se combine avec plusieurs autres en respectant l'harmonie (3 couleurs maximum, une seule couleur vive, pas de noir avec marron ou marine sauf si voulu).",
    "Tu ne cites que des pièces de la liste, par leur numéro entre crochets. Sois concret et bref : une phrase par point.",
    "Réponds avec l'outil bilan_dressing."
  ].join("\n");
  const user = [
    styleNames.length ? "Styles et créatrices aimés :\n" + styleNames.map((s) => "- " + s.hint).join("\n") : "",
    prefs.note ? "En ses mots : « " + prefs.note + " »" : "",
    looks.length ? "Looks d'inspiration aimés :\n" + looks.slice(0, 12).map((l) => "- " + (l.desc || "look") + (l.note ? " (ce qui plaît : " + l.note + ")" : "")).join("\n") : "",
    "Pièces du dressing (avec le nombre de fois portées sur les 6 derniers mois) :",
    list.map((it, i) => describeItem(it, day, i + 1) + ", portée " + (it.wears || 0) + " fois en 6 mois" + (it.dirty ? ", au sale" : "")).join("\n")
  ].filter(Boolean).join("\n\n");
  const content = sheet
    ? [{ type: "image", source: { type: "base64", media_type: "image/jpeg", data: sheet } }, { type: "text", text: "Planche photo des pièces (numérotées). Fie-toi aux photos pour les vraies couleurs.\n\n" + user }]
    : user;
  const ref = { type: "object", required: ["piece", "raison"], properties: { piece: { type: "integer" }, raison: S.str, idee: { type: "string", description: "une idée concrète (tenue, retouche) ou chaîne vide" } } };
  startLog("Bilan du dressing", { pieces: list.length, photos: sheet ? "planche" : "sans planche" });
  let out;
  try { out = await structured(key, {
    system, content, name: "bilan_dressing", description: "Bilan du dressing.", maxTokens: 4000,
    schema: { type: "object", required: ["resume", "palette", "orphelines", "doublons", "a_ressortir", "a_questionner", "achats"], properties: {
      resume: { type: "string", description: "2 ou 3 phrases : l'identité de ce dressing, ses forces, son principal manque" },
      palette: { type: "string", description: "la palette de couleurs dominante, en une phrase" },
      orphelines: { type: "array", maxItems: 6, items: ref, description: "pièces qui vont avec très peu d'autres pièces" },
      doublons: { type: "array", maxItems: 4, items: { type: "object", required: ["pieces", "raison"], properties: { pieces: { type: "array", items: { type: "integer" } }, raison: S.str } }, description: "pièces qui font presque le même rôle" },
      a_ressortir: { type: "array", maxItems: 5, items: ref, description: "bonnes pièces peu portées, avec une idée de tenue pour les ressortir" },
      a_questionner: { type: "array", maxItems: 5, items: ref, description: "pièces jamais ou très peu portées qui ne collent pas au style : à donner, vendre ou retoucher" },
      achats: { type: "array", maxItems: 5, items: { type: "object", required: ["piece", "pourquoi"], properties: { piece: { type: "string", description: "la pièce à acheter, précise (ex. « pantalon droit en laine gris anthracite »)" }, pourquoi: S.str, priorite: { type: "integer", enum: [1, 2, 3], description: "1 = le plus utile" } } }, description: "achats qui créeraient le plus de tenues ou rapprocheraient des looks aimés" }
    } }
  }); }
  catch (e) { endLog(false, { err: (e.kind ? e.kind + " : " : "") + e.message }); throw e; }
  endLog(true);
  const id = (n) => { const k = parseInt(n, 10); return list[k - 1] ? list[k - 1].id : null; };
  const refs = (arr) => (Array.isArray(arr) ? arr : []).map((r) => ({ id: id(r.piece), why: String(r.raison || ""), idea: String(r.idee || "") })).filter((r) => r.id);
  return {
    summary: String(out.resume || ""), palette: String(out.palette || ""),
    orphans: refs(out.orphelines), toWear: refs(out.a_ressortir), toQuestion: refs(out.a_questionner),
    dupes: (Array.isArray(out.doublons) ? out.doublons : []).map((d) => ({ ids: (d.pieces || []).map(id).filter(Boolean), why: String(d.raison || "") })).filter((d) => d.ids.length > 1),
    buys: (Array.isArray(out.achats) ? out.achats : []).map((a) => ({ what: String(a.piece || ""), why: String(a.pourquoi || ""), prio: +a.priorite || 2 })).filter((a) => a.what).sort((a, b) => a.prio - b.prio)
  };
}

/** Lit une capture d'écran de fiche produit (site marchand, Vinted…) : le vêtement, sa marque, son prix, la boutique, et où est la photo du produit. */
export async function readShopScreenshot(key, blob) {
  const sch = itemSchema(true);
  sch.properties.prix = { type: "number", description: "prix affiché en euros (le prix soldé s'il y en a un), 0 si aucun prix" };
  sch.properties.boutique = { ...S.strOrNull, description: "nom du site ou de la boutique (Zara, Vinted, Sézane…), chaîne vide si inconnu" };
  sch.properties.marque = { ...S.strOrNull, description: "marque du vêtement, écrite sur la page, chaîne vide si absente" };
  sch.properties.erreur = { ...S.strOrNull, description: "« pas une fiche produit » si l'image ne montre pas de vêtement à vendre, sinon chaîne vide" };
  sch.required = [];
  const r = await askVision(key, blob,
    "Tu lis des captures d'écran de boutiques en ligne pour remplir la fiche d'un dressing. Tu réponds en français, avec les valeurs proposées uniquement.",
    "Voici une capture d'écran d'une fiche produit. Décris le vêtement principal mis en vente, lis sa marque, son prix et la boutique, et donne la boîte qui entoure la photo principale du vêtement (sans le texte ni les boutons). Réponds avec l'outil lire_fiche_produit.",
    { size: 1400, maxTokens: 1500, name: "lire_fiche_produit", schema: sch, description: "Lit une fiche produit." });
  if (r.erreur && !r.nom) throw new AiError("notcloth", r.erreur);
  const out = normalizeItem(r);
  const b = Array.isArray(r.boite) && r.boite.length === 4 ? r.boite.map((v) => Math.max(0, Math.min(1000, +v || 0)) / 1000) : null;
  out.box = b && b[2] - b[0] > 0.05 && b[3] - b[1] > 0.05 ? b : null;
  out.price = +r.prix > 0 ? Math.round(+r.prix * 100) / 100 : null;
  out.shop = typeof r.boutique === "string" && r.boutique.trim() ? r.boutique.trim().slice(0, 40) : null;
  return out;
}

/**
 * Étiquettes de style (et matière) pour tout le dressing, à partir de la planche photo.
 * Par lots de 40 pièces. Renvoie [{id, styles:[], material}].
 */
export async function tagWardrobe(key, items, loadImage, onProgress) {
  const out = [];
  for (let start = 0; start < items.length; start += 40) {
    const batch = items.slice(start, start + 40);
    if (onProgress) onProgress(start, items.length);
    startLog("Styles des pièces", { pieces: batch.length });
    let sheet = null; const info = { drawn: 0, total: batch.length };
    try { sheet = await contactSheet(batch, loadImage, info); } catch (e) { sheet = null; }
    if (curLog) curLog.photos = sheet ? info.drawn + " photo" + (info.drawn > 1 ? "s" : "") + " sur " + info.total + " pièces" : "sans planche";
    const tags = STYLE_TAGS.map((t) => t.id + " (" + t.label + ")").join(", ");
    const text = [
      "Voici des pièces d'un dressing, numérotées comme sur la planche photo.",
      "Pour CHAQUE pièce, donne 1 ou 2 étiquettes de style parmi : " + tags + ", et sa matière principale si elle se voit (sinon chaîne vide).",
      "Choisis d'après l'allure réelle de la pièce sur la photo (coupe, matière, détails), pas seulement d'après son nom. Une pièce basique et polyvalente est « decontracte » ou « classique ».",
      "",
      batch.map((it, i) => "[" + (i + 1) + "] " + it.name + " (" + label(CATS, it.cat) + ", " + (COLORS[it.color] || [it.color])[0] + ")").join("\n")
    ].join("\n");
    const content = sheet ? [{ type: "image", source: { type: "base64", media_type: "image/jpeg", data: sheet } }, { type: "text", text }] : text;
    let r;
    try {
      r = await structured(key, {
        system: "Tu es une styliste qui range un dressing. Tu réponds avec l'outil etiqueter_pieces.", content, name: "etiqueter_pieces", description: "Étiquettes de style des pièces.", maxTokens: 4000,
        schema: { type: "object", required: ["pieces"], properties: { pieces: { type: "array", items: { type: "object", required: ["numero", "styles"], properties: {
          numero: { type: "integer" }, styles: { type: "array", items: { type: "string", enum: STYLE_TAGS.map((t) => t.id) }, minItems: 1, maxItems: 2 },
          matiere: enumOrNull(MATERIALS.map((x) => x.id)) } } } } }
      });
    } catch (e) { endLog(false, { err: (e.kind ? e.kind + " : " : "") + e.message }); throw e; }
    let list = r.pieces; if (typeof list === "string") { try { list = JSON.parse(list); } catch (e) { list = []; } }
    let n = 0;
    for (const p of Array.isArray(list) ? list : []) {
      const it = batch[parseInt(p.numero, 10) - 1]; if (!it) continue;
      let st = p.styles; if (typeof st === "string") st = st.split(/[,\s]+/);
      st = (Array.isArray(st) ? st : []).filter((x) => STYLE_TAGS.some((t) => t.id === x)).slice(0, 2);
      if (!st.length) continue;
      out.push({ id: it.id, styles: st, material: MATERIALS.some((m) => m.id === p.matiere) ? p.matiere : null }); n++;
    }
    endLog(true, { result: n + " pièce" + (n > 1 ? "s" : "") + " étiquetée" + (n > 1 ? "s" : "") });
  }
  return out;
}
