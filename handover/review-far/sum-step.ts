// The steps in cover between neighbouring camera heights, from the 2-degree sweep: for each plant and
// turn, the card's cover (unlit, linear, times distance squared) at each height, the largest step
// between neighbours and where it lies, and the same for the narrow-lens target where the run has it.
//   bun sum-step.ts runs/v3-tiltstep-high
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
const { decodePngFile } = await import('/private/tmp/claude-501/-Users-ram-orca-workspaces-null3d-encantado/6e7fd26f-e192-4c86-93be-b8acf83ab1ee/scratchpad/review-far-card/packages/cli/src/png.js');
const prefix = process.argv[2] as string;
const lin = (v: number) => {
	const c = v / 255;
	return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
type Row = { variant: string; kind: string; dist: number; error?: string };
const rows: Row[] = [];
for (const f of readdirSync(dirname(prefix))) if (f.startsWith(`${basename(prefix)}-`) && f.endsWith('.jsonl'))
	for (const line of readFileSync(join(dirname(prefix), f), 'utf8').split('\n')) if (line.trim()) rows.push(JSON.parse(line));
const errors = rows.filter((r) => r.error).length;
const cover = (r: Row) => {
	const p = join(prefix, `${r.kind}-${String(r.dist).padStart(3, '0')}-${r.variant}.png`);
	if (!existsSync(p)) return undefined;
	const img = decodePngFile(new Uint8Array(readFileSync(p)));
	const d = img.data, c = img.channels;
	const skyL = 0.2126 * lin(d[0]) + 0.7152 * lin(d[1]) + 0.0722 * lin(d[2]);
	let l = 0;
	for (let i = 0; i < d.length; i += c) l += Math.max(0, skyL - (0.2126 * lin(d[i]) + 0.7152 * lin(d[i + 1]) + 0.0722 * lin(d[i + 2]))) / skyL;
	return l;
};
const parse = (v: string) => v.match(/^(card|tgt)(\d+)-(\d+(?:\.\d+)?)@/);
console.log(`== ${basename(prefix)}${errors ? ` (${errors} failed pages)` : ''}: largest step in cover between neighbouring heights, % (at heights)`);
const worst: Record<string, number> = {};
for (const kind of ['stone-pine', 'olive', 'holm-oak', 'cypress', 'oleander']) {
	for (const what of ['card', 'tgt']) {
		const cells: string[] = [];
		for (const turn of [...new Set(rows.map((r) => Number(parse(r.variant)?.[3])))].filter((t) => Number.isFinite(t)).sort((a, b) => a - b)) {
			const pts = rows
				.filter((r) => !r.error && r.kind === kind && parse(r.variant)?.[1] === what && Number(parse(r.variant)?.[3]) === turn)
				.map((r) => ({ tilt: Number(parse(r.variant)![2]), m: cover(r) }))
				.filter((p) => p.m !== undefined)
				.sort((a, b) => a.tilt - b.tilt) as { tilt: number; m: number }[];
			if (pts.length < 2) continue;
			let best = { s: 0, at: '' };
			for (let i = 1; i < pts.length; i++) {
				const s = (100 * (pts[i]!.m - pts[i - 1]!.m)) / pts[i - 1]!.m;
				if (Math.abs(s) > Math.abs(best.s)) best = { s, at: `${pts[i - 1]!.tilt}-${pts[i]!.tilt}` };
			}
			worst[`${kind}/${what}`] = Math.max(worst[`${kind}/${what}`] ?? 0, Math.abs(best.s));
			const span = (100 * (pts[pts.length - 1]!.m - pts[0]!.m)) / pts[0]!.m;
			cells.push(`${turn}: ${best.s >= 0 ? '+' : ''}${best.s.toFixed(1)} (${best.at}), ${pts.length} heights, 10->34 ${span >= 0 ? '+' : ''}${span.toFixed(0)}`);
		}
		if (cells.length) console.log(`${kind.padEnd(10)} ${what.padEnd(4)} ${cells.join('; ')}`);
	}
}
console.log(`worst step per plant: ${Object.entries(worst).map(([k, v]) => `${k} ${v.toFixed(1)}${k.endsWith('card') ? (v > 5 ? ' FAIL' : ' pass') : ''}`).join(', ')}`);
