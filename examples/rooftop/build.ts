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

	/** A leaf or a petal: two triangles from its stem to its tip, folded a little at the middle. */
	leaf(stem: V3, tip: V3, width: number, spin: number): this {
		const along = unit([tip[0] - stem[0], tip[1] - stem[1], tip[2] - stem[2]]);
		const across = unit([
			along[2] * Math.cos(spin) - along[1] * Math.sin(spin),
			0.4 * Math.sin(spin),
			-along[0],
		]);
		const at = (side: number): V3 =>
			[0, 1, 2].map(
				(k) =>
					((stem[k] as number) + (tip[k] as number)) / 2 + (across[k] as number) * width * side,
			) as unknown as V3;
		return this.face(stem, at(0.5), tip, at(-0.5));
	}

	/** The numbers of the mesh, whose texture repeats once in every `repeat` meters. */
	arrays(repeat = 1): MeshArrays {
		return {
			positions: new Float32Array(this.positions),
			normals: new Float32Array(this.normals),
			uvs: new Float32Array(this.uvs.map((x) => x / repeat)),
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

/** The materials of the place: worn plaster, floor tiles, roof tiles and painted wood. */
export function surfaces({ textures, materials }: Pick<SketchContext, 'textures' | 'materials'>) {
	const noise = new Noise(5);
	const plaster = textureSet(textures, 1024, (u, v, out) => {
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
		out.height = (1 - gone) * (5 + trowel * 1.6 - crack * 1.2) + gone * brick * 2.5;
		out.roughness = 0.93;
		out.occlusion = 1 - gone * 0.35 * (1 - brick) - crack * 0.15;
	});
	const tones = Array.from({ length: 64 }, random(3));
	const floor = textureSet(textures, 1024, (u, v, out) => {
		const [x, y] = [u * 8, v * 8];
		const tone = tones[(Math.floor(x) % 8) + (Math.floor(y) % 8) * 8] as number;
		const edge =
			Math.min(x % 1, 1 - (x % 1), y % 1, 1 - (y % 1)) +
			noise.value2(u * 128, v * 128, 128) * 0.008;
		const tile = step(0.025, 0.05, edge);
		const wear = noise.fbm2(u * 8, v * 8, 5, 8);
		const clay = mix([0.62, 0.36, 0.24], [0.74, 0.5, 0.36], tone * 0.7 + wear * 0.6 + 0.15);
		[out.r, out.g, out.b] = mix([0.42, 0.38, 0.33], clay, tile);
		out.height = tile * (2.4 + tone * 0.9) + wear * 0.8;
		out.roughness = 0.62 + 0.3 * (1 - tile) + wear * 0.25;
		out.occlusion = 0.72 + 0.28 * tile;
	});
	const roof = textureSet(textures, 1024, (u, v, out) => {
		const [x, y] = [u * 10, v * 6];
		const tone = tones[(Math.floor(x) + Math.floor(y) * 10) % 64] as number;
		// Rows of half-round tiles, each lapped over the row below it.
		const round = Math.sin((x % 1) * Math.PI);
		const lap = y % 1;
		const moss = step(0.12, 0.34, noise.fbm2(u * 6, v * 6 + 3, 5, 6));
		const clay = mix([0.52, 0.27, 0.18], [0.76, 0.47, 0.33], tone * 0.8 + round * 0.2);
		[out.r, out.g, out.b] = mix(clay, [0.4, 0.38, 0.26], moss * 0.55);
		out.height = Math.sqrt(round) * 13 - lap * 5;
		out.roughness = 0.88;
		out.occlusion = 0.45 + 0.55 * Math.min(round * 1.6, 1) * step(1, 0.86, lap);
	});
	const look = { vertexColors: true, roughness: 1 } as const;
	return {
		plaster: materials.standard({ ...look, ...plaster }),
		floor: materials.standard({ ...look, ...floor }),
		roof: materials.standard({ ...look, ...roof, doubleSided: true }),
		paint: materials.standard({ vertexColors: true, roughness: 0.72 }),
		leaf: materials.standard({
			vertexColors: true,
			roughness: 0.6,
			doubleSided: true,
			diffuseTransmission: 0.35,
			diffuseTransmissionColor: '#8fae3c',
		}),
	};
}
