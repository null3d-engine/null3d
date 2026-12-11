// Splits each card's lit gap into cover and light, per plant and distance, as means over the camera
// turns, in linear light with display values (sRGB) in brackets:
//   cover  = card unlit against the plain crown near (mass times distance squared)
//   light  = card's lit share of its unlit mass against the plain mesh's at the same distance
//   ruled  = cover and light together: the card lit against the near crown's cover lit as the mesh
//            at the same distance is lit
//   near   = card lit against the plain crown near lit
//   bun sum-lit.ts runs/v3-high
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
const { decodePngFile } = await import('/private/tmp/claude-501/-Users-ram-orca-workspaces-null3d-encantado/6e7fd26f-e192-4c86-93be-b8acf83ab1ee/scratchpad/review-far-card/packages/cli/src/png.js');
const prefix = process.argv[2] as string;
const litName = process.argv[3] ?? 'lit';
const lin = (v: number) => {
	const c = v / 255;
	return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
type Row = { variant: string; kind: string; dist: number; error?: string };
const load = (p: string) => {
	const dir = dirname(p);
	const base = basename(p);
	const rows: Row[] = [];
	for (const f of readdirSync(dir)) if (f.startsWith(`${base}-`) && f.endsWith('.jsonl'))
		for (const line of readFileSync(join(dir, f), 'utf8').split('\n')) if (line.trim()) rows.push(JSON.parse(line));
	return { p, rows: rows.filter((r) => !r.error) };
};
const sets = { unlit: load(`${prefix}-unlit`), lit: load(`${prefix}-${litName}`) };
const cache = new Map<string, [number, number]>();
const mass = (set: { p: string; rows: Row[] }, kind: string, variant: string, dist: number): [number, number] | undefined => {
	const r = set.rows.find((x) => x.kind === kind && x.dist === dist && x.variant === variant);
	if (!r) return undefined;
	const path = join(set.p, `${kind}-${String(dist).padStart(3, '0')}-${variant}.png`);
	if (!existsSync(path)) return undefined;
	if (!cache.has(path)) {
		const img = decodePngFile(new Uint8Array(readFileSync(path)));
		const d = img.data, c = img.channels;
		const skyS = 0.2126 * d[0] + 0.7152 * d[1] + 0.0722 * d[2];
		const skyL = 0.2126 * lin(d[0]) + 0.7152 * lin(d[1]) + 0.0722 * lin(d[2]);
		let s = 0, l = 0;
		for (let i = 0; i < d.length; i += c) {
			s += Math.max(0, skyS - (0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2])) / 255;
			l += Math.max(0, skyL - (0.2126 * lin(d[i]) + 0.7152 * lin(d[i + 1]) + 0.0722 * lin(d[i + 2]))) / skyL;
		}
		cache.set(path, [l * dist * dist, s * dist * dist]);
	}
	return cache.get(path);
};
const turnOf = (r: Row) => Number((r.variant.match(/(\d+(?:\.\d+)?)@/) ?? ['', 'NaN'])[1]);
const f = (v: number) => `${v >= 0 ? '+' : ''}${v.toFixed(1)}`;
const out: Record<string, unknown>[] = [];
console.log(`== ${basename(prefix)} (${litName}): cover | light | ruled | lit against near; linear (sRGB); means over turns`);
for (const kind of ['stone-pine', 'olive', 'holm-oak', 'cypress', 'oleander']) {
	const cards = sets.lit.rows.filter((r) => r.kind === kind && r.variant.startsWith('card'));
	const dists = [...new Set(cards.map((r) => r.dist))].sort((a, b) => a - b);
	const turns = [...new Set(cards.map(turnOf))].sort((a, b) => a - b);
	const nearDist = Math.min(...sets.lit.rows.filter((r) => r.kind === kind && r.variant.startsWith('plain')).map((r) => r.dist));
	const cells: string[] = [];
	for (const dist of dists) {
		const acc = Array(8).fill(0);
		let n = 0;
		const perTurn: string[] = [];
		for (const t of turns) {
			const cv = `card${t}@7381`, pv = `plain${t}@7381`;
			const cU = mass(sets.unlit, kind, cv, dist), cL = mass(sets.lit, kind, cv, dist);
			const pU = mass(sets.unlit, kind, pv, dist), pL = mass(sets.lit, kind, pv, dist);
			const nU = mass(sets.unlit, kind, pv, nearDist), nL = mass(sets.lit, kind, pv, nearDist);
			if (!cU || !cL || !pU || !pL || !nU || !nL) continue;
			const v = [0, 1].flatMap((k) => {
				const cover = cU[k]! / nU[k]!;
				const light = cL[k]! / cU[k]! / (pL[k]! / pU[k]!);
				return [100 * (cover - 1), 100 * (light - 1), 100 * (cover * light - 1), 100 * (cL[k]! / nL[k]! - 1)];
			});
			v.forEach((x, i) => (acc[i] += x));
			n++;
			perTurn.push(`${t}:${f(v[2]!)}`);
		}
		const m = acc.map((x) => x / n);
		out.push({ set: basename(prefix), kind, dist, n, cover: m[0], light: m[1], ruled: m[2], near: m[3], coverS: m[4], lightS: m[5], ruledS: m[6], nearS: m[7] });
		cells.push(`${dist} m [${n} turns] ${f(m[0])} (${f(m[4])}) | ${f(m[1])} (${f(m[5])}) | ${f(m[2])} (${f(m[6])}) | ${f(m[3])} (${f(m[7])})  ruled by turn ${perTurn.join(' ')}`);
	}
	console.log(`${kind}:\n  ${cells.join('\n  ')}`);
}
if (process.argv[4]) Bun.write(process.argv[4], JSON.stringify(out));
