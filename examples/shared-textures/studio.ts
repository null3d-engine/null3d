// The shared textures demo's scenery: a warm studio with a floor, a key light that casts shadows,
// and a stone plinth under each pot.
import type { Object3D, SketchContext } from '@null3d/engine';

/** Lights the studio and stands a plinth `top` meters high at each place, and returns the plinths. */
export function studio(
	{ scene, geometry, materials, post }: SketchContext,
	places: readonly number[],
	top: number,
): Object3D[] {
	scene.setBackground('#2a241e');
	scene.setFog({ color: '#2a241e', density: 0.05 });
	post.set({ toneMapping: 'neutral', ao: { radius: 0.3 }, vignette: { intensity: 0.7 } });
	scene.createAmbientLight({ color: '#c9d3e6', intensity: 0.6 });
	scene.createDirectionalLight({
		direction: [0.45, -1, -0.5],
		color: '#fff0dc',
		intensity: 2.6,
		castShadows: true,
		shadow: { distance: 14 },
	});
	scene.createMesh({
		mesh: geometry.circle({ radius: 40, segments: 64 }),
		material: materials.standard({ color: '#4a4239', roughness: 0.85 }),
		rotation: [-Math.SQRT1_2, 0, 0, Math.SQRT1_2],
		receiveShadows: true,
	});
	const stone = materials.standard({ color: '#7a7066', roughness: 0.6 });
	const mesh = geometry.cylinder({
		radiusTop: 0.62,
		radiusBottom: 0.66,
		height: top,
		radialSegments: 48,
	});
	return places.map((x) =>
		scene.createMesh({
			mesh,
			material: stone,
			position: [x, top / 2, 0],
			castShadows: true,
			receiveShadows: true,
		}),
	);
}
