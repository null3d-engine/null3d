// A scene whose first frame builds the same pipelines on the dev server and in a production build,
// for the pipeline parity test. A function makes each glowing material from a tagged WGSL literal,
// so the literal's compiled WGSL unpacks again at each call: both values share one template, which
// the plugin's content key gives them in both builds. A point light makes the first frame build the
// light clustering's compute pipelines on WebGPU. The setup awaits two maps and does not warm the
// scene up, so the frames after it only upload until both maps are on the GPU, and the first frame
// that draws comes after them. The render scale stays whole, so the first frame never builds the
// final pass's step that scales a lower one up.
import { defineSketch, type Materials } from '@null3d/engine';

/** A standard material whose surface glows in `color`, made from WGSL that each call unpacks. */
function glowing(materials: Materials, color: string) {
	return materials.shader({
		color,
		roughness: 0.6,
		wgsl: /* wgsl */ `
fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    s.emissive += s.baseColor * 0.4;
    return s;
}
`,
	});
}

export default defineSketch(async ({ scene, materials, geometry, assets, quality }) => {
	quality.set({ minRenderScale: 1, maxRenderScale: 1 });
	scene.setBackground('#20242a');
	const camera = scene.createPerspectiveCamera({
		fov: 45,
		near: 0.1,
		far: 50,
		position: [0, 1.5, 7],
		target: [0, 0, 0],
	});
	scene.setActiveCamera(camera);
	scene.createDirectionalLight({ direction: [-0.4, -1, -0.3], intensity: 2 });
	scene.createPointLight({ color: '#ffd8a0', intensity: 20, range: 6, position: [0, 1.5, 1.5] });
	const sphere = geometry.sphere({ radius: 0.5, widthSegments: 24, heightSegments: 12 });
	const box = geometry.box({ width: 0.8, height: 0.8, depth: 0.8 });
	const [checker, quadrants] = await Promise.all([
		assets.loadTexture(new URL('../assets/textures/budget-checker.png', import.meta.url).href),
		assets.loadTexture(new URL('../assets/textures/quadrants.png', import.meta.url).href),
	]);
	const red = glowing(materials, '#e04040');
	const blue = glowing(materials, '#4060e0');
	scene.createMesh({ mesh: sphere, material: red, position: [-3, 0, 0] });
	scene.createMesh({ mesh: sphere, material: blue, position: [-1.5, 0, 0] });
	const checked = materials.standard({ color: '#ffffff', map: checker });
	scene.createMesh({ mesh: box, material: checked, position: [0, 0, 0] });
	const flat = materials.unlit({ map: quadrants });
	scene.createMesh({ mesh: box, material: flat, position: [1.5, 0, 0] });
	const metal = materials.standard({ color: '#60c0a0', metalness: 0.5 });
	scene.createMesh({ mesh: sphere, material: metal, position: [3, 0, 0] });
});
