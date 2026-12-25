// Writes the star list of the demos' night sky, `stars.bin`, from Wikidata, whose data is in the
// public domain (CC0). Run it with `bun examples/lib/write-stars.ts`.
//
// The list holds the stars of the Bright Star Catalogue that Wikidata knows down to the faintest
// that shows in a demo's sky. `stars.ts` says how each star is packed.
import { writeFileSync } from 'node:fs';
import { packStars, type Star } from './stars';

/** The faintest magnitude in the list. An eye under a dark sky sees one magnitude further. */
const FAINTEST = 6;

/**
 * The magnitudes, to a tenth, of the stars down to magnitude 5 that Wikidata has with a place and a
 * spectral type but no brightness in visible light, by their numbers in the Henry Draper catalogue.
 */
const MAGNITUDES: Readonly<Record<number, number>> = {
	74956: 2.0,
	110879: 3.1,
	138918: 3.8,
	89485: 3.8,
	140436: 3.8,
	79469: 3.9,
	224617: 4.0,
	19373: 4.1,
	211336: 4.2,
	17584: 4.2,
	135734: 4.3,
	137391: 4.3,
	12447: 4.3,
	136415: 4.5,
	198084: 4.5,
	15089: 4.5,
	138769: 4.5,
	34334: 4.5,
	120709: 4.6,
	206952: 4.6,
	188260: 4.6,
	50635: 4.7,
	218031: 4.7,
	156266: 4.7,
	219916: 4.8,
	133640: 4.8,
	194943: 4.8,
	89449: 4.8,
	160922: 4.8,
	133243: 4.8,
	147449: 4.8,
	26722: 4.8,
	90839: 4.8,
	125560: 4.9,
	159560: 4.9,
	159541: 4.9,
	224572: 4.9,
	125628: 4.9,
	129926: 4.9,
	148048: 5.0,
	35296: 5.0,
	187013: 5.0,
};

/** Numbers of the catalogue that name a nova, a cluster or a galaxy, which are no stars. */
const NO_STARS = new Set([
	92, 95, 182, 1057, 1841, 2472, 2496, 3515, 3671, 6334, 6515, 7189, 7539, 8296,
]);

/** The color temperature in kelvins at the start of each class of stars, and at the last one's end. */
const CLASSES = 'OBAFGKM';
const TEMPERATURES = [42_000, 30_000, 9_800, 7_300, 5_950, 5_100, 3_850, 2_500];

/** The color temperature of a spectral type, such as K5III, and of a white star for any other text. */
function temperatureOf(type: string): number {
	const found = /([OBAFGKM])(\d(?:\.\d)?)?/.exec(type);
	if (!found) return /^[CNS]/.test(type) ? 2_900 : 9_000;
	const at = CLASSES.indexOf(found[1] as string);
	const share = Number(found[2] ?? 5) / 10;
	const [from, to] = [TEMPERATURES[at] as number, TEMPERATURES[at + 1] as number];
	return from * (to / from) ** share;
}

/** The rows that Wikidata answers a query with. */
async function ask(query: string): Promise<Record<string, string>[]> {
	const response = await fetch('https://query.wikidata.org/sparql', {
		method: 'POST',
		headers: {
			accept: 'application/sparql-results+json',
			'content-type': 'application/x-www-form-urlencoded',
			'user-agent': 'null3d-star-list/1.0',
		},
		body: new URLSearchParams({ query }),
	});
	if (!response.ok) throw new Error(`Wikidata answered ${response.status} for ${query}`);
	const { results } = (await response.json()) as {
		results: { bindings: Record<string, { value: string }>[] };
	};
	return results.bindings.map((row) =>
		Object.fromEntries(Object.entries(row).map(([name, { value }]) => [name, value])),
	);
}

/** One property of every star of the catalogue, by the star's address: the first value of each. */
async function property(pattern: string, better?: (a: string, b: string) => boolean) {
	const rows = await ask(
		`SELECT ?s ?v WHERE { ?s p:P528 [ pq:P972 wd:Q499138 ] . ${pattern.replaceAll('$', '?')} }`,
	);
	const found = new Map<string, string>();
	for (const { s, v } of rows as { s: string; v: string }[]) {
		const known = found.get(s);
		if (known === undefined || better?.(v, known)) found.set(s, v);
	}
	return found;
}

const stars = new Map<string, Star>();
const numbers = await property('$s p:P528 [ ps:P528 $v ; pq:P972 wd:Q499138 ] .');
const right = await property('$s wdt:P6257 $v .');
const up = await property('$s wdt:P6258 $v .');
const types = await property('$s wdt:P215 $v .');
// A star with more than one brightness on record takes the brightest, which is the whole of a pair.
const magnitudes = await property(
	'$s p:P1215 [ ps:P1215 $v ; pq:P1227 wd:Q4892529 ] .',
	(a, b) => Number(a) < Number(b),
);
for (const [s, number] of numbers) {
	const id = /\d+/.exec(number)?.[0];
	const magnitude = Number(magnitudes.get(s) ?? Number.NaN);
	if (!id || NO_STARS.has(Number(id)) || !(magnitude <= FAINTEST)) continue;
	const [rightAscension, declination] = [Number(right.get(s)), Number(up.get(s))];
	// Two stars have one number in both places, so their place in the sky is not known.
	if (!Number.isFinite(rightAscension + declination) || rightAscension === declination) continue;
	const known = stars.get(id);
	if (known && known.magnitude <= magnitude) continue;
	stars.set(id, {
		rightAscension,
		declination,
		magnitude,
		temperature: temperatureOf(types.get(s) ?? ''),
	});
}
const wanted = Object.keys(MAGNITUDES).map((hd) => `"HD ${hd}"`);
const rest = await ask(
	`SELECT ?hd ?ra ?dec (SAMPLE(?type) AS ?t) WHERE { VALUES ?hd { ${wanted.join(' ')} } ?s wdt:P528 ?hd ; wdt:P6257 ?ra ; wdt:P6258 ?dec . OPTIONAL { ?s wdt:P215 ?type } } GROUP BY ?hd ?ra ?dec`,
);
for (const { hd, ra, dec, t } of rest as { hd: string; ra: string; dec: string; t?: string }[])
	stars.set(hd, {
		rightAscension: Number(ra),
		declination: Number(dec),
		magnitude: MAGNITUDES[Number(hd.slice(3))] as number,
		temperature: temperatureOf(t ?? ''),
	});
const missing = wanted.filter((hd) => !stars.has(hd.slice(1, -1)));
if (missing.length > 0) throw new Error(`Wikidata has no place for ${missing.join(', ')}`);

const list = [...stars.values()].sort((a, b) => a.magnitude - b.magnitude);
writeFileSync(new URL('./stars.bin', import.meta.url), packStars(list));
console.log(`${list.length} stars, the brightest of magnitude ${list[0]?.magnitude}`);
