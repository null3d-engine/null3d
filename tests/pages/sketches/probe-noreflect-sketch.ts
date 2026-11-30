// A bright room whose walls glow, lit only by a reflection probe, for the probe opt-out test. A
// chrome ball hangs in the middle and a chrome floor lies under it. The room has no environment, so
// a metal surface that the probe lights reflects the walls, and one that it does not stays black.
// The page's start data says whether the ball takes the probe's light; the floor always does, so a
// frame proves the probe works and the ball's option in the same picture.
import { defineSketch, type Vec3 } from '@null3d/engine';

const HALF = 4;
const HEIGHT = 4;

export default defineSketch<{ probes: boolean; none?: boolean }>(
	({ scene, materials, geometry, data }) => {
		scene.setBackground('#000000');
		const camera = scene.createPerspectiveCamera({
			fov: 60,
			position: [0, 1.4, 3.2],
			target: [0, 1.4, 0],
		});
		scene.setActiveCamera(camera);
		const glow = (color: string) =>
			materials.standard({ color: '#000000', emissive: color, emissiveIntensity: 2 });
		const wall = (center: Vec3, size: Vec3, color: string) =>
			scene.createMesh({
				mesh: geometry.box({ width: size[0], height: size[1], depth: size[2] }),
				material: glow(color),
				position: center,
			});
		wall([HALF + 0.1, HEIGHT / 2, 0], [0.2, HEIGHT, 2 * HALF], '#ffd9a0');
		wall([-HALF - 0.1, HEIGHT / 2, 0], [0.2, HEIGHT, 2 * HALF], '#ffe8c8');
		wall([0, HEIGHT / 2, HALF + 0.1], [2 * HALF, HEIGHT, 0.2], '#ffffff');
		wall([0, HEIGHT / 2, -HALF - 0.1], [2 * HALF, HEIGHT, 0.2], '#fff2dc');
		wall([0, HEIGHT + 0.1, 0], [2 * HALF, 0.2, 2 * HALF], '#ffffff');
		scene.createMesh({
			mesh: geometry.plane({ width: 2 * HALF, height: 2 * HALF }),
			material: materials.standard({ color: '#ffffff', metalness: 1, roughness: 0.1 }),
			rotation: [-Math.SQRT1_2, 0, 0, Math.SQRT1_2],
		});
		scene.createMesh({
			mesh: geometry.sphere({ radius: 0.7, widthSegments: 48, heightSegments: 24 }),
			material: materials.standard({
				color: '#ffffff',
				metalness: 1,
				roughness: 0.05,
				probeReflections: data?.probes !== false,
			}),
			position: [0, 1.4, 0],
		});
		if (!data?.none)
			scene.createReflectionProbe({
				box: { min: [-HALF, 0, -HALF], max: [HALF, HEIGHT, HALF] },
				position: [0, 1.5, 0],
				blend: 0,
			});
		return {};
	},
);
