// The route's sky shot must show the sun where the scene's sky puts it: the shot looks where the
// sun rises. The sky turns with the scene's heading, so the test reads the same table the stage
// aims by.
import { expect, test } from 'bun:test';
import { timeOfDay } from '@null3d/engine';
import { HEADING } from './look';
import { SHOTS } from './route';

/** The vertical field of view of the scene's camera, in degrees. */
const FOV = 45;

/** The direction a shot looks along, from its place toward its point. */
function look(shot: (typeof SHOTS)[number]): [number, number, number] {
	const [px, py, pz] = shot.position;
	const [tx, ty, tz] = shot.target;
	const length = Math.hypot(tx - px, ty - py, tz - pz);
	return [(tx - px) / length, (ty - py) / length, (tz - pz) / length];
}

/** The sky's direction toward the sun at an hour, in the scene's own frame. */
function sun(hours: number): [number, number, number] {
	const at = timeOfDay(hours, { heading: HEADING, model: 'physical' }).atmosphere.sunPosition;
	return [at[0] as number, at[1] as number, at[2] as number];
}

/** How far apart two directions are, in degrees. */
function apart(a: readonly number[], b: readonly number[]): number {
	const dot =
		(a[0] as number) * (b[0] as number) +
		(a[1] as number) * (b[1] as number) +
		(a[2] as number) * (b[2] as number);
	return (Math.acos(Math.min(1, Math.max(-1, dot))) * 180) / Math.PI;
}

/** The shots that hold still on the sky, in the order they play. */
const SKY_SHOTS = SHOTS.filter((shot) => shot.move === 'hold' && shot.seconds >= 5);

test('a held shot frames the sun rising', () => {
	const [dawn] = SKY_SHOTS;
	expect(dawn, 'a held sky shot').toBeDefined();
	// The sun stands inside the frame, with room to cross it as the day moves.
	expect(apart(look(dawn as (typeof SHOTS)[number]), sun(6.2)), 'the sun at dawn').toBeLessThan(
		FOV / 2,
	);
});
