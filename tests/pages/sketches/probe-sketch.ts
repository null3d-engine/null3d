// Reflection probes in a closed room, 8 m wide and deep and 4 m tall. Each wall glows a color of
// its own: red at +X, green at -X, blue at +Z behind the camera, and yellow at -Z ahead of it. The
// ceiling glows white. The floor is a smooth metal mirror, and a chrome ball floats in the middle,
// on a layer that the camera draws and the probe leaves out, so the ball does not fill its capture.
// A probe fills the room, so the floor and the ball reflect each wall on its own side, where the
// wall stands: the probe spec checks the colors there. The scene has no environment, so a surface
// that the probe does not light reflects black. ?rough makes the floor rough, which blurs its
// reflections. ?flat turns box projection off. ?two splits the room into two probes along x, a
// wider one in the west at priority 0 and the east one with a blend of 1 m. ?always captures in
// every frame. ?none draws the room without a probe. ?lamp=N hangs a small lamp of that light near
// the ceiling, which the floor reflects through the probe. ?glass puts a lit glass ball where only
// the probe's captures draw it, and a small glass ball that only the camera draws. ?panel hangs a
// panel that keeps its display color, with no tone curve, on the far wall.
import { defineSketch, type Vec3 } from '@null3d/engine';

const params = new URL(import.meta.url).searchParams;

/** Half the room's width and depth, and its height. */
const HALF = 4;
const HEIGHT = 4;

export default defineSketch(({ scene, materials, geometry }) => {
	scene.setBackground('#000000');
	const camera = scene.createPerspectiveCamera({
		fov: 70,
		position: [0, 2.6, 3.4],
		target: [0, 0.4, -1.2],
		layers: 0b11,
	});
	scene.setActiveCamera(camera);
	const glow = (color: string) =>
		materials.standard({ color: '#000000', emissive: color, emissiveIntensity: 1 });
	const wall = (center: Vec3, size: Vec3, color: string) =>
		scene.createMesh({
			mesh: geometry.box({ width: size[0], height: size[1], depth: size[2] }),
			material: glow(color),
			position: center,
		});
	wall([HALF + 0.1, HEIGHT / 2, 0], [0.2, HEIGHT, 2 * HALF], '#ff2020');
	wall([-HALF - 0.1, HEIGHT / 2, 0], [0.2, HEIGHT, 2 * HALF], '#20ff20');
	wall([0, HEIGHT / 2, HALF + 0.1], [2 * HALF, HEIGHT, 0.2], '#2040ff');
	wall([0, HEIGHT / 2, -HALF - 0.1], [2 * HALF, HEIGHT, 0.2], '#ffd020');
	wall([0, HEIGHT + 0.1, 0], [2 * HALF, 0.2, 2 * HALF], '#ffffff');
	scene.createMesh({
		mesh: geometry.plane({ width: 2 * HALF, height: 2 * HALF }),
		material: materials.standard({
			color: '#ffffff',
			metalness: 1,
			roughness: params.has('rough') ? 0.45 : 0,
		}),
		rotation: [-Math.SQRT1_2, 0, 0, Math.SQRT1_2],
	});
	scene.createMesh({
		mesh: geometry.sphere({ radius: 0.6, widthSegments: 48, heightSegments: 24 }),
		material: materials.standard({ color: '#ffffff', metalness: 1, roughness: 0.05 }),
		position: [0, 1.2, -1],
		layers: 0b10,
	});
	const lamp = Number(params.get('lamp') ?? '0');
	if (lamp > 0)
		scene.createMesh({
			mesh: geometry.sphere({ radius: 0.25, widthSegments: 32, heightSegments: 16 }),
			material: materials.standard({
				color: '#000000',
				emissive: '#fff4e0',
				emissiveIntensity: lamp,
			}),
			position: [1.6, 3.2, -2.4],
		});
	if (params.has('panel'))
		scene.createMesh({
			mesh: geometry.box({ width: 1.6, height: 0.5, depth: 0.05 }),
			material: materials.unlit({ color: '#40ff80', toneMapped: false }),
			position: [-1.5, 3.3, -HALF + 0.05],
		});
	/** The layer of objects that only the probe's captures draw. */
	const CAPTURED_ONLY = 0b100;
	const glass = params.has('glass');
	if (glass) {
		// A glass ball that only the camera draws, so the camera makes the copy that glass reads.
		scene.createMesh({
			mesh: geometry.sphere({ radius: 0.4, widthSegments: 32, heightSegments: 16 }),
			material: materials.standard({ color: '#ffffff', roughness: 0.1, transmission: 1 }),
			position: [2.2, 0.6, 0.5],
			layers: 0b10,
		});
		scene.createMesh({
			mesh: geometry.sphere({ radius: 0.9, widthSegments: 48, heightSegments: 24 }),
			material: materials.standard({
				color: '#ffffff',
				metalness: 0,
				roughness: 0.3,
				transmission: 0.6,
			}),
			position: [-2, 1.2, -2.5],
			layers: CAPTURED_ONLY,
		});
		scene.createPointLight({ position: [-0.6, 2.2, -1.6], intensity: 40, range: 6 });
	}
	if (params.has('none')) return {};
	const layers = glass ? { layers: 0b001 | CAPTURED_ONLY } : {};
	const refresh = params.has('always') ? 'always' : 'once';
	const boxProjection = !params.has('flat');
	if (params.has('two')) {
		scene.createReflectionProbe({
			box: { min: [-HALF, 0, -HALF], max: [1, HEIGHT, HALF] },
			position: [-1.5, 1.5, 0],
			refresh,
			boxProjection,
			...layers,
		});
		scene.createReflectionProbe({
			box: { min: [0, 0, -HALF], max: [HALF, HEIGHT, HALF] },
			position: [2, 1.5, 0],
			blend: 1,
			refresh,
			boxProjection,
			...layers,
		});
	} else
		scene.createReflectionProbe({
			box: { min: [-HALF, 0, -HALF], max: [HALF, HEIGHT, HALF] },
			position: [0, 1.5, 0],
			blend: 0,
			refresh,
			boxProjection,
			...layers,
		});
	return {};
});
