// Three levels of detail that the asset tool optimized in one run, so every level names one set of
// texture files. The sketch loads the finest level and waits until its textures are on the GPU,
// then loads the other two and waits again, then destroys the levels one by one. It reports the
// texture memory at each step and whether the levels hold the same texture objects.
import { defineSketch, type Prefab } from '@null3d/engine';

const LEVELS = [
	new URL('../assets/models/optimized/shared-levels/chair-lod0.glb', import.meta.url),
	new URL('../assets/models/optimized/shared-levels/chair-lod1.glb', import.meta.url),
	new URL('../assets/models/optimized/shared-levels/chair-lod2.glb', import.meta.url),
];

export default defineSketch(async ({ assets, textures, page }) => {
	const figures = () => ({
		memoryBytes: textures.memoryBytes,
		decodedBytes: textures.decodedBytes,
	});
	const finest = await assets.loadGltf(LEVELS[0] as URL);
	const prefabs: Prefab[] = [finest];
	const steps: Record<string, unknown> = {};
	let loaded = false;
	let step = 0;
	return {
		onUpdate() {
			if (textures.pendingUploads > 0) return;
			if (step === 0) {
				steps.one = {
					...figures(),
					textures: finest.textures.map((t) => ({
						width: t.width,
						height: t.height,
						format: t.format,
						bytes: t.bytes,
					})),
				};
				void Promise.all(LEVELS.slice(1).map((url) => assets.loadGltf(url))).then((more) => {
					prefabs.push(...more);
					loaded = true;
				});
				step = 1;
			} else if (step === 1 && loaded) {
				const all = prefabs.flatMap((prefab) => prefab.textures);
				steps.three = {
					...figures(),
					distinct: new Set(all).size,
					perLevel: prefabs.map((prefab) => prefab.textures.length),
					same: prefabs.every((prefab) =>
						prefab.textures.every((texture, k) => texture === finest.textures[k]),
					),
				};
				prefabs[0]?.destroy();
				prefabs[1]?.destroy();
				step = 2;
			} else if (step === 2) {
				steps.lastLevel = {
					decodedBytes: textures.decodedBytes,
					live: prefabs[2]?.textures.every((texture) => texture.live),
				};
				prefabs[2]?.destroy();
				step = 3;
			} else if (step === 3) {
				steps.none = {
					decodedBytes: textures.decodedBytes,
					live: prefabs[2]?.textures.some((texture) => texture.live),
				};
				step = 4;
				page.post('result', steps);
			}
		},
	};
});
