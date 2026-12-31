// The pattern of a real lamp on the CPU: how much of a point light's color it throws in one
// direction. The lit shaders read the same pattern in `lamp_pattern` of wgsl/lib/lights.wgsl, with
// the same map, axes and filter, so light that is worked out here matches the light that a frame
// draws. It is a module of its own, so only code that works out light on the CPU loads it.

import type { LightPattern } from './light-images';
import type { Light } from './scene';

/**
 * The pattern that `light` throws, or null for one that shines evenly or shows a flat picture. It
 * also gives a pattern that the light took but whose task has not written it yet.
 */
export function patternOf(light: Light): LightPattern | null {
	const key = light.pendingKey ?? light.shownKey;
	return key && 'everyDirection' in key ? (key as LightPattern) : null;
}

/**
 * Writes the red, green and blue share of a light's color that `pattern` throws along (`x`, `y`,
 * `z`) into `out`. That is the way from the light to the lit place, of any length above 0. `ahead`
 * and `up` are the light's own -Z and +Y axes in the same space, of length 1. The pattern's straight
 * down lies along -Y, and its horizontal angles start at -Z. A mirrored parent does not mirror it.
 * The value is the shader's for a pattern that `readLampFile` made, 128 pixels a side: the engine
 * resamples a picture of another size before it draws it. It allocates nothing.
 */
export function patternToward(
	pattern: LightPattern,
	ahead: ArrayLike<number>,
	up: ArrayLike<number>,
	x: number,
	y: number,
	z: number,
	out: { [channel: number]: number },
): void {
	const ax = ahead[0] as number;
	const ay = ahead[1] as number;
	const az = ahead[2] as number;
	const ux = up[0] as number;
	const uy = up[1] as number;
	const uz = up[2] as number;
	const toAhead = x * ax + y * ay + z * az;
	const toDown = -(x * ux + y * uy + z * uz);
	// The light's right is its +X axis: the cross product of its -Z and +Y axes.
	const toRight = x * (ay * uz - az * uy) + y * (az * ux - ax * uz) + z * (ax * uy - ay * ux);
	const sum = Math.abs(toAhead) + Math.abs(toDown) + Math.abs(toRight);
	// The point of the octahedral map, from -1 to 1 each way: ahead lies to its right, and the
	// light's right at its top.
	let across = toAhead / sum;
	let over = toRight / sum;
	if (toDown < 0) {
		const folded = (1 - Math.abs(over)) * (across < 0 ? -1 : 1);
		over = (1 - Math.abs(across)) * (over < 0 ? -1 : 1);
		across = folded;
	}
	// The centers of the outer pixels lie on the map's edges. The rows run from the top.
	const { width, height, data } = pattern;
	const px = Math.min(Math.max((across * 0.5 + 0.5) * (width - 1), 0), width - 1);
	const py = Math.min(Math.max((0.5 - over * 0.5) * (height - 1), 0), height - 1);
	const left = Math.min(Math.floor(px), width - 2);
	const top = Math.min(Math.floor(py), height - 2);
	const fx = px - left;
	const fy = py - top;
	const first = (top * width + left) * 4;
	const below = first + width * 4;
	for (let c = 0; c < 3; c++) {
		const above = (data[first + c] as number) * (1 - fx) + (data[first + 4 + c] as number) * fx;
		const under = (data[below + c] as number) * (1 - fx) + (data[below + 4 + c] as number) * fx;
		out[c] = above * (1 - fy) + under * fy;
	}
}
