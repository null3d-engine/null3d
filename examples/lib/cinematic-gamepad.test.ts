// The gamepad sticks move the Manual camera like the keys and pointer: the left stick pans and the
// right stick turns the view.
import { expect, test } from 'bun:test';
import { StandInCamera } from '../../tests/pages/lib/stand-in-cameras';
import { SHOTS } from '../showcase/island/sketch';
import { type Cinematic, createCinematic } from './cinematic';

function manual(values: Readonly<Record<string, number>>) {
	const time = { now: 0 };
	const pointer = {
		x: 0,
		y: 0,
		ndcX: 0,
		ndcY: 0,
		buttons: 0,
		dragDx: 0,
		dragDy: 0,
		wheel: 0,
		pinch: 0,
		locked: false,
		isTouch: false,
	};
	const input = {
		wasPressed: () => false,
		isDown: () => false,
		value: (name: string) => values[name] ?? 0,
		pointer,
		touches: [] as unknown[],
	};
	const context = {
		input,
		time,
		page: { post: () => {}, onMessage: () => () => {} },
		engine: { viewport: { width: 640, height: 360, pixelRatio: 1 } },
		scene: { raycast: () => false },
	};
	const camera = new StandInCamera();
	const film = createCinematic(context as never, camera as never, {
		shots: SHOTS,
		target: [0, 1.4, 0],
		speed: 420,
	});
	film.update(1 / 60);
	film.select('Manual');
	film.update(1 / 60);
	return { camera, film, time };
}

function run(film: Cinematic, time: { now: number }, seconds: number): void {
	const frames = Math.round(seconds * 60);
	for (let k = 0; k < frames; k++) {
		time.now += 1 / 60;
		film.update(1 / 60);
	}
}

function moved(a: ArrayLike<number>, b: ArrayLike<number>): number {
	return Math.hypot(
		(a[0] as number) - (b[0] as number),
		(a[1] as number) - (b[1] as number),
		(a[2] as number) - (b[2] as number),
	);
}

test('the left stick pans the Manual camera', () => {
	const rest = manual({});
	run(rest.film, rest.time, 1 / 60);
	const before = [...rest.camera.stored];
	const stick = manual({ GamepadLeftStickUp: 1 });
	run(stick.film, stick.time, 0.2);
	expect(moved(before, stick.camera.stored)).toBeGreaterThan(0.01);
	const still = manual({});
	run(still.film, still.time, 0.2);
	expect(moved(before, still.camera.stored)).toBeLessThan(1e-3);
});

test('the right stick turns the Manual camera', () => {
	const rest = manual({});
	const beforePosition = [...rest.camera.stored];
	const beforeRotation = [...rest.camera.rotation];
	const stick = manual({ GamepadRightStickRight: 1 });
	run(stick.film, stick.time, 0.2);
	expect(moved(beforePosition, stick.camera.stored)).toBeGreaterThan(0.01);
	expect(
		Math.hypot(
			...[0, 1, 2, 3].map(
				(k) => (stick.camera.rotation[k] as number) - (beforeRotation[k] as number),
			),
		),
	).toBeGreaterThan(0.01);
});
