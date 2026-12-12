// Les couches d'un haut : sous-couche (t-shirt, chemise, col roulé fin…) ou couche intermédiaire
// (pull, sweat, gilet, surchemise…). Un gilet, une surchemise ou un sweat zippé se portent ouverts :
// il faut toujours une sous-couche dessous.
import { norm } from "./guess.js";

const MID = /(^|[^a-z])(pull|sweat|gilet|cardigan|hoodie|capuche|polaire|surchemise|sur-chemise|overshirt|shacket|tricot|camionneur|jacquard)/;
const BASE = /(^|[^a-z])(t-shirt|tshirt|tee|debardeur|chemise|blouse|top|polo|body|sous-pull|col roule|henley|mariniere|caraco|chemisier|tunique)/;
const OPEN = /(^|[^a-z])(gilet|cardigan|surchemise|sur-chemise|overshirt|shacket|zip|zippe)/;
const SUMMER = /(^|[^a-z])(debardeur|chemisette|crop|lin|brassiere|bustier|dos nu|polo|manches courtes|bretelles)/;

/** "base", "mid", ou null pour ce qui n'est pas un haut. Le choix fait dans la fiche l'emporte. */
export function layerOf(it) {
  if (!it || it.cat !== "haut") return null;
  if (it.layer === "base" || it.layer === "mid") return it.layer;
  const n = norm(it.name);
  if (MID.test(n)) return "mid";
  if (BASE.test(n)) return "base";
  return (it.warmth || 2) >= 3 ? "mid" : "base";
}
/** Couche intermédiaire qui se porte ouverte : jamais sans rien dessous. */
export const isOpenLayer = (it) => layerOf(it) === "mid" && OPEN.test(norm(it.name));
/** Sous-couche faite pour l'été seulement (débardeur, lin…) : pas sous un pull en hiver. */
export const summerOnly = (it) => SUMMER.test(norm(it.name));
/** Une sous-couche qui se porte toute l'année sous un pull (t-shirt, chemise, col roulé…). */
export const yearRoundBase = (it) => layerOf(it) === "base" && !summerOnly(it);
