// Point lights that throw the patterns of lamp files, in a room of a floor, a back wall and a
// ceiling. On the left, a wall lamp shines up and down in two cones with a ring, so the wall, the
// ceiling above it and the floor below it show the pattern across every fold of its map. In the
// middle, two street lamps share one pattern, which throws along the road, more to one side, and the
// second one has a quarter turn. No turn and no mirror maps that pattern onto itself, so a wrong axis
// moves its light. On the right, a spot light shows the wall lamp's file as a flat picture, beside a
// point light without a pattern. A post casts a point light's shadow through the street pattern.
import { defineSketch } from '@null3d/engine';
import { readLampFile } from '@null3d/engine/lamps';

export default defineSketch(({ scene, materials, geometry }) => {
	scene.setBackground('#05070a');
	const camera = scene.createPerspectiveCamera({
		fov: 48,
		position: [0, 3.4, 11],
		target: [0, 2.1, 0],
		far: 60,
	});
	scene.setActiveCamera(camera);
	scene.createAmbientLight({ intensity: 0.03 });

	const stone = materials.standard({ color: '#b9b4aa', roughness: 0.9 });
	const slab = geometry.box({ width: 20, height: 0.2, depth: 8 });
	scene.createMesh({ mesh: slab, material: stone, position: [0, -0.1, 0], receiveShadows: true });
	scene.createMesh({ mesh: slab, material: stone, position: [0, 5.1, 0], receiveShadows: true });
	const wall = geometry.box({ width: 20, height: 5, depth: 0.2 });
	scene.createMesh({ mesh: wall, material: stone, position: [0, 2.5, -4.1], receiveShadows: true });

	const wallLamp = readLampFile(lampText(wallStrength, 5, 0));
	const street = readLampFile(lampText(streetStrength, 5, 5));
	const warm = '#ffd6a0';
	const lamp = { color: warm, intensity: 160, range: 12 };
	scene.createPointLight({ ...lamp, position: [-6, 2.5, -3.6], map: wallLamp.pattern });
	const post = { ...lamp, map: street.pattern, castShadows: true };
	scene.createPointLight({ ...post, position: [-1.8, 3.4, -0.5] });
	const turned = scene.createPointLight({ ...post, position: [2.2, 3.4, -0.5] });
	turned.setRotationEuler(0, Math.PI / 2, 0);
	scene.createSpotLight({
		...lamp,
		position: [6, 4.8, -2.4],
		angle: 0.9,
		map: wallLamp.cone(0.9),
	});
	scene.createPointLight({ ...lamp, intensity: 12, position: [8, 1, -3.2] });

	scene.createMesh({
		mesh: geometry.cylinder({ radiusTop: 0.12, radiusBottom: 0.12, height: 1.6 }),
		material: stone,
		position: [-0.8, 0.8, 0.8],
		castShadows: true,
	});
});

/** The text of a lamp file with vertical angles `down` degrees apart, and `round` degrees around. */
function lampText(strength: (v: number, h: number) => number, down: number, round: number): string {
	const vertical = Array.from({ length: 180 / down + 1 }, (_, k) => k * down);
	const horizontal = round ? Array.from({ length: 360 / round + 1 }, (_, k) => k * round) : [0];
	return [
		'IESNA:LM-63-2002',
		'TILT=NONE',
		`1 -1 1 ${vertical.length} ${horizontal.length} 1 2 0 0 0`,
		'1 1 20',
		vertical.join(' '),
		horizontal.join(' '),
		...horizontal.map((h) => vertical.map((v) => strength(v, h).toFixed(2)).join(' ')),
	].join('\n');
}

const cos = (degrees: number) => Math.cos((degrees * Math.PI) / 180);
const bell = (angle: number, middle: number, width: number) =>
	Math.exp(-(((angle - middle) / width) ** 2));

/** A cone each way with a ring around it, and little light to the sides. */
function wallStrength(v: number): number {
	const off = Math.min(v, 180 - v);
	return 900 * bell(off, 0, 18) + 260 * bell(off, 42, 6) + 15;
}

/**
 * Most of the light goes along the road both ways and out over it, at 70 and 290 degrees, half as
 * much of it the second way. None goes up.
 */
function streetStrength(v: number, h: number): number {
	if (v > 90) return 0;
	const along = Math.max(cos(h - 70), 0) ** 6 + 0.5 * Math.max(cos(h - 290), 0) ** 6;
	return 160 * cos(v) + 1000 * bell(v, 55, 16) * along;
}
