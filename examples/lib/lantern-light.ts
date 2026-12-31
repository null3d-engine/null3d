// How a lantern throws its light. It shines to the sides and down. Its base darkens the ground right
// under it, and its roof lets the light fade on the walls and the leaves above. A lamp maker would
// publish that in a photometric file, so this writes one and reads it as such a file. Every lantern
// of a scene shows the one pattern.
import { math } from '@null3d/engine';
import { type LampFile, readLampFile } from '@null3d/engine/lamps';

/** The share of the full light that reaches the ground right under the lantern, past its base. */
const UNDER_BASE = 0.4;
/** The angles up from straight down between which the base's shade ends, in degrees. */
const BASE_EDGE = [8, 38] as const;
/**
 * The angles between which the roof cuts the light off. The glass is tall and the roof small, so the
 * light fades slowly up a wall beside the lantern.
 */
const ROOF_EDGE = [105, 165] as const;
/** The share that still goes straight up, from the glass's own glow on what is near. */
const OVER_ROOF = 0.08;

/** The strength of a lantern at `v` degrees up from straight down, 1 where it is brightest. */
function strength(v: number): number {
	const sides = UNDER_BASE + (1 - UNDER_BASE) * math.smoothstep(v, ...BASE_EDGE);
	return OVER_ROOF + (sides - OVER_ROOF) * (1 - math.smoothstep(v, ...ROOF_EDGE));
}

/** The lantern as a lamp, the same all the way round, so it needs no turn. */
export function lanternLight(): LampFile {
	const angles = Array.from({ length: 91 }, (_, k) => k * 2);
	return readLampFile(
		[
			'IESNA:LM-63-2002',
			'TILT=NONE',
			`1 -1 1 ${angles.length} 1 1 2 0 0 0`,
			'1 1 0',
			angles.join(' '),
			'0',
			angles.map((v) => strength(v).toFixed(4)).join(' '),
		].join('\n'),
	);
}
