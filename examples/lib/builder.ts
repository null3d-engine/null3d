// A mesh builder for walls, roofs, steps, pots and poles that a demo makes in code. Its texture
// coordinates count meters, so one texture keeps its true size on every wall, roof and floor.
import type { MeshArrays } from '@null3d/engine';

export type V3 = readonly [number, number, number];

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

/** A vector of length 1. */
export const unit = (v: readonly number[]): V3 => {
	const l = Math.hypot(...v) || 1;
	return v.map((x) => x / l) as unknown as V3;
};
