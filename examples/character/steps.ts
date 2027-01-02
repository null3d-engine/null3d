// The Knight's steps. Its walk and its run touch the ground at the same two points of their cycle,
// the left foot early and the right foot half a cycle later, so the steps need only the cycle's own
// place. The engine moves a blend through one cycle in the length of its clips, averaged by their
// weights, and this counts the same.
import { math } from '@null3d/engine';
import type { FootShape, GroundMarks, GroundMarksOptions } from '../addons/ground-marks/index';

/** The clips of the gait: the speed at which each one plays in full, and its length in seconds. */
export const GAIT = [
	{ clip: 'Idle', speed: 0, length: 1.067 },
	{ clip: 'Walking_A', speed: 1.4, length: 1.067 },
	{ clip: 'Running_A', speed: 4.5, length: 0.8 },
] as const;
/** The share of the cycle at which each foot bears the weight, and its place beside the middle. */
const FEET = [
	{ at: 0.18, side: 0.17 },
	{ at: 0.68, side: -0.17 },
] as const;
/** The Knight's boot, in meters. */
const BOOT: FootShape = { length: 0.3, radius: 0.075, depth: 0.055 };
/** The Knight's capsule for the soft shadow in the shade: its radius and the top of its helmet, in meters. */
const CAPSULE = { radius: 0.4, top: 2.31 } as const;

/** Writes the Knight's capsule at `at` into `out`, for `scene.setCapsuleShadows`, with no allocation. */
export function knightCapsule(at: ArrayLike<number>, out: Float32Array): void {
	const x = at[0] as number;
	const y = at[1] as number;
	const z = at[2] as number;
	out[0] = x;
	out[1] = y + CAPSULE.radius;
	out[2] = z;
	out[3] = x;
	out[4] = y + CAPSULE.top - CAPSULE.radius;
	out[5] = z;
	out[6] = CAPSULE.radius;
}

/** The steps of an earlier walk round the yard, which lie in the snow from the start. */
const EARLIER = 22;

/** The length of one cycle at a speed, in seconds. */
function cycle(speed: number): number {
	for (let k = 1; k < GAIT.length; k++) {
		const [low, high] = [GAIT[k - 1], GAIT[k]] as [(typeof GAIT)[number], (typeof GAIT)[number]];
		if (speed <= high.speed)
			return math.mapLinear(speed, low.speed, high.speed, low.length, high.length);
	}
	return GAIT[GAIT.length - 1]?.length ?? 1;
}

/** Counts the cycle and presses a boot into the snow at each step. */
export function createSteps(marks: GroundMarks) {
	let phase = 0;
	return {
		/** Moves the gait on. `heading` is the way that the Knight faces: 0 looks along +z. */
		step(dt: number, speed: number, x: number, z: number, heading: number): void {
			const before = phase;
			phase = (phase + dt / cycle(speed)) % 1;
			if (speed < 0.3) return;
			const [s, c] = [Math.sin(heading), Math.cos(heading)];
			for (let k = 0; k < FEET.length; k++) {
				const { at, side } = FEET[k] as (typeof FEET)[number];
				const passed = before <= phase ? before < at && at <= phase : before < at || at <= phase;
				if (passed) marks.foot(x + c * side, z - s * side, heading, BOOT);
			}
		},
	};
}

/** The prints of the walk before this one, round a circle against the clock seen from above. */
export const earlierWalk =
	(radius: number): NonNullable<GroundMarksOptions['start']> =>
	(x, z) => {
		const away = Math.hypot(x, z);
		if (Math.abs(away - radius) > 0.45) return 0;
		const turn = (Math.atan2(-z, x) / (Math.PI * 2)) * EARLIER;
		const step = Math.round(turn);
		const left = ((step % 2) + 2) % 2 === 0;
		const along = ((turn - step) / EARLIER) * Math.PI * 2 * radius;
		const across = away - radius + (left ? FEET[0].side : FEET[1].side);
		const half = 0.075;
		const off = Math.hypot(Math.max(Math.abs(along) - half, 0), across) / 0.075;
		if (off < 1) return 0.055 * math.smoothstep(1 - off, 0, 0.3);
		return off < 1.8 ? -0.016 * math.smoothstep(1.8 - off, 0, 0.65) : 0;
	};
