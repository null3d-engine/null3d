// The camera's places along a route, for the tests that prove a route clear of its scene's solid
// objects ([D-170](../../.dev/decisions/D-170-showcase-camera.md)). The player flies the route's own
// pose whatever stands there, so these tests are what keeps the camera out of a wall.
import { routePosition, routeTimeline, type Shot } from './cinematic';

/** The most that the camera moves between two samples, in meters: less than a thin wall's thickness. */
const STEP = 0.1;
/** The least samples a second, so a slow shot is sampled as well as a fast one. */
const RATE = 30;

/** One sample of a route: its time in seconds, and the camera's place in meters. */
export interface RoutePlace {
	readonly at: number;
	readonly x: number;
	readonly y: number;
	readonly z: number;
}

/** The camera's places along the whole loop, without the shots that pass through a surface on purpose. */
export function routePlaces(shots: readonly Shot[]): RoutePlace[] {
	const route = routeTimeline(shots);
	const pose = new Float32Array(6);
	const places: RoutePlace[] = [];
	for (const [index, shot] of shots.entries()) {
		if (shot.through) continue;
		const from = route.starts[index] as number;
		let last: RoutePlace | undefined;
		for (let at = from, dt = 1 / RATE; at < from + shot.seconds; at += dt) {
			routePosition(route, at, pose);
			const place = { at, x: pose[0] as number, y: pose[1] as number, z: pose[2] as number };
			places.push(place);
			const moved = last ? Math.hypot(place.x - last.x, place.y - last.y, place.z - last.z) : 0;
			if (moved > 0) dt = Math.min(1 / RATE, (dt * STEP) / moved);
			last = place;
		}
	}
	return places;
}

/** A place as text, for the message of a check that fails. */
export function placeText({ at, x, y, z }: RoutePlace): string {
	return `${x.toFixed(2)}, ${y.toFixed(2)}, ${z.toFixed(2)} at ${at.toFixed(1)} s`;
}
