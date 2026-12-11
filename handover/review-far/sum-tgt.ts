// Unlit cover of the card at the switch against two targets, as means over the camera turns, in
// linear light with display values (sRGB) in brackets: the narrow-lens target (the plain mesh at the
// switch distance through a lens that keeps its near size) and the plain crown near (30 m, 20 m for
// the oleander), each times its distance squared; and the near crown against the narrow-lens target.
//   bun sum-tgt.ts <card run prefix> <target run prefix>
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
const { decodePngFile } = await import('/private/tmp/claude-501/-Users-ram-orca-workspaces-null3d-encantado/6e7fd26f-e192-4c86-93be-b8acf83ab1ee/scratchpad/review-far-card/packages/cli/src/png.js');
const [cardPrefix, tgtPrefix] = process.argv.slice(2) as [string, string];
const lin = (v: number) => {
	const c = v / 255;
	return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
type Row = { variant: string; kind: string; dist: number; error?: string };
const load = (p: string) => {
	const rows: Row[] = [];
	for (const f of readdirSync(dirname(p))) if (f.startsWith(`${basename(p)}-`) && f.endsWith('.jsonl'))
		for (const line of readFileSync(join(dirname(p), f), 'utf8').split('\n')) if (line.trim()) rows.push(JSON.parse(line));
	return { p, rows: rows.filter((r) => !r.error) };
};
const masses = (p: string): [number, number] => {
	const img = decodePngFile(new Uint8Array(readFileSync(p)));
	const d = img.data, c = img.channels;
	const skyS = 0.2126 * d[0] + 0.7152 * d[1] + 0.0722 * d[2];
	const skyL = 0.2126 * lin(d[0]) + 0.7152 * lin(d[1]) + 0.0722 * lin(d[2]);
	let s = 0, l = 0;
	for (let i = 0; i < d.length; i += c) {
		s += Math.max(0, skyS - (0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2])) / 255;
		l += Math.max(0, skyL - (0.2126 * lin(d[i]) + 0.7152 * lin(d[i + 1]) + 0.0722 * lin(d[i + 2]))) / skyL;
	}
	return [l, s];
};
const cards = load(cardPrefix), tgts = load(tgtPrefix);
const get = (set: { p: string; rows: Row[] }, kind: string, variant: string, dist: number, scale: number) => {
	const r = set.rows.find((x) => x.kind === kind && x.dist === dist && x.variant === variant);
	const path = r && join(set.p, `${kind}-${String(dist).padStart(3, '0')}-${variant}.png`);
	if (!path || !existsSync(path)) return undefined;
	return masses(path).map((m) => m * scale * scale);
};
const f = (v: number) => `${v >= 0 ? '+' : ''}${v.toFixed(1)}`;
console.log(`== cards ${basename(cardPrefix)} against ${basename(tgtPrefix)}: narrow-lens target | near crown | near against target; linear (sRGB)`);
for (const kind of ['stone-pine', 'olive', 'holm-oak', 'cypress', 'oleander']) {
	const near = kind === 'oleander' ? 20 : 30;
	const tRows = tgts.rows.filter((r) => r.kind === kind);
	if (!tRows.length) continue;
	const dist = tRows[0]!.dist;
	const acc = Array(6).fill(0);
	const per: string[] = [];
	let n = 0;
	for (const turn of [...new Set(tgts.rows.map((r) => Number((r.variant.match(/(\d+(?:\.\d+)?)@/) ?? ['', 'NaN'])[1])))].filter((t) => Number.isFinite(t)).sort((a, b) => a - b)) {
		const c = get(cards, kind, `card${turn}@7381`, dist, dist);
		const t = get(tgts, kind, `tgt${turn}@7381`, dist, near);
		const p = get(cards, kind, `plain${turn}@7381`, near, near);
		if (!c || !t || !p) continue;
		const v = [0, 1].flatMap((k) => [100 * (c[k]! / t[k]! - 1), 100 * (c[k]! / p[k]! - 1), 100 * (p[k]! / t[k]! - 1)]);
		v.forEach((x, i) => (acc[i] += x));
		per.push(`${turn}:${f(v[0]!)}`);
		n++;
	}
	const m = acc.map((x) => x / Math.max(1, n));
	console.log(`${kind.padEnd(10)} ${dist} m [${n} turns] ${f(m[0])} (${f(m[3])}) | ${f(m[1])} (${f(m[4])}) | ${f(m[2])} (${f(m[5])})  target by turn ${per.join(' ')}`);
}
