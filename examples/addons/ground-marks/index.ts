// Marks in soft ground for null3D scenes: the soles of feet and the tires of wheels press into snow,
// sand or mud, push up a rim beside them, and stay until they heal. A map from above holds a square of
// the ground: how deep each point lies, and how high the rim stands. One small GPU pass presses the
// newest marks into the map, so a mark costs the same however many lie there already, and a frame in
// which nothing moves runs no pass at all. The scene's own ground material reads the map: it bends its
// normal by the slope and darkens the floor of a print. See the README for the lines that it needs.
import {
	defineFeature,
	type Material,
	type MaterialOptions,
	type SketchContext,
	type Texture,
} from '@null3d/engine';
import fallback from './marks.fallback.wgsl';
import shader from './marks.wgsl';

/** Options of `createGroundMarks`. */
export interface GroundMarksOptions {
	/** The middle of the square that takes marks, as x and z in meters. The default is the origin. */
	center?: readonly [number, number];
	/** The side of the square in meters. The default is 12. */
	size?: number;
	/** The texels along each side of the map. The default is 768, which gives 1.6 cm at 12 m. */
	texels?: number;
	/** How much shallower a mark gets each second, in meters. The default is 0: marks stay. */
	heal?: number;
	/**
	 * The marks that lie there from the start: how deep the ground lies at a place, in meters, or
	 * below 0 for a rim that stands over it. It is asked once for each texel.
	 */
	start?: (x: number, z: number) => number;
}

/** The shape of one mark. */
export interface MarkShape {
	/** Half the mark's width in meters. The default is 0.055 for a foot and 0.1 for a wheel. */
	radius?: number;
	/** How deep it presses, in meters. The default is 0.05 for a foot and 0.04 for a wheel. */
	depth?: number;
}

/** The shape of a footprint. */
export interface FootShape extends MarkShape {
	/** The sole's length in meters. The default is 0.29. */
	length?: number;
}

/** The marks of one square of ground. */
export interface GroundMarks {
	/** The map: red is how deep the ground lies and green how high the rim stands, in meters. */
	readonly texture: Texture;
	/**
	 * The value of the reader's `square: vec4f`: the square's middle in x and z, its side in meters,
	 * and the layer of the texture that holds the newest map.
	 */
	readonly square: readonly [number, number, number, number];
	/** Presses a footprint. `heading` is the way the toe points: 0 looks along +z, as `Math.atan2(x, z)`. */
	foot(x: number, z: number, heading: number, shape?: FootShape): void;
	/**
	 * Rolls wheel `wheel`, a number from 0 to 3, on to a place. Call it once a frame for each wheel
	 * that touches the ground. A jump of more than a meter starts a new track.
	 */
	roll(wheel: number, x: number, z: number, shape?: MarkShape): void;
	/**
	 * Sends the frame's marks to the GPU, and writes `square` into the ground material that reads
	 * them. Call it once a frame, after `foot` and `roll`.
	 */
	update<Values extends MaterialOptions & { square?: readonly number[] }>(
		dt: number,
		ground: Material<Values>,
	): void;
	/** Smooths the whole square. */
	clear(): void;
	/** Removes the pass and its map. */
	destroy(): void;
}

/** The marks that one run of the pass presses. */
const SLOTS = 4;
/** The frames that a mark stays in the pass's values, so a frame that is not drawn loses none. */
const HOLD = 4;
/** The frames that press the marks of the start, so their texture has reached the GPU. */
const OPENING = 30;
/** The way that a wheel's line reaches back, in meters, and the jump that starts a new track. */
const REACH = 0.12;
const JUMP = 1;
/** The distance between two ribs of the tread, in meters, as `MARK_RIBS` in the shader. */
const RIBS = 0.055;
/** The most footprints that wait for a free place. */
const WAITING = 16;
/** The numbers of one waiting footprint: the line, the radius and the depth. */
const STRIDE = 6;

/** Makes the marks of one square of ground. The ground material reads `texture` with `square`. */
export function createGroundMarks(
	{ render, textures, time }: Pick<SketchContext, 'render' | 'textures' | 'time'>,
	options: GroundMarksOptions = {},
): GroundMarks {
	const { center = [0, 0], size = 12, texels = 768, heal = 0, start } = options;
	const values: number[] = [center[0], center[1], size, ...new Array<number>(29).fill(0)];
	let deepest = 0;
	const before = start && new Float32Array(texels * texels * 4);
	if (start && before)
		for (let k = 0; k < texels * texels; k++) {
			const depth = start(
				center[0] + (((k % texels) + 0.5) / texels - 0.5) * size,
				center[1] + ((Math.floor(k / texels) + 0.5) / texels - 0.5) * size,
			);
			before[k * 4] = Math.max(depth, 0);
			before[k * 4 + 1] = Math.max(-depth, 0);
			deepest = Math.max(deepest, depth);
		}
	const first = textures.fromData({
		width: before ? texels : 1,
		height: before ? texels : 1,
		data: before ?? new Float32Array(4),
		format: 'rgba16float',
		colorSpace: 'linear',
	});
	const pass = render.addPass({
		kind: 'compute',
		description: defineFeature({
			name: 'ground-marks',
			frame: 'background',
			kind: 'compute',
			outputs: { groundMarks: { default: 'black' } },
		}),
		wgsl: shader,
		fallback: { wgsl: fallback },
		format: 'rgba16float',
		size: [texels, texels],
		history: true,
		textures: [first],
		steps: 0,
		values,
	});

	// The frames that each slot still holds its mark, and the wheels' last places: where the line
	// starts, a later place that becomes the next start, and the way rolled up to the start.
	const held = new Uint8Array(SLOTS);
	const wheels = new Float64Array(SLOTS * 5);
	const rolling = new Uint8Array(SLOTS);
	const waiting = new Float32Array(WAITING * STRIDE);
	let [oldest, count, running] = [0, 0, false];
	// The runs that still press the marks of the start, or smooth the square.
	let settle = before ? OPENING : 0;
	values[28] = before ? 1 : 0;

	const put = (
		slot: number,
		ax: number,
		az: number,
		bx: number,
		bz: number,
		radius: number,
		depth: number,
		ribs: number,
	): void => {
		const line = 4 + slot * 4;
		values[line] = ax;
		values[line + 1] = az;
		values[line + 2] = bx;
		values[line + 3] = bz;
		values[20 + slot] = radius;
		// The whole part is the depth in tenths of a millimeter, and the fraction the tread's ribs.
		values[24 + slot] = Math.round(depth * 1e4) + ribs;
		held[slot] = HOLD;
		deepest = Math.max(deepest, depth);
	};

	const texture = textures.fromPass(pass);
	const square: [number, number, number, number] = [center[0], center[1], size, 0];
	return {
		texture,
		square,
		foot(x, z, heading, shape) {
			// A full line of prints lets its oldest one go.
			if (count === WAITING) {
				oldest = (oldest + 1) % WAITING;
				count--;
			}
			const radius = shape?.radius ?? 0.055;
			const half = Math.max((shape?.length ?? 0.29) / 2 - radius, 0);
			const [dx, dz] = [Math.sin(heading) * half, Math.cos(heading) * half];
			const at = ((oldest + count) % WAITING) * STRIDE;
			waiting[at] = x - dx;
			waiting[at + 1] = z - dz;
			waiting[at + 2] = x + dx;
			waiting[at + 3] = z + dz;
			waiting[at + 4] = radius;
			waiting[at + 5] = shape?.depth ?? 0.05;
			count++;
		},
		roll(wheel, x, z, shape) {
			const at = wheel * 5;
			const fresh =
				!rolling[wheel] ||
				Math.hypot(x - (wheels[at + 2] as number), z - (wheels[at + 3] as number)) > JUMP;
			if (fresh) {
				rolling[wheel] = 1;
				wheels[at] = wheels[at + 2] = x;
				wheels[at + 1] = wheels[at + 3] = z;
				wheels[at + 4] = 0;
			} else if (
				Math.hypot(x - (wheels[at + 2] as number), z - (wheels[at + 3] as number)) > REACH
			) {
				const [nx, nz] = [wheels[at + 2] as number, wheels[at + 3] as number];
				const way = Math.hypot(nx - (wheels[at] as number), nz - (wheels[at + 1] as number));
				wheels[at + 4] = ((wheels[at + 4] as number) + way / RIBS) % 1;
				wheels[at] = nx;
				wheels[at + 1] = nz;
				wheels[at + 2] = x;
				wheels[at + 3] = z;
			} else if (
				Math.hypot(x - (values[6 + wheel * 4] as number), z - (values[7 + wheel * 4] as number)) <
				0.002
			) {
				// A wheel that stands still has its mark already.
				return;
			}
			put(
				wheel,
				wheels[at] as number,
				wheels[at + 1] as number,
				x,
				z,
				shape?.radius ?? 0.1,
				shape?.depth ?? 0.04,
				0.01 + 0.98 * (wheels[at + 4] as number),
			);
		},
		update(dt, ground) {
			// A frame that no GPU pass draws, such as the steps before a held picture, presses nothing.
			if (!time.drawn) return;
			for (let slot = 0; slot < SLOTS; slot++) {
				if (held[slot]) {
					held[slot] = (held[slot] as number) - 1;
					continue;
				}
				if (count > 0) {
					const at = oldest * STRIDE;
					put(
						slot,
						waiting[at] as number,
						waiting[at + 1] as number,
						waiting[at + 2] as number,
						waiting[at + 3] as number,
						waiting[at + 4] as number,
						waiting[at + 5] as number,
						0,
					);
					oldest = (oldest + 1) % WAITING;
					count--;
				} else values[20 + slot] = 0;
			}
			// The marks heal while any of them is left.
			deepest = Math.max(deepest - heal * dt, 0);
			values[3] = heal * dt;
			let busy = (heal > 0 && deepest > 0) || settle > 0;
			if (settle > 0 && --settle === 0) values[28] = 0;
			for (let slot = 0; slot < SLOTS; slot++) busy ||= (held[slot] as number) > 0;
			if (busy) render.setPassUniforms(pass, values);
			if (busy !== running) {
				running = busy;
				render.setPassSteps(pass, busy ? 1 : 0);
			}
			square[3] = texture.layer;
			ground.setUniform('square', square);
		},
		clear() {
			render.resetPass(pass);
			held.fill(0);
			rolling.fill(0);
			values.fill(0, 20, 24);
			count = 0;
			deepest = 0;
			// The cleared map shows once the pass has run again.
			settle = HOLD;
			values[28] = 0;
		},
		destroy() {
			render.removePass(pass);
			first.destroy();
		},
	};
}
