// A sketch that reports its quality preset and settings during setup, with the texture settings
// that the core holds. When the page sends 'budget', it sets its own upload budget. When the page
// sends 'pick', it changes the preset and reports the one that then runs. When the page sends
// 'set', it changes its settings, and it reports each change it hears of, with the core's texture
// settings, or the error that refused one. It answers 'now' with the preset and the settings of
// that moment. With ?calibrate=call in its own address, it leaves the calibration of a first run to
// the page's 'calibrate' message, and reports its end. With ?calibrate=grown, the setup names work
// that loads large textured boxes after the first frame, and with ?calibrate=never, work that never
// ends. With ?addon=wind, it makes the wind add-on, whose grid pass exists only from Medium up.
// When the page sends 'glass', it adds a box that lets light through, which makes each frame copy
// its scene, and answers 'glass'. With the message's data 'unused', it makes a glass material, a
// material that reads the scene's depth and a decal material, which no object takes, so no frame
// copies its scene. With ?scene=grid, the sketch asks for High's bounce light, and a light probe
// grid lights the scene, which takes the place of that light. With ?scene=scatter, the sketch asks
// for High's subsurface blur, a box has a material that scatters, and the bounce light is off.
import { bakeProbes, defineSketch } from '@null3d/engine';
import { createWind, type Wind } from '@null3d/wind';

/** A surface function that fades with the scene's depth behind it. */
const DEPTH_WGSL = /* wgsl */ `
fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    s.alpha = 1.0 - sceneDepth(input.fragCoord.xy / frame.resolution);
    return s;
}
`;
const own = new URL(import.meta.url).searchParams;
const calibrate = own.get('calibrate');
const lightScene = own.get('scene');
/** High's bounce rays and subsurface blur taps, which the light scenes ask for at any preset. */
const HIGH_LIGHT = { bounceRays: 4, subsurfaceSamples: 17 } as const;
/** The boxes of the later work, and the width and height of each one's map. */
const BOXES = 8;
const MAP_SIZE = 2048;

/** A map of noise, so that no level of it is one flat color. */
async function noiseMap(): Promise<ImageBitmap> {
	const pixels = new Uint32Array(MAP_SIZE * MAP_SIZE);
	for (let k = 0; k < pixels.length; k++) pixels[k] = (0xff000000 | ((k * 2654435761) >>> 8)) >>> 0;
	return createImageBitmap(new ImageData(new Uint8ClampedArray(pixels.buffer), MAP_SIZE, MAP_SIZE));
}

export default defineSketch(
	(ctx) => {
		const { scene, geometry, materials, quality, page, textures, engine } = ctx;
		let wind: Wind | undefined;
		if (own.get('addon') === 'wind') {
			const camera = scene.createPerspectiveCamera({
				fov: 50,
				near: 0.1,
				far: 200,
				position: [0, 2, 9],
			});
			scene.setActiveCamera(camera);
			wind = createWind(ctx, { camera, box: 64 });
		}
		const grow = async () => {
			await engine.firstFrame;
			scene.setActiveCamera(
				scene.createPerspectiveCamera({ fov: 50, near: 0.1, far: 50, position: [0, 0, 9] }),
			);
			scene.createDirectionalLight({ direction: [-1, -2, -2], intensity: 3, castShadows: true });
			const mesh = geometry.box();
			for (let k = 0; k < BOXES; k++)
				scene.createMesh({
					mesh,
					material: materials.standard({ map: textures.fromImageBitmap(await noiseMap()) }),
					position: [(k % 4) * 1.6 - 2.4, k < 4 ? 0.9 : -0.9, 0],
					castShadows: true,
					receiveShadows: true,
				});
			page.post('grown', null);
		};
		if (lightScene === 'grid') {
			quality.set({ bounceRays: HIGH_LIGHT.bounceRays });
			const grid = bakeProbes(scene, { box: { min: [-1, 0, -1], max: [1, 1, 1] } }).finish();
			scene.setLightProbeGrid({
				texture: grid.toTexture(textures),
				origin: grid.origin,
				spacing: grid.spacing,
				counts: grid.counts,
			});
		}
		if (lightScene === 'scatter') {
			quality.set({ bounceRays: 0, subsurfaceSamples: HIGH_LIGHT.subsurfaceSamples });
			scene.createMesh({
				mesh: geometry.box(),
				material: materials.standard({ subsurfaceRadius: 0.01 }),
			});
		}
		if (calibrate === 'grown') engine.settleAfter(grow());
		if (calibrate === 'never') engine.settleAfter(new Promise(() => {}));
		const report = () => ({
			settings: { ...quality.settings },
			core: { uploadBudget: textures.uploadBudget, maxAnisotropy: textures.maxAnisotropy },
		});
		const state = () => ({ preset: quality.preset, choice: quality.choice, ...report() });
		page.post('quality', state());
		quality.onChange(() => page.post('changed', report()));
		const measure = async () => {
			const measured = await quality.calibrate();
			page.post('calibrated', { measured, ...state() });
		};
		page.onMessage((name, data) => {
			if (name === 'budget') textures.setUploadBudget(data as number);
			if (name === 'calibrate') void measure();
			if (name === 'now') page.post('now', state());
			if (name === 'glass') {
				const material = materials.standard({ transmission: 1 });
				if (data === 'unused') {
					materials.shader({
						wgsl: DEPTH_WGSL,
						sceneInputs: ['sceneDepth'],
						alphaMode: 'blend',
						depthWrite: false,
					});
					materials.decal({ color: '#b05a28' });
				} else {
					scene.createMesh({ mesh: geometry.box(), material });
				}
				page.post('glass', null);
			}
			if (name === 'pick')
				void quality
					.setPreset(data as Parameters<typeof quality.setPreset>[0])
					.then(() => page.post('picked', state()));
			if (name !== 'set') return;
			try {
				quality.set(data as Parameters<typeof quality.set>[0]);
			} catch (error) {
				page.post('refused', (error as Error).message);
			}
		});
		return { onUpdate: () => wind?.update() };
	},
	{ calibrateOnCall: calibrate === 'call' },
);
