// A scene with the features whose tables and joined functions the debug views' shaders must carry: a
// sun of angular size whose shadow edges soften, sky clouds whose shadows fall on the ground,
// screen-space bounce light, and spot and point lights that cast shadows. The bounce setting stays
// on for every view, but the engine keeps the screen-space bounce pass out while a core debug view
// replaces the lit picture, so only the lit view draws it. The scene has a standard material, a
// light-mapped one, an unlit one and an instance batch, so the views take every path they have.
// `?view=` names the debug view to draw.
import { type DebugView, defineSketch } from '@null3d/engine';

const view = (new URL(import.meta.url).searchParams.get('view') ?? 'lit') as DebugView;

/** The direction toward the sun, which the lighting and the sky share. */
const SUN: [number, number, number] = [0.45, 0.8, -0.35];

/** A uniform sRGB light map, so the light-map views bind a material's maps. */
function lightMapBytes(): Uint8Array {
	const bytes = new Uint8Array(4 * 4 * 4);
	for (let at = 0; at < bytes.length; at += 4) {
		bytes[at] = 160;
		bytes[at + 1] = 140;
		bytes[at + 2] = 110;
		bytes[at + 3] = 255;
	}
	return bytes;
}

export default defineSketch(({ scene, materials, geometry, textures, quality, debug }) => {
	quality.set({ bounceRays: 8, softShadowSamples: 24 });
	scene.setBackground({
		atmosphere: {
			sunPosition: SUN,
			metersPerUnit: 50,
			clouds: {
				wind: 0,
				boil: 0,
				growth: 0,
				layers: [
					{
						kind: 'cumulus',
						base: 500,
						thickness: 300,
						coverage: 0.45,
						size: 700,
						towers: 0,
						density: 2,
					},
				],
			},
		},
	});
	scene.setCloudShadows({ distance: 60, height: 600 });
	scene.setActiveCamera(
		scene.createPerspectiveCamera({
			fov: 45,
			near: 0.1,
			far: 200,
			position: [6, 5, 10],
			target: [0, 0.6, 0],
		}),
	);
	scene.createDirectionalLight({
		direction: [-SUN[0], -SUN[1], -SUN[2]],
		intensity: 3,
		castShadows: true,
		shadow: { angularSize: 0.05, cascades: 2, mapSize: 1024, distance: 40 },
	});
	scene.createAmbientLight({ intensity: 0.4 });
	scene.createSpotLight({
		position: [4, 6, 4],
		target: [0, 0, 0],
		angle: 0.9,
		intensity: 600,
		range: 30,
		color: '#ffd9a8',
		castShadows: true,
	});
	scene.createPointLight({
		position: [-4, 2.5, 2],
		intensity: 40,
		range: 16,
		color: '#a8c8ff',
		castShadows: true,
	});
	const both = { castShadows: true, receiveShadows: true };
	scene.createMesh({
		mesh: geometry.plane({ width: 30, height: 30 }),
		material: materials.standard({ color: '#b9b4aa', roughness: 0.9 }),
		rotation: [-Math.SQRT1_2, 0, 0, Math.SQRT1_2],
		...both,
	});
	scene.createMesh({
		mesh: geometry.box({ width: 1.2, height: 1.2, depth: 1.2 }),
		material: materials.standard({ color: '#c8503c', roughness: 0.7 }),
		position: [0, 0.6, 0],
		...both,
	});
	scene.createMesh({
		mesh: geometry.sphere({ radius: 0.8, widthSegments: 16, heightSegments: 10 }),
		material: materials.standard({ color: '#4d8a3c', roughness: 0.8, metalness: 0.2 }),
		position: [2.2, 0.8, -0.5],
		...both,
	});
	scene.createMesh({
		mesh: geometry.box({ width: 1.4, height: 1.4, depth: 1.4 }),
		material: materials.standard({
			color: '#ffffff',
			roughness: 1,
			lightMap: textures.fromData({
				width: 4,
				height: 4,
				colorSpace: 'linear',
				data: lightMapBytes(),
			}),
		}),
		position: [-2.2, 0.7, 0.4],
		...both,
	});
	scene.createMesh({
		mesh: geometry.box({ width: 0.8, height: 0.8, depth: 0.8 }),
		material: materials.unlit({ color: '#4a8cff' }),
		position: [-0.5, 0.4, 2],
		...both,
	});
	const cubes = scene.createInstances(geometry.box({ width: 0.4, height: 0.4, depth: 0.4 }), 4, {
		material: materials.standard({ color: '#9b6bd6' }),
	});
	for (let k = 0; k < 4; k++) {
		cubes.positions.set([k - 1.5, 0.2, -3 - (k % 2)], k * 3);
		cubes.rotations.set([0, 0, 0, 1], k * 4);
		cubes.scales.set([1, 1, 1], k * 3);
	}
	cubes.markDirty();
	debug.view(view);
	return {};
});
