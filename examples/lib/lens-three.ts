// The three.js twin of the lens grade that examples/lib/lens.ts writes for null3D: the same
// offsets, the same streak and the same integer hash, so both engines draw the same effect in the
// same place of the post chain: a TSL node on the scene color before the bloom node. It takes the
// frame's simulation time, never the wall clock, so a held frame draws the same grain.
import type { LensSettings } from './lens';

/** The nodes of three.js's TSL, which has no type declarations of its own. */
type Tsl = any;

/** A node that applies the lens grade to a color node, with a uniform clock. */
export function makeLensNode(
	tsl: Record<string, Tsl>,
	color: Tsl,
	settings: LensSettings,
): { node: Tsl; setTime(seconds: number): void } {
	const { Fn, uniform, uint, vec2, vec3, float, screenUV, screenSize, screenCoordinate } = tsl;
	const clock = uniform(0);

	const pcg = Fn(([v]: [Tsl]) => {
		const state = uint(v).mul(uint(747796405)).add(uint(2891336453));
		const word = state
			.shiftRight(state.shiftRight(uint(28)).add(uint(4)))
			.bitXor(state)
			.mul(uint(277803737));
		return word.shiftRight(uint(22)).bitXor(word);
	});
	const random2 = Fn(([p]: [Tsl]) => {
		const bits = tsl.floatBitsToUint(p);
		return float(pcg(bits.x.bitXor(pcg(bits.y))).shiftRight(uint(8))).div(16777216.0);
	});

	const sample = (uv: Tsl) => color.sample(uv);
	const toward = screenUV.sub(0.5).mul(settings.shift).div(screenSize);
	const center = sample(screenUV);
	let graded = vec3(sample(screenUV.add(toward)).r, center.g, sample(screenUV.sub(toward)).b);
	let glow = vec3(0, 0, 0);
	for (let i = 1; i <= 5; i++) {
		const across = vec2(i * 3, 0).div(screenSize);
		glow = glow.add(tsl.max(sample(screenUV.sub(across)).rgb.sub(1), vec3(0, 0, 0)));
		glow = glow.add(tsl.max(sample(screenUV.add(across)).rgb.sub(1), vec3(0, 0, 0)));
	}
	graded = graded.add(
		glow
			.div(10)
			.mul(settings.streak)
			.mul(vec3(0.45, 0.65, 1)),
	);
	const seeded = screenCoordinate.add(vec2(tsl.floor(clock.mul(24)).mul(37), 0));
	graded = graded.mul(float(1).add(random2(seeded).sub(0.5).mul(settings.grain)));
	return {
		node: tsl.vec4(graded, center.a),
		setTime: (seconds) => {
			clock.value = seconds;
		},
	};
}
