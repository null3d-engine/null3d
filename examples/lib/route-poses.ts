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
	const placeAt = (at: number): RoutePlace => {
		routePosition(route, at, pose);
		return { at, x: pose[0] as number, y: pose[1] as number, z: pose[2] as number };
	};
	const places: RoutePlace[] = [];
	let shot = 0;
	let step = 1 / RATE;
	for (let place = placeAt(0); place.at < route.total; ) {
		while (place.at >= (route.starts[shot + 1] ?? route.total)) shot++;
		if (!shots[shot]?.through) places.push(place);
		// The step halves until the camera moves by no more than the limit in it, from shot to shot too.
		step = Math.min(1 / RATE, step * 2);
		let next = placeAt(place.at + step);
		while (Math.hypot(next.x - place.x, next.y - place.y, next.z - place.z) > STEP) {
			step /= 2;
			next = placeAt(place.at + step);
		}
		place = next;
	}
	return places;
}

/** A place as text, for the message of a check that fails. */
export function placeText({ at, x, y, z }: RoutePlace): string {
	return `${x.toFixed(2)}, ${y.toFixed(2)}, ${z.toFixed(2)} at ${at.toFixed(1)} s`;
}
