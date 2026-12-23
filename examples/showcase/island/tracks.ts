// The marks that people leave on the island's beach: lines of footprints along the parasols and
// down to the water. Each line is a thin clear sheet over the sand whose shader draws the prints.
import type { Material, SketchContext } from '@null3d/engine';
import { type Build, build } from './kit';

/** Half the width of a trodden line, the step along it and its lift over the sand, in meters. */
export const TRACK_HALF = 0.9;
const TRACK_STEP = 1.2;
const TRACK_LIFT = 0.035;
const ACROSS = [-1, -0.33, 0.33, 1] as const;

/** The lines' sheets, which follow the ground. The coordinates run in meters, across and along. */
export function trackMesh(
	lines: readonly (readonly (readonly [x: number, z: number])[])[],
	height: (x: number, z: number) => number,
): Build {
	const b = build();
	lines.forEach((line, number) => {
		let along = number * 17;
		let before = -1;
		line.forEach(([x, z], k) => {
			const [ax, az] = line[Math.max(0, k - 1)] as readonly [number, number];
			const [cx, cz] = line[Math.min(line.length - 1, k + 1)] as readonly [number, number];
			const long = Math.hypot(cx - ax, cz - az) || 1;
			if (k > 0) along += Math.hypot(x - ax, z - az);
			const first = b.positions.length / 3;
			for (const t of ACROSS) {
				const [px, pz] = [
					x - ((cz - az) / long) * t * TRACK_HALF,
					z + ((cx - ax) / long) * t * TRACK_HALF,
				];
				b.positions.push(px, height(px, pz) + TRACK_LIFT, pz);
				b.colors.push(1, 1, 1);
				b.uvs.push(t * TRACK_HALF, along);
			}
			if (before >= 0)
				for (let i = 0; i + 1 < ACROSS.length; i++)
					b.indices.push(
						before + i,
						first + i,
						before + i + 1,
						before + i + 1,
						first + i,
						first + i + 1,
					);
			before = first;
		});
	});
	return b;
}

/** The points of a line between two places, close enough to follow the sand. */
export function trackLine(
	[ax, az]: readonly [number, number],
	[bx, bz]: readonly [number, number],
): [number, number][] {
	const count = Math.max(2, Math.ceil(Math.hypot(bx - ax, bz - az) / TRACK_STEP));
	// People do not walk straight, so the line swings a little to each side.
	const [nx, nz] = [-(bz - az), bx - ax];
	const long = Math.hypot(nx, nz) || 1;
	return Array.from({ length: count + 1 }, (_, k) => {
		const t = k / count;
		const swing = Math.sin(t * Math.PI * 2.3 + ax) * 0.7 * Math.sin(t * Math.PI);
		return [ax + (bx - ax) * t + (nx / long) * swing, az + (bz - az) * t + (nz / long) * swing];
	});
}

const FOOTPRINTS = /* wgsl */ `
#import null3d::noise::{value2, random2}

/// Half the width of a line, the lanes that people walk side by side, and one step's length.
const HALF: f32 = 0.9;
const LANE: f32 = 0.3;
const STEP: f32 = 0.66;

/// How deep the sand is pressed at a place, from 0 to 1, by the prints of the nearest steps.
fn pressed(p: vec2f) -> f32 {
    var deep = 0.0;
    let cell = floor(p / vec2f(LANE, STEP));
    for (var i = -1; i <= 1; i++) {
        for (var j = -1; j <= 1; j++) {
            let c = cell + vec2f(f32(i), f32(j));
            let own = vec2f(random2(c + 0.5), random2(c.yx + 41.5));
            // Some steps are blown over, and fewer people walk at the line's sides.
            let middle = (c.x + 0.5) * LANE;
            if (own.x < 0.25 + 0.75 * abs(middle) / HALF) { continue; }
            let side = select(-1.0, 1.0, fract(c.y * 0.5) > 0.25) * 0.05;
            let foot = vec2f(middle + side + (own.y - 0.5) * 0.12, (c.y + 0.3 + 0.4 * own.y) * STEP);
            var off = p - foot;
            off.x += off.y * (own.x - 0.6) * 0.5;
            // A sole is long and narrow, with a deeper heel and ball.
            let sole = 1.0 - smoothstep(0.75, 1.1, length(off / vec2f(0.052, 0.135)));
            deep = max(deep, sole * (0.55 + 0.45 * smoothstep(0.02, 0.09, abs(off.y))));
        }
    }
    return deep;
}

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let p = input.uv;
    let deep = pressed(p);
    // The sand between the prints is churned a little, less toward the line's sides.
    let churn = (1.0 - smoothstep(0.35, 0.95, abs(p.x) / HALF)) * smoothstep(0.35, 0.75, value2(p * 9.0));
    s.alpha = clamp(0.62 * deep + 0.18 * churn, 0.0, 0.7);
    return s;
}
`;

/** The sand's shade inside the prints, over a sheet that is clear elsewhere. */
export function footprints({ materials }: Pick<SketchContext, 'materials'>): Material {
	return materials.shader({
		wgsl: FOOTPRINTS,
		color: '#6d5337',
		roughness: 1,
		alphaMode: 'blend',
		// The ground's far blocks lie a little higher than its near ones, so the sheet draws in front.
		depthBias: { constant: -4, slopeScale: -4 },
	});
}
