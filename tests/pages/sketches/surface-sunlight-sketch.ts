// A floor whose surface function lets a part of the sun's light through, in bands from a quarter to
// all of it, under the wide soft edge of a wall's shadow. Each band keeps its own light until the
// shadow is darker than the band, so the edge starts at another place in each. A light that took
// both shares, one times the other, would darken the bands across the whole edge.
import { defineSketch } from '@null3d/engine';

const FLOOR = /* wgsl */ `
fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    s.roughness = 1.0;
    s.sunlight = ceil(input.uv.y * 4.0) / 4.0;
    return s;
}
`;

export default defineSketch(({ scene, geometry, materials }) => {
	scene.setBackground('#000000');
	scene.setActiveCamera(
		scene.createPerspectiveCamera({ fov: 40, position: [1.5, 7, 0.01], target: [1.5, 0, 0] }),
	);
	scene.createDirectionalLight({
		direction: [1, -1, 0],
		intensity: 3,
		castShadows: true,
		shadow: { distance: 20, angularSize: 0.2 },
	});
	scene.createMesh({
		mesh: geometry.plane({ width: 8, height: 4 }),
		material: materials.shader({ wgsl: FLOOR }),
		position: [1.5, 0, 0],
		rotation: [-Math.SQRT1_2, 0, 0, Math.SQRT1_2],
		receiveShadows: true,
	});
	scene.createMesh({
		mesh: geometry.box({ width: 0.1, height: 3, depth: 12 }),
		material: materials.standard({ color: '#808080' }),
		position: [-1.5, 1.5, 0],
		castShadows: true,
	});
});
