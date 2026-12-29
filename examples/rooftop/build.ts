// The rooftop demo's surfaces: worn plaster, floor tiles, roof tiles and painted wood, and the
// meters that one repeat of each covers.
import type { SketchContext } from '@null3d/engine';
import type { V3 } from '../lib/builder';
import { Noise, random, textureSet } from '../lib/procedural';

const mix = (a: V3, b: V3, t: number): V3 =>
	a.map((x, k) => x + ((b[k] as number) - x) * t) as unknown as V3;
const step = (a: number, b: number, x: number) => {
	const t = Math.min(Math.max((x - a) / (b - a), 0), 1);
	return t * t * (3 - 2 * t);
};

/** How many meters of wall, floor and roof one repeat of each texture covers. */
export const PLASTER_REPEAT = 3;
export const TILE_REPEAT = 1.6;
export const ROOF_REPEAT = 2;
export const CLAY_REPEAT = 0.6;

/** The materials of the place: worn plaster, floor tiles, roof tiles and painted wood. */
export function surfaces({ textures, materials }: Pick<SketchContext, 'textures' | 'materials'>) {
	const noise = new Noise(5);
	const plaster = textureSet(textures, 512, (u, v, out) => {
		const cloud = noise.fbm2(u * 4, v * 4, 5, 4);
		const trowel = noise.fbm2(u * 24, v * 40, 3, 8);
		// Where the plaster fell off, the bricks show, set back from the face.
		const gone = step(0.27, 0.3, noise.fbm2(u * 3 + 0.5, v * 3, 6, 3));
		const row = Math.floor(v * 40);
		const [x, y] = [(u * 12 + (row % 2) * 0.5) % 1, (v * 40) % 1];
		const brick = Math.min(
			step(0, 0.06, x) * step(1, 0.94, x),
			step(0, 0.16, y) * step(1, 0.84, y),
		);
		const crack = step(0.02, 0, Math.abs(noise.fbm2(u * 5, v * 5 + 9, 5, 5)));
		const tone = mix(
			[0.78, 0.72, 0.63],
			[0.66, 0.58, 0.48],
			step(-0.25, 0.35, cloud + trowel * 0.3),
		);
		const clay = mix([0.5, 0.46, 0.41], [0.6, 0.37, 0.27], brick);
		[out.r, out.g, out.b] = mix(mix(tone, [0.42, 0.37, 0.32], crack * 0.35), clay, gone);
		out.height = (1 - gone) * (2.5 + trowel * 0.8 - crack * 0.6) + gone * brick * 1.25;
		out.roughness = 0.93;
		out.occlusion = 1 - gone * 0.35 * (1 - brick) - crack * 0.15;
	});
	const tones = Array.from({ length: 64 }, random(3));
	const floor = textureSet(textures, 512, (u, v, out) => {
		const [x, y] = [u * 8, v * 8];
		const tone = tones[(Math.floor(x) % 8) + (Math.floor(y) % 8) * 8] as number;
		const edge =
			Math.min(x % 1, 1 - (x % 1), y % 1, 1 - (y % 1)) +
			noise.value2(u * 128, v * 128, 128) * 0.008;
		const tile = step(0.025, 0.05, edge);
		const wear = noise.fbm2(u * 8, v * 8, 5, 8);
		const clay = mix([0.62, 0.36, 0.24], [0.74, 0.5, 0.36], tone * 0.7 + wear * 0.6 + 0.15);
		[out.r, out.g, out.b] = mix([0.42, 0.38, 0.33], clay, tile);
		out.height = tile * (1.2 + tone * 0.45) + wear * 0.4;
		out.roughness = 0.62 + 0.3 * (1 - tile) + wear * 0.25;
		out.occlusion = 0.72 + 0.28 * tile;
	});
	const roof = textureSet(textures, 512, (u, v, out) => {
		const [x, y] = [u * 10, v * 6];
		const tone = tones[(Math.floor(x) + Math.floor(y) * 10) % 64] as number;
		// Rows of half-round tiles, each lapped over the row below it.
		const round = Math.sin((x % 1) * Math.PI);
		const lap = y % 1;
		const moss = step(0.12, 0.34, noise.fbm2(u * 6, v * 6 + 3, 5, 6));
		const clay = mix([0.52, 0.27, 0.18], [0.76, 0.47, 0.33], tone * 0.8 + round * 0.2);
		[out.r, out.g, out.b] = mix(clay, [0.4, 0.38, 0.26], moss * 0.55);
		out.height = Math.sqrt(round) * 6.5 - lap * 2.5;
		out.roughness = 0.88;
		out.occlusion = 0.45 + 0.55 * Math.min(round * 1.6, 1) * step(1, 0.86, lap);
	});
	// The whole door: six boards, each with a grain of its own, and paint that wore away at their
	// edges and near the floor.
	const wood = textureSet(textures, 512, (u, v, out) => {
		const board = Math.floor(u * 6);
		const across = (u * 6) % 1;
		const own = tones[board] as number;
		const [x, y] = [board % 2 ? 1 - across : across, v + own * 7];
		const wave = noise.fbm2(x * 1.5 + board * 9, y * 3, 2) * 0.35;
		const grain = noise.fbm2(x * 9 + wave + board * 9, y * 3.5, 4) * 0.5 + 0.5;
		const line = step(0.55, 0.3, grain);
		const rim = step(0.16, 0, Math.min(across, 1 - across));
		const floor = step(0.3, 0, v);
		const chip = noise.fbm2(u * 40, v * 26, 4) + line * 0.15;
		const worn = step(0.42, 0.54, chip * 0.8 + rim * 0.36 + floor * 0.42 + own * 0.08) * 0.9;
		const tone = 0.85 + own * 0.3;
		const paint = mix([0.25, 0.43, 0.41], [0.16, 0.3, 0.3], line * 0.8);
		const bare = mix([0.55, 0.46, 0.35], [0.34, 0.26, 0.19], line);
		[out.r, out.g, out.b] = mix(paint, bare, worn).map((c) => c * tone) as unknown as V3;
		out.height = grain * 1.2 + (1 - worn) * 0.6;
		out.roughness = 0.58 + worn * 0.32;
		out.occlusion = 1 - line * 0.2;
	});
	// Fired clay with damp, lime and dust in it, which the shade of each pot tints.
	const clay = textureSet(textures, 512, (u, v, out) => {
		const cloud = noise.fbm2(u * 6, v * 6, 5, 6);
		const lime = step(0.12, 0.42, noise.fbm2(u * 9, v * 5 + 4, 5, 1));
		const tone = 0.96 + cloud * 0.35;
		[out.r, out.g, out.b] = mix([tone, tone, tone], [0.95, 1, 1], lime * 0.55);
		out.height = cloud * 2.5 + noise.fbm2(u * 48, v * 48, 2, 48) * 0.8;
		out.roughness = 0.9;
	});
	// A geranium's leaf: veins that spread from its stem, and the dark ring around its middle.
	const leaf = textureSet(textures, 256, (u, v, out) => {
		const [x, y] = [u - 0.5, v];
		const [angle, away] = [Math.atan2(x, y + 0.02), Math.hypot(x, y)];
		const fold = Math.abs(((((angle / 0.42 + 0.5) % 1) + 1) % 1) - 0.5);
		const vein = step(0.1, 0.02, fold * away) * step(1.05, 0.3, away);
		const ring = step(0.1, 0, Math.abs(Math.hypot(x, v - 0.5) - 0.27));
		const tone = 0.82 + noise.fbm2(u * 8, v * 8, 3, 8) * 0.4 - ring * 0.24;
		[out.r, out.g, out.b] = mix([tone * 0.95, tone, tone * 0.9], [1, 1, 0.85], vein * 0.5);
		out.height = fold * away * 12 - vein * 1.5;
		out.roughness = 0.55 + vein * 0.2;
	});
	const look = { vertexColors: true, roughness: 1 } as const;
	return {
		plaster: materials.standard({ ...look, ...plaster }),
		floor: materials.standard({ ...look, ...floor }),
		roof: materials.standard({ ...look, ...roof, doubleSided: true }),
		paint: materials.standard({ vertexColors: true, roughness: 0.72 }),
		door: materials.standard({ ...look, ...wood }),
		clay: materials.standard({ ...look, ...clay }),
		leaf: materials.standard({
			...look,
			...leaf,
			doubleSided: true,
			diffuseTransmission: 0.4,
			diffuseTransmissionColor: '#b4d24a',
		}),
		petal: materials.standard({
			vertexColors: true,
			roughness: 0.7,
			doubleSided: true,
			diffuseTransmission: 0.45,
			diffuseTransmissionColor: '#ff4a5e',
		}),
	};
}
