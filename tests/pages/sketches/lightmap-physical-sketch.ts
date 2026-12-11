// A physical bake with a caustic tail, encoded by the asset tool, loaded and drawn beside the same
// EXR through an identity map. The asset tool encodes the committed EXR twice (the test page's spec
// serves both maps): once at an explicit scale of 1 as half floats, which keeps the EXR's values,
// and once at the robust 99.5 percentile as 8-bit sRGB texels with the file's scale. Both materials
// take `lightMapIntensity` of pi, because the bake holds E/pi. The two frames must match within the
// 8-bit encoder's rounding: the radiance, the scale and the material path all move the picture
// together, and a wrong scale, decode or intensity moves it apart.
import { defineSketch, type Material, type Mesh } from '@null3d/engine';

/** The quad's half width and half height. */
const HALF_WIDTH = 1.2;
const HALF_HEIGHT = 0.7;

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

export default defineSketch(
	async ({ scene, materials, geometry, assets, page }) => {
		scene.setBackground('#000000');
		scene.setActiveCamera(
			scene.createPerspectiveCamera({
				fov: 35,
				near: 0.1,
				far: 50,
				position: [0, 0, 3.2],
				target: [0, 0, 0],
			}),
		);
		const [reference, encoded] = await Promise.all([
			assets.loadLightMap('/physical-bake/reference.json', { uvSet: 0 }),
			assets.loadLightMap('/physical-bake/encoded.json', { uvSet: 0 }),
		]);
		// The bake holds E/pi, so the material's intensity is pi and the shader's 1/pi gives the
		// material's diffuse colour times the map. No environment or scene light adds to it.
		const look = { color: '#ffffff', roughness: 1, metalness: 0, environmentDiffuse: false };
		const referenceMaterial = materials.standard({
			...look,
			lightMap: reference.texture,
			lightMapIntensity: Math.PI,
		});
		const encodedMaterial = materials.standard({
			...look,
			lightMap: encoded.texture,
			lightMapIntensity: Math.PI,
		});
		const mesh: Mesh = scene.createMesh({
			mesh: geometry.fromArrays(quad()),
			material: referenceMaterial,
		});
		const materialsByMessage: Record<string, Material> = {
			reference: referenceMaterial,
			encoded: encodedMaterial,
		};
		page.post('ready');
		page.onMessage((message) => {
			const material = typeof message === 'string' ? materialsByMessage[message] : undefined;
			if (!material) return;
			mesh.setMaterial(material);
			void scene.warmUp().then(() => page.post('settled'));
		});
	},
	{
		// Each payload's address comes from its metadata, so its download follows it.
		serialLoadWarning: false,
	},
);
