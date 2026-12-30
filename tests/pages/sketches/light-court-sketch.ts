// A small court for the light reference: a gray floor, a red wall, a green wall and a white one, a
// glowing panel in the open. A sun, a point light and a rectangle light it, under an even sky and a
// hemisphere light. Every light term that the engine works out exactly shows on a card here, so a
// test can hold the tracer and the engine against each other. ?leaves adds a screen of green leaf
// cards before a white wall, both behind the eye. ?roof adds two roofs over the court, a mesh and
// a row of a batch, which draw only from far off, so the sun shines through them. ?sun=off, ?lamps=off,
// ?sky=off, ?fill=off and ?panel=off each take one source away. ?mapped gives the
// walls a metalness of 1 and a map that takes it out or keeps it.
import { defineSketch } from '@null3d/engine';

const params = new URL(import.meta.url).searchParams;
const has = (name: string) => params.get(name) !== 'off';
/** The layer of the leaf cards, as the light reference's plan names it. */
const LEAVES = 1 << 28;

/**
 * A leaf card with a round hole that sways along itself in its shader, as the scenes' plants do. The
 * hole also slides across the card and enters again on its other side, so its share of the card
 * stays, and two moments hardly ever show the same screen.
 */
const SWAYING = /* wgsl */ `
fn vertexOffset(input: VertexInput) -> vec3f {
    return vec3f(0.06 * sin(frame.time * 9.0 + object.position.y * 2.1), 0.0, 0.0);
}

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    s.alpha = step(0.4, distance(fract(input.uv + frame.time * vec2f(0.7, 1.9)), vec2f(0.5)));
    return s;
}
`;

export default defineSketch(async ({ scene, assets, materials, geometry, textures, quality }) => {
	quality.set({ minRenderScale: 1, maxRenderScale: 1, contactShadowSteps: 0, bounceRays: 0 });
	const environment = await assets.builtinEnvironment('room');
	environment.sh.fill(0);
	environment.sh.fill(0.4 * Math.sqrt(4 * Math.PI), 0, 3);
	if (has('sky')) scene.setEnvironment(environment);
	scene.setBackground('#000000');
	if (has('fill'))
		scene.createHemisphereLight({ skyColor: '#8080ff', groundColor: '#ff8000', intensity: 0.5 });
	const camera = scene.createPerspectiveCamera({
		fov: 60,
		position: [0, 2.2, 5],
		target: [0, 0.8, 0],
		layers: 1 | LEAVES,
	});
	scene.setActiveCamera(camera);
	const slab = (
		color: [number, number, number],
		size: [number, number, number],
		position: [number, number, number],
	) =>
		scene.createMesh({
			mesh: geometry.box({ width: size[0], height: size[1], depth: size[2] }),
			material: materials.standard({ color, roughness: 1, specularIntensity: 0, ...mapped }),
			position,
			castShadows: true,
		});
	// Scanned models give each material a metalness of 1 and leave the rest to a map. ?mapped=stone
	// takes the metal out again, so the court looks as it does without it, and ?mapped=metal keeps it.
	const metal = params.get('mapped') === 'metal' ? 255 : 0;
	const metalMap = textures.fromData({
		width: 1,
		height: 1,
		data: new Uint8Array([255, 255, metal, 255]),
		format: 'rgba8unorm',
	});
	const mapped = params.has('mapped') && { metalness: 1, metalnessRoughnessMap: metalMap };
	slab([0.5, 0.5, 0.5], [12, 0.2, 12], [0, -0.1, 0]);
	slab([0.8, 0.1, 0.1], [0.2, 3, 6], [-3.1, 1.5, 0]);
	slab([0.1, 0.8, 0.15], [0.2, 3, 6], [3.1, 1.5, 0]);
	slab([0.7, 0.7, 0.7], [6, 3, 0.2], [0, 1.5, -3.1]);
	if (has('sun'))
		scene.createDirectionalLight({
			direction: [-0.3, -1, -0.5],
			color: '#ffe2b8',
			intensity: 3,
			castShadows: true,
			shadow: { distance: 20 },
		});
	if (has('lamps')) {
		scene.createPointLight({ position: [1.5, 1.6, -1], color: '#ffb060', intensity: 5, range: 15 });
		scene.createRectAreaLight({
			position: [-1.2, 2.4, -1],
			target: [-1.2, 0, -0.6],
			range: 20,
			width: 1.4,
			height: 0.8,
			color: '#90b0ff',
			intensity: 4,
		});
	}
	if (has('panel'))
		scene.createMesh({
			mesh: geometry.box({ width: 0.9, height: 0.9, depth: 0.05 }),
			material: materials.standard({
				color: '#404040',
				roughness: 1,
				specularIntensity: 0,
				emissive: '#ff8040',
				emissiveIntensity: 2,
			}),
			position: [0.4, 0.8, -2.6],
		});
	if (params.has('leaves')) {
		// Cards with a round hole each, whose cover is one less the hole's share of the card.
		const leaves = scene.createInstances(geometry.plane({ width: 1, height: 1 }), 9, {
			material: materials.shader({
				wgsl: SWAYING,
				color: [0.1, 0.3, 0.05],
				alphaMode: 'mask',
				alphaCutoff: 0.5,
				doubleSided: true,
				roughness: 1,
				specularIntensity: 0,
			}),
		});
		leaves.setLayers(LEAVES);
		// They stand side by side behind the eye, where they shade no card.
		for (let k = 0; k < 9; k++)
			leaves.positions.set([(k % 3) - 1, 0.6 + Math.floor(k / 3), 8], k * 3);
		leaves.markDirty();
		slab([0.8, 0.8, 0.8], [6, 3, 0.2], [0, 1.5, 9]);
	}
	if (params.has('roof')) {
		const mesh = geometry.box({ width: 6, height: 0.1, depth: 14 });
		const material = materials.standard({ color: '#ffffff', roughness: 1, specularIntensity: 0 });
		const left = scene.createMesh({ mesh, material, position: [-3, 5, 1], castShadows: true });
		left.setDrawRange(50, Number.POSITIVE_INFINITY);
		const right = scene.createInstances(mesh, 1, { material, castShadows: true });
		right.positions.set([3, 5, 1]);
		right.markDirty();
		right.setDrawRange(50, Number.POSITIVE_INFINITY);
	}
	return {};
});
