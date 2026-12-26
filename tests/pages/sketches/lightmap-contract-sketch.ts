// A white quad under one point light, drawn twice: with the live light, and with a light map that
// holds the same radiance, at the material's documented intensity. The page builds the map from the
// light's own values, so the two frames must match. The map holds the radiance that a white surface
// sends back, which is the irradiance divided by pi, and the material sets `lightMapIntensity` to
// pi, as the guide states for a bake that holds radiance. A third frame draws the same map at an
// intensity of 1, which is pi times darker: the match is not of two frames that ignore the map.
//
// The quad is smooth and has no highlight, because a light map holds the light that a surface sends
// out evenly to all sides. With ?rough the quad is as rough as it can be, and its live light changes
// with the side that the camera sees it from. The messages 'front', 'lamp-side' and 'far-side' move
// the camera. This view has no tone curve and a dimmer lamp, so that a frame's values give the light.
import { defineSketch, type Material, type Mesh } from '@null3d/engine';
import { toHalfFloat } from '../../../packages/engine/src/scene/half-float';
import { blobUrl, lightMapUrl } from '../lib/light-map-files';

/** The radiance's texels along each side. */
const SIZE = 64;
/** The point light's place, in meters. */
const LIGHT = [0.8, 0.9, 2.2] as const;
/** True for the rough quad, which the page measures from three sides. */
const ROUGH = new URL(import.meta.url).searchParams.has('rough');
/** The light's intensity in candela. The rough quad's stays below white, where a frame clips. */
const INTENSITY = ROUGH ? 11 : 30;
/** The light's range, far past the quad. */
const RANGE = 50;
/** The quad's half width and half height. */
const HALF_WIDTH = 1.2;
const HALF_HEIGHT = 0.7;
/** The camera's distance from the middle of the quad. */
const DISTANCE = 3.2;
/** The angle in degrees from the quad's normal to the camera, for each side that it looks from. */
const SIDES: Record<string, number> = { front: 0, 'lamp-side': 55, 'far-side': -55 };

/**
 * The radiance that a white surface sends back under the point light, at each texel of the map, as
 * four half floats. The quad's first texture coordinate set places each texel, and row 0 is the row
 * at v = 0, the quad's bottom. Half floats hold the brightest texel above 1.
 */
function radianceHalves(): Uint8Array {
	const halves = new Uint16Array(SIZE * SIZE * 4);
	for (let y = 0; y < SIZE; y++) {
		for (let x = 0; x < SIZE; x++) {
			const u = (x + 0.5) / SIZE;
			const v = (y + 0.5) / SIZE;
			const point = [-HALF_WIDTH + 2 * HALF_WIDTH * u, -HALF_HEIGHT + 2 * HALF_HEIGHT * v, 0];
			const toLight = [
				LIGHT[0] - (point[0] as number),
				LIGHT[1] - (point[1] as number),
				LIGHT[2] - (point[2] as number),
			];
			const distance = Math.hypot(toLight[0] as number, toLight[1] as number, toLight[2] as number);
			const cosine = (toLight[2] as number) / distance;
			const lit = (INTENSITY * Math.max(0, cosine)) / (distance * distance * Math.PI);
			const at = (y * SIZE + x) * 4;
			for (let c = 0; c < 3; c++) halves[at + c] = toHalfFloat(lit);
			halves[at + 3] = toHalfFloat(1);
		}
	}
	return new Uint8Array(halves.buffer);
}

/** The quad of the view: positions, normals and texture coordinates, and its two triangles. */
function quad() {
	const positions = new Float32Array([
		-HALF_WIDTH,
		-HALF_HEIGHT,
		0,
		HALF_WIDTH,
		-HALF_HEIGHT,
		0,
		-HALF_WIDTH,
		HALF_HEIGHT,
		0,
		HALF_WIDTH,
		HALF_HEIGHT,
		0,
	]);
	const normals = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]);
	const uvs = new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]);
	const indices = new Uint16Array([0, 1, 3, 0, 3, 2]);
	return { positions, normals, uvs, indices };
}

export default defineSketch(async ({ scene, materials, geometry, assets, page, post }) => {
	const camera = scene.createPerspectiveCamera({
		fov: 35,
		near: 0.1,
		far: 50,
		position: [0, 0, DISTANCE],
		target: [0, 0, 0],
	});
	scene.setActiveCamera(camera);
	if (ROUGH) post.set({ toneMapping: 'none' });
	const radiance = blobUrl(radianceHalves(), 'application/octet-stream');
	const map = await assets.loadLightMap(
		lightMapUrl({ width: SIZE, height: SIZE, encoding: 'rgba16float', radiance }),
		{ uvSet: 0 },
	);
	const look = { color: '#ffffff', roughness: ROUGH ? 1 : 0, metalness: 0, specularIntensity: 0 };
	const live = materials.standard(look);
	const mapped = materials.standard({
		...look,
		lightMap: map.texture,
		lightMapIntensity: Math.PI,
	});
	const low = materials.standard({ ...look, lightMap: map.texture, lightMapIntensity: 1 });
	const quads: Mesh[] = [scene.createMesh({ mesh: geometry.fromArrays(quad()), material: live })];
	const light = scene.createPointLight({
		position: [LIGHT[0], LIGHT[1], LIGHT[2]],
		intensity: INTENSITY,
		range: RANGE,
		color: '#ffffff',
	});
	const byMessage: Record<string, { material: Material; intensity: number }> = {
		live: { material: live, intensity: INTENSITY },
		map: { material: mapped, intensity: 0 },
		low: { material: low, intensity: 0 },
	};
	page.onMessage((message) => {
		if (typeof message !== 'string') return;
		const side = SIDES[message];
		if (side !== undefined) {
			const angle = (side * Math.PI) / 180;
			camera.setPosition(DISTANCE * Math.sin(angle), 0, DISTANCE * Math.cos(angle));
			camera.lookAt(0, 0, 0);
			page.post('settled');
			return;
		}
		const next = byMessage[message];
		if (!next) return;
		for (const mesh of quads) mesh.setMaterial(next.material);
		light.setIntensity(next.intensity);
		void scene.warmUp().then(() => page.post('settled'));
	});
});
