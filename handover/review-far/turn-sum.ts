// Card against the plain crown near, at the same camera turn: mass times distance squared, as the
// percentage gap, in stored sRGB darkness and in display-linear share of the sky's light.
//   bun turn-sum.ts <prefix> e.g. far-runs/turn1-high-unlit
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
const masses = (path: string) => {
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
	return [s, l];
};
type Row = { variant: string; kind: string; dist: number; error?: string };
const rows: Row[] = [];
for (const f of readdirSync(dir)) if (f.startsWith(`${base}-`) && f.endsWith('.jsonl'))
	for (const line of readFileSync(join(dir, f), 'utf8').split('\n')) if (line.trim()) rows.push(JSON.parse(line));
const png = (r: Row) => join(prefix, `${r.kind}-${String(r.dist).padStart(3, '0')}-${r.variant}.png`);
const kinds = ['stone-pine', 'olive', 'holm-oak', 'cypress', 'oleander'];
const turns = [...new Set(rows.map((r) => Number(r.variant.replace(/\D*(\d+)@.*/, '$1'))))].sort((a, b) => a - b);
const errors = rows.filter((r) => r.error);
if (errors.length) console.log('errors', errors.length, errors[0]?.error?.slice(0, 160));
const cardDists = [...new Set(rows.filter((r) => r.variant.startsWith('card')).map((r) => r.dist))];
for (const kind of kinds) {
	const lines: string[] = [];
	const sums = new Map<number, [number, number, number]>();
	for (const turn of turns) {
		const plain = rows.find((r) => r.kind === kind && r.variant.startsWith(`plain${turn}@`) && !r.error);
		if (!plain || !existsSync(png(plain))) continue;
		const [ps, pl] = masses(png(plain)).map((m) => m * plain.dist * plain.dist);
		const cells: string[] = [];
		for (const card of rows.filter((r) => r.kind === kind && r.variant.startsWith(`card${turn}@`) && !r.error).sort((a, b) => a.dist - b.dist)) {
			if (!existsSync(png(card))) continue;
			const [cs, cl] = masses(png(card)).map((m) => m * card.dist * card.dist);
			const gl = (100 * (cl - pl)) / pl;
			const gs = (100 * (cs - ps)) / ps;
			cells.push(`${card.dist} m ${gl >= 0 ? '+' : ''}${gl.toFixed(1)} (${gs >= 0 ? '+' : ''}${gs.toFixed(1)})`);
			const sum = sums.get(card.dist) ?? [0, 0, 0];
			sums.set(card.dist, [sum[0] + gl, sum[1] + gs, sum[2] + 1]);
		}
		lines.push(`  turn ${turn}: ${cells.join(', ')}`);
	}
	const means = [...sums].sort((a, b) => a[0] - b[0]).map(([d, [l, s, n]]) => `${d} m ${(l / n).toFixed(1)} (${(s / n).toFixed(1)})`);
	console.log(`${kind}: mean ${means.join(', ')}`);
	for (const l of lines) console.log(l);
}
void cardDists;
