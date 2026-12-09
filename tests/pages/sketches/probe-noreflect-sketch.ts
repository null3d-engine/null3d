// A bright room whose walls glow, lit only by a reflection probe, for the probe opt-out test. A
// chrome ball hangs in the middle and a chrome floor lies under it. The room has no environment, so
// a metal surface that the probe lights reflects the walls, and one that it does not stays black.
// The page's start data says whether the ball takes the probe's light; the floor always does, so a
// frame proves the probe works and the ball's option in the same picture. Two panes of dark glass
// at half opacity stand beside the ball, a meter in front of the far wall. They opt out of the
// probes and decode RGBM light maps, the flags that sit highest in a material's row: the left pane
// from its options, the right one through `set`. Each still blends, shades flat and takes the fog.
// White fog starts past the ball and the floor under it, covers part of each pane and hides the
// far wall. With `panes: 'plain'`, the panes keep the default flags instead; with `'fogless'`, they
// skip the fog, as a pane that gained the no-fog flag draws.
import { defineSketch, type StandardOptions, type Vec3 } from '@null3d/engine';

const HALF = 4;
const HEIGHT = 4;

export default defineSketch<{ probes: boolean; none?: boolean; panes?: 'plain' | 'fogless' }>(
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
		scene.setFog({ color: '#ffffff', curve: 'linear', near: 3.8, far: 6 });
		const highFlags = data?.panes
			? {}
			: ({ probeReflections: false, lightMapDecode: 'rgbm' } as const);
		const glass = (options: StandardOptions) =>
			materials.standard({
				color: '#000000',
				alphaMode: 'blend',
				opacity: 0.5,
				flatShading: true,
				fog: data?.panes !== 'fogless',
				...options,
			});
		const changed = glass({});
		changed.set(highFlags);
		const pane = geometry.plane({ width: 0.8, height: 0.8 });
		scene.createMesh({ mesh: pane, material: glass(highFlags), position: [-2, 1.4, -1] });
		scene.createMesh({ mesh: pane, material: changed, position: [2, 1.4, -1] });
		if (!data?.none)
			scene.createReflectionProbe({
				box: { min: [-HALF, 0, -HALF], max: [HALF, HEIGHT, HALF] },
				position: [0, 1.5, 0],
				blend: 0,
			});
		return {};
	},
	// A chrome surface that no probe lights draws black, as the test expects, so the scene's
	// lighting check is off.
	{ lightingCheck: 'off' },
);
