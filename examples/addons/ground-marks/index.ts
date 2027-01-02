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
	 * that touches the ground. A jump of more than 3 m in one frame starts a new track.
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
/** The drawn frames that a footprint stays in the pass's values, so a dropped frame loses none. */
const HOLD = 4;
/** The frames that press the marks of the start, so their texture has reached the GPU. */
const OPENING = 30;
/** The places that a wheel's line spans, one for each frame at speed, and the least way between two. */
const PLACES = 4;
const APART = 0.04;
/** The jump in one frame that starts a new track, in meters. */
const JUMP = 3;
/** The distance between two ribs of the tread, in meters, as `MARK_RIBS` in the shader. */
const RIBS = 0.055;
/** The most footprints that wait for a free place. */
const WAITING = 16;
/** The numbers of one waiting footprint: the line, the radius and the depth. */
const STRIDE = 6;
/**
 * The least that the marks heal at once, in meters. The map holds half floats, whose steps near 10 cm
 * are 0.06 mm apart, so a smaller share would round back to the same depth.
 */
const LEAST_HEAL = 2.4e-4;

/** A wheel's last places, oldest first: x, z and the way rolled up to there, in meters. */
interface Track {
	readonly places: Float64Array;
	count: number;
	radius: number;
	depth: number;
	/** True where the wheel has moved since its line was sent. */
	moved: boolean;
}

/** Makes the marks of one square of ground. The ground material reads `texture` with `square`. */
export function createGroundMarks(
	{
		render,
		textures,
		time,
		engine,
	}: Pick<SketchContext, 'render' | 'textures' | 'time' | 'engine'>,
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

	/** The frames that each slot still holds a footprint. */
	const held = new Uint8Array(SLOTS);
	const tracks: Track[] = Array.from({ length: SLOTS }, () => ({
		places: new Float64Array(PLACES * 3),
		count: 0,
		radius: 0,
		depth: 0,
		moved: false,
	}));
	const waiting = new Float32Array(WAITING * STRIDE);
	let [oldest, count, running, healing] = [0, 0, false, 0];
	/** The slot that the next frame looks at first, so the wheels lend their slots in turn. */
	let turn = 0;
	/** The frames that each slot's mark stays in the values, for a frame that is not drawn. */
	const kept = new Uint8Array(SLOTS);
	// While the page loads, frames run that draw nothing. Footprints and the marks of the start wait
	// until the first frame is there. A wheel's track begins with that frame.
	let shown = false;
	void engine.firstFrame.then(() => {
		shown = true;
	});
	/** The frames that still press the marks of the start. */
	let opening = before ? OPENING : 0;
	/** The frames that run the pass over a smoothed square. */
	let settle = 0;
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
		kept[slot] = HOLD;
		deepest = Math.max(deepest, depth);
	};
	/** Gives the oldest waiting footprint a slot, which it keeps for a few drawn frames. */
	const putFoot = (slot: number): void => {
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
		held[slot] = HOLD;
		oldest = (oldest + 1) % WAITING;
		count--;
	};
	/** Gives a wheel's slot the line over its last places. */
	const putWheel = (slot: number, track: Track): void => {
		const { places, radius, depth } = track;
		const last = (track.count - 1) * 3;
		put(
			slot,
			places[0] as number,
			places[1] as number,
			places[last] as number,
			places[last + 1] as number,
			radius,
			depth,
			0.01 + 0.98 * (((places[2] as number) / RIBS) % 1),
		);
		track.moved = false;
	};

	const texture = textures.fromPass(pass);
	const square: [number, number, number, number] = [center[0], center[1], size, 0];
	return {
		texture,
		square,
		foot(x, z, heading, shape) {
			// A full line of prints lets its oldest one go. The steps before a held picture keep only the
			// newest ones, since one frame alone draws them.
			if (count === (time.drawn ? WAITING : SLOTS)) {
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
			const track = tracks[wheel];
			if (!track) throw new RangeError(`roll() got wheel ${wheel}; it takes 0, 1, 2 or 3.`);
			track.radius = shape?.radius ?? 0.1;
			track.depth = shape?.depth ?? 0.04;
			const { places } = track;
			const last = (track.count - 1) * 3;
			const way =
				track.count > 0
					? Math.hypot(x - (places[last] as number), z - (places[last + 1] as number))
					: Number.POSITIVE_INFINITY;
			// A wheel that stands still has its mark already.
			if (way < 0.002) return;
			track.moved = true;
			if (way > JUMP) {
				track.count = 1;
				places[0] = x;
				places[1] = z;
				places[2] = 0;
				return;
			}
			const rolled = (places[last + 2] as number) + way;
			// The newest place follows the wheel until it is far enough from the one before it.
			const prior = last - 3;
			const near =
				track.count > 1 &&
				Math.hypot(
					(places[last] as number) - (places[prior] as number),
					(places[last + 1] as number) - (places[prior + 1] as number),
				) < APART;
			// While a footprint holds the wheel's slot, the line keeps its start, so no gap is left.
			if (!near && track.count === PLACES) {
				if (held[wheel]) places.copyWithin(3, 6);
				else places.copyWithin(0, 3);
			} else if (!near) track.count++;
			const at = (track.count - 1) * 3;
			places[at] = x;
			places[at + 1] = z;
			places[at + 2] = rolled;
		},
		update(dt, ground) {
			// A frame that no GPU pass draws, such as the steps before a held picture, presses nothing.
			if (!time.drawn) return;
			// Feet take the slots without a wheel first. Where every slot has a wheel, one foot at a time
			// borrows a slot, and the wheel's line then reaches back over the frames that it missed.
			let [feet, free] = [0, 0];
			for (let slot = 0; slot < SLOTS; slot++) {
				if ((held[slot] as number) > 1) feet++;
				else if (!tracks[slot]?.moved) free++;
			}
			let awake = false;
			const from = turn;
			for (let k = 0; k < SLOTS; k++) {
				const slot = (from + k) % SLOTS;
				const track = tracks[slot] as Track;
				if (held[slot] && shown) held[slot] = (held[slot] as number) - 1;
				if (!held[slot]) {
					if (count > 0 && (!track.moved || (feet === 0 && free === 0))) {
						if (track.moved) turn = (slot + 1) % SLOTS;
						putFoot(slot);
						feet++;
					} else if (track.moved) putWheel(slot, track);
					else if (kept[slot]) kept[slot] = (kept[slot] as number) - 1;
					else values[20 + slot] = 0;
				}
				awake ||= (values[20 + slot] as number) > 0;
			}
			// The marks heal while any of them is left, in shares that the map can hold.
			deepest = Math.max(deepest - heal * dt, 0);
			if (heal > 0 && (deepest > 0 || healing > 0)) healing += heal * dt;
			values[3] = healing >= LEAST_HEAL ? healing : 0;
			if (values[3] > 0) healing = 0;
			const busy = awake || settle > 0 || opening > 0 || (values[3] as number) > 0;
			if (settle > 0) settle--;
			if (busy) render.setPassUniforms(pass, values);
			if (opening > 0 && shown && first.uploaded) {
				opening--;
				// The map keeps the marks of the start from here on. The pass reads their texture no more a
				// few frames before it goes.
				if (opening === HOLD) values[28] = 0;
				if (opening === 0) first.destroy();
			}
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
			kept.fill(0);
			for (const track of tracks) {
				track.count = 0;
				track.moved = false;
			}
			values.fill(0, 20, 29);
			count = 0;
			deepest = 0;
			healing = 0;
			if (opening > 0) first.destroy();
			opening = 0;
			// The cleared map shows once the pass has run again.
			settle = HOLD;
		},
		destroy() {
			render.removePass(pass);
			if (opening > 0 || !before) first.destroy();
		},
	};
}
