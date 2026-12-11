// For each plant and camera turn: the card against the plain mesh at the same distance, and against
// the plain crown near (30 m, 20 m for the oleander), as mass times distance squared, linear light
// with display values (sRGB) in brackets; then the mean over the turns.
//   bun sum-v3.ts runs/v3-high-lit
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
const { decodePngFile } = await import('/private/tmp/claude-501/-Users-ram-orca-workspaces-null3d-encantado/6e7fd26f-e192-4c86-93be-b8acf83ab1ee/scratchpad/review-far-card/packages/cli/src/png.js');
const prefix = process.argv[2] as string;
const dir = dirname(prefix);
const base = basename(prefix);
const lin = (v: number) => {
	const c = v / 255;
	return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const masses = (path: string): [number, number] => {
	const img = decodePngFile(new Uint8Array(readFileSync(path)));
	const c = img.channels;
	const d = img.data;
	const skyS = 0.2126 * d[0] + 0.7152 * d[1] + 0.0722 * d[2];
	const skyL = 0.2126 * lin(d[0]) + 0.7152 * lin(d[1]) + 0.0722 * lin(d[2]);
	let s = 0;
	let l = 0;
	for (let i = 0; i < d.length; i += c) {
		s += Math.max(0, skyS - (0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2])) / 255;
		l += Math.max(0, skyL - (0.2126 * lin(d[i]) + 0.7152 * lin(d[i + 1]) + 0.0722 * lin(d[i + 2]))) / skyL;
	}
	return [l, s];
};
type Row = { variant: string; kind: string; dist: number; error?: string };
const rows: Row[] = [];
for (const f of readdirSync(dir)) if (f.startsWith(`${base}-`) && f.endsWith('.jsonl'))
	for (const line of readFileSync(join(dir, f), 'utf8').split('\n')) if (line.trim()) rows.push(JSON.parse(line));
const errors = rows.filter((r) => r.error);
if (errors.length) console.log('errors', errors.length, errors[0]?.kind, errors[0]?.dist, errors[0]?.error?.slice(0, 160));
const png = (r: Row) => join(prefix, `${r.kind}-${String(r.dist).padStart(3, '0')}-${r.variant}.png`);
const mass = (r: Row | undefined) => (r && !r.error && existsSync(png(r)) ? masses(png(r)).map((m) => m * r.dist * r.dist) : undefined);
const turnOf = (r: Row) => Number((r.variant.match(/(\d+(?:\.\d+)?)@/) ?? ['', 'NaN'])[1]);
const turns = [...new Set(rows.map(turnOf))].sort((a, b) => a - b);
const pct = (a: number[], b: number[]) => [(100 * (a[0]! - b[0]!)) / b[0]!, (100 * (a[1]! - b[1]!)) / b[1]!];
const f = (v: number) => `${v >= 0 ? '+' : ''}${v.toFixed(1)}`;
console.log(`== ${base}: card against the plain mesh at the same distance | against the plain crown near; linear (sRGB)`);
for (const kind of ['stone-pine', 'olive', 'holm-oak', 'cypress', 'oleander']) {
	const sums = new Map<number, number[]>();
	const lines: string[] = [];
	for (const turn of turns) {
		const mine = rows.filter((r) => r.kind === kind && turnOf(r) === turn && !r.error);
		const plains = mine.filter((r) => r.variant.startsWith('plain'));
		if (!plains.length) continue;
		const nearRow = plains.reduce((a, b) => (a.dist < b.dist ? a : b));
		const near = mass(nearRow);
		if (!near) continue;
		const cells: string[] = [];
		for (const card of mine.filter((r) => r.variant.startsWith('card')).sort((a, b) => a.dist - b.dist)) {
			const c = mass(card);
			if (!c) continue;
			const same = mass(plains.find((r) => r.dist === card.dist));
			const vs = same ? pct(c, same) : [Number.NaN, Number.NaN];
			const vn = pct(c, near);
			const pn = same ? pct(same, near) : [Number.NaN, Number.NaN];
			cells.push(`${card.dist} m ${f(vs[0]!)} (${f(vs[1]!)}) | ${f(vn[0]!)} (${f(vn[1]!)})`);
			const sum = sums.get(card.dist) ?? [0, 0, 0, 0, 0, 0, 0];
			sums.set(card.dist, [sum[0]! + vs[0]!, sum[1]! + vs[1]!, sum[2]! + vn[0]!, sum[3]! + vn[1]!, sum[4]! + pn[0]!, sum[5]! + pn[1]!, sum[6]! + 1]);
		}
		lines.push(`  turn ${turn}: ${cells.join('; ')}`);
	}
	const means = [...sums].sort((a, b) => a[0] - b[0]).map(([d, s]) => {
		const n = s[6]!;
		return `${d} m ${f(s[0]! / n)} (${f(s[1]! / n)}) | ${f(s[2]! / n)} (${f(s[3]! / n)}) [plain vs near ${f(s[4]! / n)}]`;
	});
	console.log(`${kind}: mean ${means.join('; ')}`);
	for (const l of lines) console.log(l);
}
