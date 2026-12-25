// The marks that people leave on the island's beach: lines of footprints along the parasols and
// down to the water. Each line is a thin clear sheet over the sand whose shader draws the prints.
import type { Material, SketchContext } from '@null3d/engine';
import { type Build, build } from './kit';

/** Half the width of a trodden line, the step along it and its lift over the sand, in meters. */
export const TRACK_HALF = 1.25;
const TRACK_STEP = 1.2;
const TRACK_LIFT = 0.035;
const ACROSS = [-1, -0.5, 0, 0.5, 1] as const;

/**
 * The lines' sheets, which follow the ground. The coordinates run in meters, across and along. The
 * color of a corner tells how much of the marks shows there, from 0 to 1.
 */
export function trackMesh(
	lines: readonly (readonly (readonly [x: number, z: number])[])[],
	height: (x: number, z: number) => number,
	shows: (x: number, z: number) => number = () => 1,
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
				const share = shows(px, pz);
				b.colors.push(share, share, share);
				b.uvs.push(t * TRACK_HALF, along);
			}
			if (before >= 0)
				for (let i = 0; i + 1 < ACROSS.length; i++)
					b.indices.push(
						before + i,
						before + i + 1,
						first + i,
						before + i + 1,
						first + i + 1,
						first + i,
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
const HALF: f32 = 1.25;
const LANE: f32 = 0.3;
const STEP: f32 = 0.66;

/// How far apart two places lie that tell the slope of the sand, in meters.
const NEAR: f32 = 0.006;
/// How deep a foot sinks, in meters.
const SINK: f32 = 0.022;
/// How high the sand that many feet have turned over lies, beside the depth of one print.
const CHURN: f32 = 2.2;

/// A soft disk about middle, stretched to size: 0 at its middle and 1 at its edge.
fn oval(p: vec2f, middle: vec2f, size: vec2f) -> f32 {
    return length((p - middle) / size);
}

/// How trodden the sand is across a line: 1 in its middle, and 0 at its ragged sides.
fn worn(p: vec2f) -> f32 {
    let side = abs(p.x) / HALF + 0.5 * (value2(p * 1.7 + 31.0) - 0.5);
    return 1.0 - smoothstep(0.35, 0.95, side);
}

/// The low heaps and dents of dry sand that many feet have turned over, about 0.
fn churned(p: vec2f) -> f32 {
    return (value2(p * 3.1) + 0.6 * value2(p * 6.7 + 17.0) - 0.8) * CHURN;
}

/// The height of the prints at a place, from -1 in the bottom of one to a low rim around it.
fn trodden(p: vec2f) -> f32 {
    var pressed = 0.0;
    var raised = 0.0;
    let cell = floor(p / vec2f(LANE, STEP));
    for (var i = -1; i <= 1; i++) {
        for (var j = -1; j <= 1; j++) {
            let c = cell + vec2f(f32(i), f32(j));
            let own = vec2f(random2(c + 0.5), random2(c.yx + 41.5));
            // Some steps are blown over, and fewer people walk at the line's sides.
            let middle = (c.x + 0.5) * LANE;
            if (own.x < 0.12 + 0.75 * abs(middle) / HALF) { continue; }
            let side = select(-1.0, 1.0, fract(c.y * 0.5) > 0.25);
            let foot = vec2f(middle + side * 0.05 + (own.y - 0.5) * 0.12, (c.y + 0.3 + 0.4 * own.y) * STEP);
            // Each foot turns a little outward, and a lane is walked one way.
            let way = select(-1.0, 1.0, random2(vec2f(c.x, 7.5)) > 0.5);
            var off = (p - foot) * way;
            off.x -= off.y * (side * way * 0.16 + (own.x - 0.6) * 0.3);
            // The ball of the foot, the waist and the heel, which sinks deepest.
            let ball = oval(off, vec2f(0.004 * side, 0.058), vec2f(0.05, 0.078));
            let waist = oval(off, vec2f(0.008 * side, -0.02), vec2f(0.03, 0.07));
            let heel = oval(off, vec2f(0.0, -0.086), vec2f(0.036, 0.046));
            // The three run into each other, and the dry sand slides in at the edge.
            let crumble = 0.22 * (value2(p * 38.0) - 0.5);
            let edge = crumble - log(exp(-9.0 * ball) + exp(-9.0 * waist) + exp(-9.0 * heel)) / 9.0;
            // Dry sand soon runs back into a print, so most are soft and half full, and few are fresh.
            let old = smoothstep(0.1, 0.45, random2(c * 1.7 + 9.5));
            let hole = 1.0 - smoothstep(mix(0.35, -0.1, old), mix(1.05, 1.5, old), edge);
            let deep = hole * (0.75 + 0.25 * (1.0 - smoothstep(0.3, 1.0, heel))) * mix(1.0, 0.6, old);
            // The sand that the foot pushed out lies around the print.
            let rim = smoothstep(0.8, 1.2, edge) * (1.0 - smoothstep(1.2, 1.9, edge)) * (1.0 - 0.7 * old);
            pressed = max(pressed, deep);
            raised = max(raised, rim);
        }
    }
    let height = 0.3 * raised * (1.0 - pressed) - pressed;
    return height + 0.12 * (value2(p * 55.0) - 0.5) * smoothstep(0.02, 0.3, abs(height));
}

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    // A corner's color holds how much of the marks shows, so the sand's own color leaves it out.
    let shown = input.vertexColor.r;
    s.baseColor /= max(shown, 0.01);
    let p = input.uv;
    // The world's directions across and along the line, from how both change over the screen.
    let world1 = dpdx(input.worldPosition);
    let world2 = dpdy(input.worldPosition);
    let line1 = dpdx(p);
    let line2 = dpdy(p);
    let turn = line1.x * line2.y - line2.x * line1.y;
    let flip = select(-1.0, 1.0, turn > 0.0);
    let across = normalize((world1 * line2.y - world2 * line1.y) * flip + vec3f(1e-9, 0.0, 0.0));
    let along = normalize((world2 * line1.x - world1 * line2.x) * flip + vec3f(0.0, 0.0, 1e-9));
    let texel = max(length(line1), length(line2));
    // A print smaller than a pixel keeps its shade and gives up its slopes, so it does not glitter.
    // The broad heaps show from farther away than the prints.
    let far = 1.0 - smoothstep(0.02, 0.08, texel);
    let broad = worn(p) * (1.0 - smoothstep(0.06, 0.25, texel));
    let right = p + vec2f(NEAR, 0.0);
    let ahead = p + vec2f(0.0, NEAR);
    var here = 0.0;
    var slope = vec2f(0.0);
    if (texel < 0.2) {
        here = trodden(p);
        slope = (vec2f(trodden(right), trodden(ahead)) - here) * far;
    }
    let heap = churned(p);
    slope += (vec2f(churned(right), churned(ahead)) - heap) * broad;
    s.normal = normalize(input.normal - (across * slope.x + along * slope.y) * (SINK / NEAR));
    let hole = clamp(-here, 0.0, 1.0);
    let dent = clamp(-heap, 0.0, 1.0) * broad;
    s.baseColor *= 1.0 - 0.22 * hole - 0.12 * dent;
    s.occlusion = 1.0 - 0.45 * hole - 0.2 * dent;
    s.occlusionDirect = 1.0;
    // Farther off the prints melt into the sand between them, so the line draws no pale road.
    let print = smoothstep(0.02, 0.4, abs(here)) * (1.0 - 0.9 * smoothstep(0.04, 0.2, texel));
    s.alpha = 0.85 * max(print, 0.75 * broad) * shown;
    return s;
}
`;

/** The pressed sand of the prints and their rims, over a sheet that is clear elsewhere. */
export function footprints({ materials }: Pick<SketchContext, 'materials'>): Material {
	return materials.shader({
		wgsl: FOOTPRINTS,
		color: '#d6c3a2',
		roughness: 1,
		alphaMode: 'blend',
		vertexColors: true,
		// The ground's far blocks lie a little higher than its near ones, so the sheet draws in front.
		depthBias: { constant: -4, slopeScale: -4 },
	});
}
