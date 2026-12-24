// The Manual camera's freedom: with no bounds it may always dolly out, and a turn keeps its distance
// ([D-170](../../.dev/decisions/D-170-showcase-camera.md)). A scene's bounds stop it at their edge,
// which `bounds.test.ts` checks.
import { expect, test } from 'bun:test';
import { createOrbitControls } from '@null3d/controls';
import type { SketchContext } from '@null3d/engine';
import { controlViews, createControlBuffer, Slot } from '../../packages/engine/src/shared/control';
import { KEY_CODES } from '../../packages/engine/src/shared/key-codes';
import { InputReader } from '../../packages/engine/src/sketch/input';
import { StandInCamera } from '../../tests/pages/lib/stand-in-cameras';

/** A manual orbit camera over an empty scene, with the input ring the controls read. */
function manualCamera() {
	const buffer = createControlBuffer(false);
	const views = controlViews(buffer);
	views.slotFloats[Slot.CanvasCssWidth] = 640;
	views.slotFloats[Slot.CanvasCssHeight] = 360;
	const reader = new InputReader(views, KEY_CODES);
	const context = {
		input: reader,
		engine: { viewport: { width: 640, height: 360, pixelRatio: 1 } },
		preferences: { reducedMotion: false },
	} as unknown as SketchContext;
	const camera = new StandInCamera();
	camera.setPosition(0, 6, 14);
	camera.lookAt(0, 1, 0);
	const controls = createOrbitControls(context, camera as never, {
		enableDamping: true,
		screenSpacePanning: false,
		minDistance: 0.5,
		minPolarAngle: 0.05,
		maxPolarAngle: 3,
	});
	controls.target[0] = 0;
	controls.target[1] = 1;
	controls.target[2] = 0;
	controls.update(1 / 60);
	const distance = () =>
		Math.hypot(
			(camera.stored[0] as number) - (controls.target[0] as number),
			(camera.stored[1] as number) - (controls.target[1] as number),
			(camera.stored[2] as number) - (controls.target[2] as number),
		);
	return { camera, controls, distance };
}

test('the manual camera can dolly out, and the distance stays out', () => {
	const { controls, distance } = manualCamera();
	const start = distance();
	for (let k = 0; k < 10; k++) {
		controls.dollyOut(0.8);
		controls.update(1 / 60);
	}
	const grown = distance();
	expect(grown).toBeGreaterThan(start * 1.2);
	// Nothing pulls it back in: the distance stays grown over more frames.
	for (let k = 0; k < 30; k++) controls.update(1 / 60);
	expect(distance()).toBeGreaterThan(start * 1.2);
});

test('the manual camera turns without shrinking its distance', () => {
	const { controls, distance } = manualCamera();
	const start = distance();
	for (let k = 0; k < 30; k++) {
		controls.rotateLeft(0.02);
		controls.update(1 / 60);
	}
	// A turn changes the direction, never the distance to the target: no ratchet.
	expect(Math.abs(distance() - start)).toBeLessThan(0.05);
});
