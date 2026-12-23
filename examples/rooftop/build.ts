// The rooftop demo's building kit: a mesh builder whose texture coordinates count meters, so one
// texture keeps its true size on every wall, roof and floor, and the four surfaces of the place.
import type { MeshArrays, SketchContext } from '@null3d/engine';
import { Noise, random, textureSet } from '../lib/procedural';

type V3 = readonly [number, number, number];

/** Collects the faces of walls, roofs and pots into one mesh. */
export class Builder {
	private readonly positions: number[] = [];
	private readonly normals: number[] = [];
	private readonly uvs: number[] = [];
	private readonly colors: number[] = [];
	private readonly indices: number[] = [];
	/** The shade of the faces that follow, which stands for dirt, damp and a second color. */
	shade: V3 = [1, 1, 1];

	/** A flat face with its corners in order against the clock, as its front shows them. */
	face(...corners: V3[]): this {
		const [a, b, c] = corners as [V3, V3, V3];
		const along = [b[0] - a[0], b[1] - a[1], b[2] - a[2]] as const;
		const other = [c[0] - a[0], c[1] - a[1], c[2] - a[2]] as const;
		const n = unit([
			along[1] * other[2] - along[2] * other[1],
			along[2] * other[0] - along[0] * other[2],
			along[0] * other[1] - along[1] * other[0],
		]);
		// The texture runs level along the face and up its slope, in meters.
		const right = Math.abs(n[1]) > 0.98 ? ([1, 0, 0] as const) : unit([n[2], 0, -n[0]]);
		const up = [
			n[1] * right[2] - n[2] * right[1],
			n[2] * right[0] - n[0] * right[2],
			n[0] * right[1] - n[1] * right[0],
		];
		const first = this.positions.length / 3;
		for (const p of corners) {
			this.positions.push(...p);
			this.normals.push(...n);
			this.uvs.push(
				p[0] * right[0] + p[1] * right[1] + p[2] * right[2],
				p[0] * (up[0] as number) + p[1] * (up[1] as number) + p[2] * (up[2] as number),
			);
			this.colors.push(...this.shade);
		}
		for (let k = 2; k < corners.length; k++) this.indices.push(first, first + k - 1, first + k);
		return this;
	}

	/** A box between two corners. */
	box([x, y, z]: V3, [X, Y, Z]: V3): this {
		return this.face([x, y, Z], [X, y, Z], [X, Y, Z], [x, Y, Z])
			.face([X, y, z], [x, y, z], [x, Y, z], [X, Y, z])
			.face([X, y, Z], [X, y, z], [X, Y, z], [X, Y, Z])
			.face([x, y, z], [x, y, Z], [x, Y, Z], [x, Y, z])
			.face([x, Y, Z], [X, Y, Z], [X, Y, z], [x, Y, z])
			.face([x, y, z], [X, y, z], [X, y, Z], [x, y, Z]);
	}

	/** A roof of two slopes over a box's plan, with eaves that stand out, and its two gable ends. */
	gable([x, y, z]: V3, [X, , Z]: V3, rise: number, eave = 0.25): this {
		const mid = (z + Z) / 2;
		const drop = (eave * rise) / (Z - mid);
		const [l, r, f, b] = [x - eave, X + eave, Z + eave, z - eave];
		return this.face([l, y - drop, f], [r, y - drop, f], [r, y + rise, mid], [l, y + rise, mid])
			.face([r, y - drop, b], [l, y - drop, b], [l, y + rise, mid], [r, y + rise, mid])
			.face([X, y, Z], [X, y, z], [X, y + rise, mid])
			.face([x, y, z], [x, y, Z], [x, y + rise, mid]);
	}

	/** A profile of radii and heights turned around an upright axis, as a pot or a pole. */
	turn([x, y, z]: V3, profile: readonly (readonly [number, number])[], sides = 20): this {
		const first = this.positions.length / 3;
		profile.forEach(([radius, height], k) => {
			const [below, above] = [
				profile[Math.max(k - 1, 0)],
				profile[Math.min(k + 1, profile.length - 1)],
			];
			const [out, rise] = [
				(above?.[1] ?? 0) - (below?.[1] ?? 0),
				(below?.[0] ?? 0) - (above?.[0] ?? 0),
			];
			const length = Math.hypot(out, rise) || 1;
			for (let s = 0; s <= sides; s++) {
				const angle = (s / sides) * Math.PI * 2;
				const [c, i] = [Math.cos(angle), Math.sin(angle)];
				this.positions.push(x + radius * c, y + height, z - radius * i);
				this.normals.push((c * out) / length, rise / length, (-i * out) / length);
				this.uvs.push((s / sides) * radius * 6.28, height);
				this.colors.push(...this.shade);
			}
			if (k === 0) return;
			for (let s = 0; s < sides; s++) {
				const at = first + (k - 1) * (sides + 1) + s;
				const next = at + sides + 1;
				this.indices.push(at, at + 1, next, next, at + 1, next + 1);
			}
		});
		return this;
	}

	/** A round leaf with lobes, or one petal of a flower, cupped toward its face. Its texture spans it. */
	leaf(stem: V3, tip: V3, face: V3, width: number, lobes: number): this {
		const along = [tip[0] - stem[0], tip[1] - stem[1], tip[2] - stem[2]] as const;
		const long = Math.hypot(...along);
		const across = unit([
			along[1] * face[2] - along[2] * face[1],
			along[2] * face[0] - along[0] * face[2],
			along[0] * face[1] - along[1] * face[0],
		]);
		const first = this.positions.length / 3;
		const rim = lobes * 2 + 2;
		// The first point lies in the leaf's middle, and the rim starts and ends at the stem.
		for (let k = -1; k <= rim; k++) {
			const angle = (k / rim) * Math.PI * 2;
			const out = k < 0 ? 0 : k % rim === 0 ? 0.72 : k % 2 ? 1 : 0.84;
			const [x, y] = [-Math.sin(angle) * out * 0.5, 0.5 - Math.cos(angle) * out * 0.5];
			const cup = out * out * 0.13 * long;
			const lean = [across[0] * -x, across[1] * -x, across[2] * -x] as const;
			this.positions.push(
				stem[0] + along[0] * y + across[0] * x * width + face[0] * cup,
				stem[1] + along[1] * y + across[1] * x * width + face[1] * cup,
				stem[2] + along[2] * y + across[2] * x * width + face[2] * cup,
			);
			this.normals.push(...unit([face[0] + lean[0], face[1] + lean[1], face[2] + lean[2]]));
			this.uvs.push(x + 0.5, y);
			this.colors.push(...this.shade);
			if (k > 0) this.indices.push(first, first + k + 1, first + k);
		}
		return this;
	}

	/** The numbers of the mesh. Its texture repeats once in every `repeat` meters, counted from
	 * `from`, across and up. */
	arrays(
		repeat: number | readonly [number, number] = 1,
		from: readonly [number, number] = [0, 0],
	): MeshArrays {
		const size = typeof repeat === 'number' ? [repeat, repeat] : repeat;
		return {
			positions: new Float32Array(this.positions),
			normals: new Float32Array(this.normals),
			uvs: new Float32Array(
				this.uvs.map((x, k) => (x - (from[k % 2] as number)) / (size[k % 2] as number)),
			),
			colors: new Float32Array(this.colors),
			indices: new Uint32Array(this.indices),
		};
	}
}

const unit = (v: readonly number[]): V3 => {
	const l = Math.hypot(...v) || 1;
	return v.map((x) => x / l) as unknown as V3;
};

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

/** Whether a point lies in the palm, with its height as 1 and its middle at 0: a straight trunk with
 * rings, and a round crown of fan leaves whose ends are cut into points. */
function inPalm(x: number, y: number): boolean {
	const [foot, crown] = [-0.42, 0.13];
	const side = Math.abs(x);
	if (y < foot || side > 0.3) return false;
	// The trunk tapers from its foot, and thin rings cross it where old leaves stood.
	const wide = 0.024 + 0.016 * ((crown - y) / (crown - foot)) + 0.03 * Math.exp((foot - y) * 30);
	if (y < crown && side < wide) return ((y - foot) * 17) % 1 > 0.13;
	// Nine fans on short stalks, long and short in turn, with a gap between each two.
	for (let k = 0; k < 5; k++) {
		const turn = k * 0.62;
		const long = k === 4 ? 0.2 : k % 2 ? 0.18 : 0.21;
		const [dx, dy] = [Math.sin(turn), Math.cos(turn)];
		const [out, over] = [side * dx + (y - crown) * dy, side * dy - (y - crown) * dx];
		if (out > 0 && out < 0.09 && Math.abs(over) < 0.01) return true;
		if (out < 0.06 || Math.abs(over) > out - 0.06) continue;
		const [angle, away] = [Math.atan2(over, out - 0.06), Math.hypot(over, out - 0.06)];
		const fold = Math.abs(((((angle / 0.2 + 0.5) % 1) + 1) % 1) - 0.5) * 2;
		if (Math.abs(angle) < 0.4 && away < long * Math.cos(angle * 1.6) * (1.06 - 0.3 * fold))
			return true;
	}
	return false;
}

/** The picture of a flag with a golden palm, on deep red in a narrow gold border. Its two halves are
 * alike, so both sides of the cloth show it. */
export function banner(textures: SketchContext['textures'], width: number, height: number) {
	const data = new Uint8Array(width * height * 4);
	const [red, gold] = [[112, 12, 18] as const, [226, 170, 58] as const];
	const fine = 2;
	for (let k = 0; k < width * height; k++) {
		let share = 0;
		for (let part = 0; part < fine * fine; part++) {
			const x = ((k % width) + ((part % fine) + 0.5) / fine - width / 2) / height;
			const y = 0.5 - (Math.floor(k / width) + (Math.floor(part / fine) + 0.5) / fine) / height;
			const edge = Math.min(width / height / 2 - Math.abs(x), 0.5 - Math.abs(y));
			if ((edge > 0.045 && edge < 0.062) || inPalm(x, y)) share += 1 / fine / fine;
		}
		data.set([...red.map((c, i) => Math.round(c + ((gold[i] as number) - c) * share)), 255], k * 4);
	}
	return textures.fromData({
		width,
		height,
		data,
		colorSpace: 'srgb',
		mipmaps: true,
		anisotropy: 8,
	});
}
