import test from "node:test";
import assert from "node:assert/strict";
import { seasonOf, warmthFor, daysBetween, isBareLegs, comboKey, checkOutfit } from "../js/engine.js";
import { emptyDoc, merge } from "../js/store.js";
import { styleScore } from "../js/styles.js";
import { COLORS } from "../js/catalog.js";

const ctx = (overrides = {}) => ({
  day: "2026-01-15", season: "hiver", occ: "quotidien", mood: "",
  w: { morning: 5, afternoon: 7, rain: false, snow: false, wind: 0 },
  ...overrides
});
const item = (id, cat, extra = {}) => ({
  id, name: id, cat, color: "noir", pattern: "uni", warmth: 2,
  seasons: ["automne", "hiver"], occ: ["quotidien"], ...extra
});


test("formatStylistChoices turns selected and rejected looks into readable learning signals", async () => {
  const { formatStylistChoices } = await import("../js/ai.js");
  const items = [
    item("silk-shirt", "haut", { name: "Chemise en soie" }),
    item("wide-trousers", "bas", { name: "Pantalon large" }),
    item("hoodie", "haut", { name: "Sweat à capuche" }),
    item("jeans", "bas", { name: "Jean brut" })
  ];
  const lines = formatStylistChoices([
    { key: "silk-shirt|wide-trousers", angle: "La plus osée", rejected: [["hoodie", "jeans"]] },
    { key: "missing-id", angle: "La sûre", rejected: [] }
  ], items);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /Chemise en soie \+ Pantalon large/);
  assert.match(lines[0], /préférée à : Sweat à capuche \+ Jean brut/);
  assert.match(lines[0], /la plus osée/);
});

test("formatStylistChoices safely ignores malformed legacy entries", async () => {
  const { formatStylistChoices } = await import("../js/ai.js");
  const items = [item("coat", "manteau", { name: "Manteau camel" })];
  const lines = formatStylistChoices([
    null,
    "ancienne entrée",
    { key: "coat", angle: 42, rejected: "not-an-array", over: "not-an-array", context: null },
    { key: "unknown-id", rejected: [["coat"]] }
  ], items);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /Manteau camel/);
  assert.match(lines[0], /proposition/);
});

test("formatStylistChoices preserves the context in which a look was chosen", async () => {
  const { formatStylistChoices } = await import("../js/ai.js");
  const items = [item("coat", "manteau", { name: "Manteau camel" })];
  const lines = formatStylistChoices([{
    key: "coat", angle: "La sûre", rejected: [],
    context: {
      occ: "travail", season: "hiver", mood: "sobre",
      styles: ["classique"], styleForce: "fort",
      morning: 3, afternoon: 7, rain: true, important: true, wind: 35, snow: true, liveWeather: false
    }
  }], items);
  assert.match(lines[0], /occasion travail/);
  assert.match(lines[0], /saison hiver/);
  assert.match(lines[0], /envie sobre/);
  assert.match(lines[0], /styles classique/);
  assert.match(lines[0], /matin 3°/);
  assert.match(lines[0], /après-midi 7°/);
  assert.match(lines[0], /vent 35 km\/h/);
  assert.match(lines[0], /neige/);
  assert.match(lines[0], /météo renseignée manuellement/);
  assert.match(lines[0], /pluie/);
  assert.match(lines[0], /journée importante/);
});

test("formatStylistChoices limits context to the eight latest choices and supports legacy history", async () => {
  const { formatStylistChoices } = await import("../js/ai.js");
  const items = Array.from({ length: 10 }, (_, i) => item("piece-" + i, "haut", { name: "Pièce " + i }));
  const history = items.map((piece, i) => ({
    key: piece.id, angle: "La sûre", over: ["La plus osée", "La redécouverte"], t: i
  }));
  const lines = formatStylistChoices(history, items);
  assert.equal(lines.length, 8);
  assert.match(lines[0], /Pièce 9/);
  assert.match(lines.at(-1), /Pièce 2/);
  assert.match(lines[0], /préférée à : la plus osée \/ la redécouverte/);
});

test("seasonOf uses weather-season boundaries", () => {
  assert.equal(seasonOf("2026-02-28"), "hiver");
  assert.equal(seasonOf("2026-03-01"), "printemps");
  assert.equal(seasonOf("2026-06-01"), "ete");
  assert.equal(seasonOf("2026-09-01"), "automne");
  assert.equal(seasonOf("2026-12-01"), "hiver");
});

test("warmthFor handles thresholds and missing temperature", () => {
  assert.equal(warmthFor(null), 2);
  assert.equal(warmthFor(8.9), 3);
  assert.equal(warmthFor(9), 2);
  assert.equal(warmthFor(18.9), 2);
  assert.equal(warmthFor(19), 1);
});

test("daysBetween compares calendar days, not elapsed hours", () => {
  assert.equal(daysBetween(null, "2026-01-15"), null);
  assert.equal(daysBetween("2026-01-14T23:55:00Z", "2026-01-15"), 1);
  assert.equal(daysBetween("2026-01-01", "2026-01-15"), 14);
});

test("bare-leg detection is accent-insensitive and category-limited", () => {
  assert.equal(isBareLegs(item("short en jean", "bas")), true);
  assert.equal(isBareLegs(item("Mini-jupe", "bas")), true);
  assert.equal(isBareLegs(item("pantalon", "bas")), false);
  assert.equal(isBareLegs(item("short", "haut")), false);
});

test("comboKey is independent of piece order", () => {
  assert.equal(comboKey([{id:"b"}, {id:"a"}]), "a|b");
  assert.equal(comboKey([{id:"a"}, {id:"b"}]), "a|b");
});

test("merge keeps the most recently updated version of each item", () => {
  const local = { ...emptyDoc(), items: [item("same","haut",{name:"local newer",updatedAt:20}), item("local","bas",{updatedAt:5})] };
  const remote = { ...emptyDoc(), items: [item("same","haut",{name:"remote older",updatedAt:10}), item("remote","robe",{updatedAt:7})] };
  const result = merge(local, remote);
  assert.equal(result.items.find(x => x.id === "same").name, "local newer");
  assert.deepEqual(new Set(result.items.map(x => x.id)), new Set(["same","local","remote"]));
});

test("merge resolves timestamped feedback and caps history", () => {
  const history = Array.from({length: 410}, (_, i) => ({id:String(i), day:"2026-01-01", t:i}));
  const local = { ...emptyDoc(), feedback:{look:{v:1,t:30}}, history };
  const remote = { ...emptyDoc(), feedback:{look:{v:-1,t:20}} };
  const result = merge(local, remote);
  assert.equal(result.feedback.look.v, 1);
  assert.equal(result.history.length, 400);
});

test("checkOutfit catches missing essentials and unsafe cold-weather outfit", () => {
  const issues = checkOutfit([item("t-shirt","haut")], ctx(), {});
  assert.ok(issues.some(x => x.includes("pas de chaussures")));
  assert.ok(issues.some(x => x.includes("pas de veste ni de manteau")));
});

test("checkOutfit flags open cardigan without a base layer and duplicate outerwear", () => {
  const pieces = [
    item("cardigan", "haut", {name:"Cardigan"}),
    item("veste", "veste"),
    item("manteau", "manteau"),
    item("jean", "bas"),
    item("boots", "chaussures")
  ];
  const issues = checkOutfit(pieces, ctx({w:{morning:16,afternoon:18,rain:false,snow:false,wind:0}}), {});
  assert.ok(issues.some(x => x.includes("porté sans rien dessous")));
  assert.ok(issues.some(x => x.includes("veste et manteau ensemble")));
});


test("Sync retries a GitHub write conflict and then confirms the save", async () => {
  const { Sync } = await import("../js/store.js");
  const { GitHubError } = await import("../js/github.js");
  const values = new Map();
  globalThis.localStorage = {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key)
  };
  globalThis.window = { addEventListener() {}, removeEventListener() {} };
  let reads = 0, writes = 0;
  const repo = {
    async getJson() { reads++; return { data: emptyDoc(), sha: "remote-sha" }; },
    async putJson() {
      writes++;
      if (writes === 1) throw new GitHubError(409, "concurrent update");
      return "saved-sha";
    }
  };
  const statuses = [];
  const sync = new Sync({ id: "test-profile" }, {
    repo, onData() {}, onStatus: (state, message) => statuses.push({ state, message })
  });
  sync.doc.items.push(item("local-piece", "haut"));
  sync.pending = true;
  sync.localSaved = true;
  try {
    await sync.sync();
    assert.equal(reads, 2);
    assert.equal(writes, 2);
    assert.equal(sync.pending, false);
    assert.equal(sync.sha, "saved-sha");
    assert.equal(statuses.at(-1).state, "ok");
  } finally {
    sync.destroy();
    delete globalThis.window;
    delete globalThis.localStorage;
  }
});

test("Sync leaves changes pending after four consecutive write conflicts", async () => {
  const { Sync } = await import("../js/store.js");
  const { GitHubError } = await import("../js/github.js");
  const values = new Map();
  globalThis.localStorage = {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key)
  };
  globalThis.window = { addEventListener() {}, removeEventListener() {} };
  let reads = 0, writes = 0;
  const repo = {
    async getJson() { reads++; return { data: emptyDoc(), sha: "remote-sha" }; },
    async putJson() { writes++; throw new GitHubError(409, "concurrent update"); }
  };
  const statuses = [];
  const sync = new Sync({ id: "test-profile" }, {
    repo, onData() {}, onStatus: (state, message) => statuses.push({ state, message })
  });
  sync.doc.items.push(item("local-piece", "haut"));
  sync.pending = true;
  sync.localSaved = true;
  try {
    await sync.sync();
    assert.equal(reads, 4);
    assert.equal(writes, 4);
    assert.equal(sync.pending, true);
    assert.equal(statuses.at(-1).state, "error");
  } finally {
    sync.destroy();
    delete globalThis.window;
    delete globalThis.localStorage;
  }
});


test("suggest never recommends deleted, dirty, stored, repair or wish-list pieces", async () => {
  const { suggest } = await import("../js/engine.js");
  const good = [
    item("good-top", "haut", { warmth: 1, seasons: ["printemps","ete","automne","hiver"] }),
    item("good-bottom", "bas", { warmth: 1, seasons: ["printemps","ete","automne","hiver"] }),
    item("good-shoes", "chaussures", { warmth: 1, seasons: ["printemps","ete","automne","hiver"] })
  ];
  const blocked = [
    item("deleted", "haut", { deleted: true }),
    item("dirty", "haut", { dirty: true }),
    item("stored", "bas", { stored: true }),
    item("repair", "chaussures", { repair: true }),
    item("wish", "robe", { wish: true })
  ];
  const result = suggest(
    { items: [...good, ...blocked], feedback: {}, clash: {} },
    ctx({ season: "ete", w: { morning: 22, afternoon: 24, rain: false, snow: false, wind: 0 }, restDays: 0 }),
    []
  );
  assert.ok(result, "a complete clean outfit should be available");
  assert.deepEqual(new Set(result.pieces.map(p => p.id)), new Set(good.map(p => p.id)));
});

test("suggest keeps home-only clothes out of outdoor outfits", async () => {
  const { suggest } = await import("../js/engine.js");
  const items = [
    item("outside-top", "haut"),
    item("outside-bottom", "bas"),
    item("outside-shoes", "chaussures"),
    item("home-only-top", "haut", { occ: ["maison"] }),
    item("home-only-bottom", "bas", { occ: ["maison"] })
  ];
  const result = suggest(
    { items, feedback: {}, clash: {} },
    ctx({ season: "hiver", occ: "quotidien", w: { morning: 20, afternoon: 22, rain: false, snow: false, wind: 0 }, restDays: 0 }),
    []
  );
  assert.ok(result);
  assert.ok(result.pieces.every(p => !p.id.startsWith("home-only")));
});


test("suggestMany returns distinct outfit combinations when enough alternatives exist", async () => {
  const { suggestMany } = await import("../js/engine.js");
  const items = [
    item("top-a", "haut", { warmth: 1, seasons: ["printemps","ete","automne","hiver"] }),
    item("top-b", "haut", { warmth: 1, seasons: ["printemps","ete","automne","hiver"] }),
    item("top-c", "haut", { warmth: 1, seasons: ["printemps","ete","automne","hiver"] }),
    item("bottom-a", "bas", { warmth: 1, seasons: ["printemps","ete","automne","hiver"] }),
    item("bottom-b", "bas", { warmth: 1, seasons: ["printemps","ete","automne","hiver"] }),
    item("shoes-a", "chaussures", { warmth: 1, seasons: ["printemps","ete","automne","hiver"] }),
    item("shoes-b", "chaussures", { warmth: 1, seasons: ["printemps","ete","automne","hiver"] })
  ];
  const results = suggestMany(
    { items, feedback: {}, clash: {} },
    ctx({ season: "ete", w: { morning: 22, afternoon: 24, rain: false, snow: false, wind: 0 }, restDays: 0 }),
    5
  );
  const keys = results.map(result => result.key);
  assert.equal(results.length, 5);
  assert.equal(new Set(keys).size, 5);
});


test("stylist explains learned pair preferences and flags a previously declined piece", async () => {
  const { suggest } = await import("../js/engine.js");
  const top = item("top", "haut");
  const bottom = item("bottom", "bas");
  const shoes = item("shoes", "chaussures");
  const result = suggest(
    {
      items: [top, bottom, shoes],
      feedback: {
        "top|bottom|past-look-a": { v: 1 },
        "top|bottom|past-look-b": { v: 1 },
        "bottom|shoes|past-look-c": { v: -1, piece: "bottom" },
        "bottom|shoes|past-look-d": { v: -1, piece: "bottom" }
      },
      clash: {}
    },
    ctx(),
    [],
    { evaluate: [[top, bottom, shoes]] }
  );
  assert.ok(result[0].reasons.some(reason => reason.includes("association que tu as appréciée")));
  assert.ok(result[0].reasons.some(reason => reason.includes("association moins appréciée")));
  assert.ok(result[0].reasons.some(reason => reason.includes("faute d'alternative") && reason.includes("bottom")));
});


test("style scoring rewards a coherent aesthetic across several garment categories", () => {
  const coherent = [
    item("rock-top", "haut", { name: "T-shirt noir", color: "noir", styles: ["rock"], material: "coton" }),
    item("rock-bottom", "bas", { name: "Jean slim", color: "denim", styles: ["rock"], material: "jean" }),
    item("rock-shoes", "chaussures", { name: "Boots cuir", color: "noir", styles: ["rock"], material: "cuir" })
  ];
  const mixed = [
    coherent[0],
    item("preppy-bottom", "bas", { name: "Chino beige", color: "beige", styles: ["classique", "chic"], material: "coton" }),
    item("preppy-shoes", "chaussures", { name: "Mocassins", color: "beige", styles: ["classique", "chic"], material: "cuir" })
  ];
  const coherentScore = styleScore(coherent, ["rock"], COLORS);
  const mixedScore = styleScore(mixed, ["rock"], COLORS);
  assert.ok(coherentScore.score > mixedScore.score);
  assert.ok(coherentScore.reasons.some(reason => reason.includes("Allure Rock cohérente")));
});


test("strong style preference has more influence on the stylist score than a light preference", async () => {
  const { suggest } = await import("../js/engine.js");
  const outfit = [
    item("rock-top", "haut", { name: "T-shirt noir", color: "noir", styles: ["rock"], material: "coton" }),
    item("rock-bottom", "bas", { name: "Jean slim", color: "denim", styles: ["rock"], material: "jean" }),
    item("rock-shoes", "chaussures", { name: "Boots cuir", color: "noir", styles: ["rock"], material: "cuir" })
  ];
  const data = { items: outfit, feedback: {}, clash: {} };
  const light = suggest(data, ctx({ styles: ["rock"], styleForce: "leger" }), [], { evaluate: [outfit] })[0];
  const strong = suggest(data, ctx({ styles: ["rock"], styleForce: "fort" }), [], { evaluate: [outfit] })[0];
  assert.ok(strong.score > light.score);
});


test("recently proposed exact combinations receive a variety penalty", async () => {
  const { suggest } = await import("../js/engine.js");
  const outfit = [
    item("recent-top", "haut"),
    item("recent-bottom", "bas"),
    item("recent-shoes", "chaussures")
  ];
  const data = { items: outfit, feedback: {}, clash: {} };
  const key = comboKey(outfit);
  const baseline = suggest(data, ctx({ restDays: 0 }), [], { evaluate: [outfit] })[0];
  const repeated = suggest(data, ctx({ restDays: 0 }), [], { evaluate: [outfit], recentCombos: new Map([[key, 1]]) })[0];
  assert.equal(repeated.key, baseline.key);
  assert.ok(repeated.score < baseline.score);
});

test("strong style preference keeps several distinct outfit alternatives", async () => {
  const { suggestMany } = await import("../js/engine.js");
  const items = [
    item("rock-top-a", "haut", { name: "T-shirt rock noir", styles: ["rock"], warmth: 1, seasons: ["printemps","ete","automne","hiver"] }),
    item("rock-top-b", "haut", { name: "Chemise rock noire", styles: ["rock"], warmth: 1, seasons: ["printemps","ete","automne","hiver"] }),
    item("rock-top-c", "haut", { name: "Débardeur rock noir", styles: ["rock"], warmth: 1, seasons: ["printemps","ete","automne","hiver"] }),
    item("rock-bottom-a", "bas", { name: "Jean slim noir", styles: ["rock"], warmth: 1, seasons: ["printemps","ete","automne","hiver"] }),
    item("rock-bottom-b", "bas", { name: "Jean denim rock", styles: ["rock"], color: "denim", warmth: 1, seasons: ["printemps","ete","automne","hiver"] }),
    item("rock-shoes-a", "chaussures", { name: "Boots cuir rock", styles: ["rock"], warmth: 1, seasons: ["printemps","ete","automne","hiver"] }),
    item("rock-shoes-b", "chaussures", { name: "Baskets rock", styles: ["rock"], warmth: 1, seasons: ["printemps","ete","automne","hiver"] })
  ];
  const results = suggestMany(
    { items, feedback: {}, clash: {} },
    ctx({ season: "ete", styles: ["rock"], styleForce: "fort", w: { morning: 22, afternoon: 24, rain: false, snow: false, wind: 0 }, restDays: 0 }),
    5
  );
  assert.equal(results.length, 5);
  assert.equal(new Set(results.map(result => result.key)).size, 5);
  assert.ok(results.every(result => result.style.score > 0));
});

test("la chaleur d'un pantalon n'est comptée qu'une fois (règle du short)", async () => {
  const { suggest } = await import("../js/engine.js");
  const top = item("top", "haut", { warmth: 3, name: "Pull" });
  const score = (warmth) => { const b = item("b" + warmth, "bas", { warmth, name: "Pantalon" }); return suggest({ items: [top, b], feedback: {}, clash: {} }, ctx({ restDays: 0 }), [], { evaluate: [[top, b]] })[0].score; };
  assert.ok(Math.abs((score(3) - score(2)) - 1) < 0.01);
});

test("la semaine n'utilise pas les pièces rangées, la valise si", async () => {
  const { planTrip } = await import("../js/engine.js");
  const items = [item("t", "haut", { stored: true }), item("t2", "haut"), item("b", "bas"), item("s", "chaussures")];
  const days = Array.from({ length: 4 }, (_, i) => ({ ...ctx(), day: "2026-01-1" + i }));
  const used = (o) => planTrip({ items, feedback: {}, clash: {} }, days, { styles: [], ...o }).packed.some((p) => p.id === "t");
  assert.equal(used({ includeStored: false }), false);
  assert.equal(used({}), true);
});

test("la migration des manteaux est conservée à la fusion", () => {
  assert.equal(merge({ ...emptyDoc(), migr: { manteau: 1 } }, emptyDoc()).migr.manteau, 1);
});
