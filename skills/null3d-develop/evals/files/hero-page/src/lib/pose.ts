// The camera pose at a scroll position, blended between the two stops around it. It touches no
// DOM, so the page and the sketch worker run the same code.
import type { Beat, Pose } from './types.ts';
import { angleLerp, clamp, lerp, smooth } from './util.ts';

const HOLD = 0.2; // the camera rests on a stop's pose for this part of the scroll on each side

export const createPose = (n: number): Pose => ({
	focus: [0, 0, 0],
	dist: 100,
	yaw: 0,
	pitch: 0.5,
	fov: 40,
	segment: 0,
	s: 0,
	presence: new Float32Array(n),
});

/** Fills `out` with the pose at scroll position `u`, given each stop's position in `us`. */
export function poseAt(table: readonly Beat[], us: ArrayLike<number>, u: number, out: Pose): Pose {
	const n = table.length;
	let i = 0;
	while (i < n - 1 && u > us[i + 1]) i++;
	const j = Math.min(i + 1, n - 1);
	const a = table[i].pose;
	const b = table[j].pose;
	const gap = us[j] - us[i];
	const raw = gap > 0 ? clamp((u - us[i]) / gap, 0, 1) : 0;
	const s = smooth(HOLD, 1 - HOLD, raw);
	for (let k = 0; k < 3; k++) out.focus[k] = lerp(a.focus[k], b.focus[k], s);
	// Distance blends in log space, so a zoom from 900 to 40 feels even.
	const lift = Math.sin(Math.PI * s) * (a.arc ?? 0);
	out.dist = Math.exp(lerp(Math.log(a.dist), Math.log(b.dist), s)) * (1 + lift);
	out.yaw = angleLerp(a.yaw, b.yaw, s);
	out.pitch = lerp(a.pitch, b.pitch, s) + lift * 0.25;
	out.fov = lerp(a.fov ?? 40, b.fov ?? 40, s);
	out.segment = i;
	out.s = s;
	// How present each stop is, from 1 on the stop to 0 at its neighbours. Stages use it to run
	// only while the visitor can see them.
	out.presence.fill(0);
	out.presence[i] = i === j ? 1 : 1 - s;
	if (j !== i) out.presence[j] = s;
	return out;
}
