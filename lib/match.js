// Decides how likely two shop pages show the same clothing item, so Dorina can
// be asked to confirm it. Nothing here saves anything: the answer is shown to
// her and she decides.
//
//   certain   same barcode (GTIN) for the same size
//   likely    same brand, almost the same name, colour agrees or is unknown
//   possible  some of that agrees
//   unlikely  different barcode, brand or name

const STOP = new Set(['de', 'het', 'een', 'the', 'a', 'and', 'en', 'et', 'la', 'le', 'les', 'der', 'die', 'das', 'und', 'met', 'with', 'in', 'van', 'voor', 'for', 'of']);

// Colour words differ per shop language; map the common ones to one key.
const COLOURS = {
  zwart: 'black', black: 'black', noir: 'black', schwarz: 'black',
  wit: 'white', white: 'white', blanc: 'white', weiss: 'white', weis: 'white',
  groen: 'green', green: 'green', vert: 'green', grun: 'green',
  blauw: 'blue', blue: 'blue', bleu: 'blue', blau: 'blue',
  rood: 'red', red: 'red', rouge: 'red', rot: 'red',
  grijs: 'grey', grey: 'grey', gray: 'grey', gris: 'grey', grau: 'grey',
  bruin: 'brown', brown: 'brown', brun: 'brown', marron: 'brown', braun: 'brown',
  beige: 'beige', creme: 'beige', cream: 'beige', ecru: 'beige',
  roze: 'pink', pink: 'pink', rose: 'pink', rosa: 'pink',
  geel: 'yellow', yellow: 'yellow', jaune: 'yellow', gelb: 'yellow',
  oranje: 'orange', orange: 'orange',
  paars: 'purple', purple: 'purple', violet: 'purple', lila: 'purple',
  goud: 'gold', gold: 'gold', or: 'gold', zilver: 'silver', silver: 'silver', argent: 'silver',
  navy: 'navy', marine: 'navy',
};

const fold = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ß/g, 'ss');
const words = (s) => fold(s).split(/[^a-z0-9]+/).filter(Boolean);
const compact = (s) => fold(s).replace(/[^a-z0-9]/g, '');

export function colourKey(s) {
  const ws = words(s);
  const found = ws.map((w) => COLOURS[w]).filter(Boolean);
  return found.length ? [...new Set(found)].sort().join('+') : compact(s) || null;
}

/** Name tokens that identify the model: no brand, no colour, no size suffix like " - Zwart - 42". */
export function nameTokens(name, brand, color) {
  const head = String(name || '').split(/\s[-–—]\s/)[0];
  const drop = new Set([...words(brand), ...words(color).filter((w) => COLOURS[w])]);
  return new Set(words(head).filter((w) => !STOP.has(w) && !drop.has(w) && !COLOURS[w] && w.length > 1));
}

function jaccard(a, b) {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

/**
 * @param {{brand?:string, name:string, color?:string, gtins?:string[]}} watched what we already watch
 * @param {{brand?:string, name:string, color?:string, gtin?:string|null}} candidate the new page
 * @returns {{level:'certain'|'likely'|'possible'|'unlikely', score:number, same:string[], differ:string[]}}
 */
export function compareItems(watched, candidate) {
  const same = [];
  const differ = [];
  const known = (watched.gtins || []).filter(Boolean);
  if (candidate.gtin && known.length) {
    if (known.includes(candidate.gtin)) {
      return { level: 'certain', score: 1, same: ['same barcode (GTIN) for this size'], differ: [] };
    }
    differ.push('different barcode (GTIN) for this size');
  }

  const brandA = compact(watched.brand);
  const brandB = compact(candidate.brand);
  let brand = 0.5; // unknown on one side: neither for nor against
  if (brandA && brandB) {
    brand = brandA === brandB || brandA.includes(brandB) || brandB.includes(brandA) ? 1 : 0;
    (brand ? same : differ).push(brand ? `same brand (${candidate.brand})` : `brand differs (${watched.brand} / ${candidate.brand})`);
  }

  const name = jaccard(nameTokens(watched.name, watched.brand, watched.color), nameTokens(candidate.name, candidate.brand, candidate.color));
  if (name >= 0.8) same.push('same product name');
  else if (name >= 0.5) same.push('similar product name');
  else differ.push('product name differs');

  const colA = colourKey(watched.color);
  const colB = colourKey(candidate.color);
  let colour = 0.5;
  if (colA && colB) {
    colour = colA === colB ? 1 : 0;
    (colour ? same : differ).push(colour ? 'same colour' : `colour differs (${watched.color} / ${candidate.color})`);
  }

  const score = Math.round((brand * 0.3 + name * 0.5 + colour * 0.2) * 100) / 100;
  let level = score >= 0.8 ? 'likely' : score >= 0.5 ? 'possible' : 'unlikely';
  // A different barcode or colour is never a "likely": the same model in another colour is another item.
  if (differ.some((d) => d.startsWith('different barcode') || d.startsWith('colour differs')) && level === 'likely') level = 'possible';
  return { level, score, same, differ };
}
