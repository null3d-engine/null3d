// One white card on black whose top leans with the air at its foot, so a picture shows whether the
// wind blows. After a lost GPU, the wind's grid must be made and filled again.
import { defineSketch } from '@null3d/engine';
import { createWind } from '@null3d/wind';

/** The card's material: a plane whose foot stands still. */
const CARD = /* wgsl */ `
var wind: texture_2d_array<f32>;

struct Uniforms {
    // The first layer of the state that the grid's last run wrote.
    layer: i32,
}

fn vertexOffset(input: VertexInput) -> vec3f {
    // The card stands in the middle of the box that the grid covers.
    let air = textureSampleLevel(wind, windSampler, vec2f(0.5), material.layer, 0.0);
    return vec3f(air.r, 0.0, 0.0) * (0.3 * input.uv.y);
}
`;

export default defineSketch((ctx) => {
	const { scene, geometry, materials } = ctx;
	scene.setBackground('#000000');
	scene.createAmbientLight({ intensity: 6 });
	const camera = scene.createPerspectiveCamera({ position: [0, 1, 5], target: [0, 1, 0] });
	scene.setActiveCamera(camera);
	const wind = createWind(ctx, { camera, air: { speed: 3, heading: 0 } });
	const material = materials.shader({
		wgsl: CARD,
		color: '#ffffff',
		roughness: 1,
		textures: { wind: wind.field.texture },
		uniforms: { layer: wind.field.texture.layer },
	});
	scene.createMesh({
		mesh: geometry.plane({ width: 0.3, height: 2, heightSegments: 8 }),
		material,
		position: [0, 1, 0],
	});
	return {
		onUpdate() {
			wind.update();
			material.setUniform('layer', wind.field.texture.layer);
		},
	};
});
