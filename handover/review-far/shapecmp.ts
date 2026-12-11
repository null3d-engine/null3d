// The overlap of the card's outline and the plain mesh's outline at the same distance and pose, in
// screen space (pixels darker than the sky by a set step), for each plant and camera turn.
//   bun shapecmp.ts runs/v3-top88-unlit <dist trees> <dist shrubs>
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
const { decodePngFile } = await import('/private/tmp/claude-501/-Users-ram-orca-workspaces-null3d-encantado/6e7fd26f-e192-4c86-93be-b8acf83ab1ee/scratchpad/review-far-card/packages/cli/src/png.js');
const [prefix, dt, ds] = process.argv.slice(2) as [string, string, string];
const dir = dirname(prefix);
const base = basename(prefix);
type Row = { variant: string; kind: string; dist: number; at?: [number, number]; error?: string };
const rows: Row[] = [];
for (const f of readdirSync(dir)) if (f.startsWith(`${base}-`) && f.endsWith('.jsonl'))
	for (const line of readFileSync(join(dir, f), 'utf8').split('\n')) if (line.trim()) rows.push(JSON.parse(line));
const mask = (r: Row) => {
	const p = join(prefix, `${r.kind}-${String(r.dist).padStart(3, '0')}-${r.variant}.png`);
	if (!existsSync(p) || !r.at) return undefined;
	const img = decodePngFile(new Uint8Array(readFileSync(p)));
	const d = img.data, c = img.channels;
	const sky = 0.2126 * d[0] + 0.7152 * d[1] + 0.0722 * d[2];
	const set = new Set<number>();
	for (let y = 0; y < img.height; y++) for (let x = 0; x < img.width; x++) {
		const i = (y * img.width + x) * c;
		if (sky - (0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]) > 20) set.add((r.at[1] + y) * 10000 + r.at[0] + x);
	}
	return set;
};
const turnOf = (r: Row) => Number(r.variant.replace(/\D*(\d+)@.*/, '$1'));
for (const kind of ['stone-pine', 'olive', 'holm-oak', 'cypress', 'oleander']) {
	const dist = Number(kind === 'oleander' ? ds : dt);
	const cells: string[] = [];
	for (const turn of [...new Set(rows.map(turnOf))].sort((a, b) => a - b)) {
		const pick = (v: string) => rows.find((r) => r.kind === kind && r.dist === dist && r.variant.startsWith(`${v}${turn}@`) && !r.error);
		const a = pick('plain'), b = pick('card');
		const ma = a && mask(a), mb = b && mask(b);
		if (!ma || !mb) { cells.push(`${turn}: -`); continue; }
		let inter = 0;
		for (const k of ma) if (mb.has(k)) inter++;
		cells.push(`${turn}: ${((100 * inter) / (ma.size + mb.size - inter)).toFixed(0)}% (${ma.size}/${mb.size} px)`);
	}
	console.log(`${kind.padEnd(10)} outline overlap, plain/card pixels: ${cells.join(', ')}`);
}
