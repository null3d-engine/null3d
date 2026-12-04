// Three levels of detail that the asset tool optimized in one run, so every level names one set of
// texture files. At the page's word the sketch loads the finest level, then the other two, then
// destroys two levels, then the last. After each step it waits until no texture waits to upload,
// and replies with what the levels hold, so the page can measure the texture memory between steps.
import { defineSketch, type Prefab } from '@null3d/engine';

const LEVELS = [
	new URL('../assets/models/optimized/shared-levels/chair-lod0.glb', import.meta.url),
	new URL('../assets/models/optimized/shared-levels/chair-lod1.glb', import.meta.url),
	new URL('../assets/models/optimized/shared-levels/chair-lod2.glb', import.meta.url),
];

export default defineSketch(({ assets, textures, page }) => {
	const prefabs: Prefab[] = [];
	let reply: { name: string; data: () => unknown } | undefined;
	const after = (name: string, data: () => unknown) => {
		reply = { name, data };
	};
	page.onMessage((name) => {
		if (name === 'one')
			void assets.loadGltf(LEVELS[0] as URL).then((finest) => {
				prefabs.push(finest);
				after('one', () => ({
					textures: finest.textures.map((t) => ({
						width: t.width,
						height: t.height,
						format: t.format,
						bytes: t.bytes,
					})),
				}));
			});
		if (name === 'three')
			void Promise.all(LEVELS.slice(1).map((url) => assets.loadGltf(url))).then((more) => {
				prefabs.push(...more);
				const finest = prefabs[0] as Prefab;
				after('three', () => ({
					distinct: new Set(prefabs.flatMap((prefab) => prefab.textures)).size,
					perLevel: prefabs.map((prefab) => prefab.textures.length),
					same: prefabs.every((prefab) =>
						prefab.textures.every((texture, k) => texture === finest.textures[k]),
					),
				}));
			});
		if (name === 'two-gone') {
			prefabs[0]?.destroy();
			prefabs[1]?.destroy();
			after('two-gone', () => ({ live: prefabs[2]?.textures.every((texture) => texture.live) }));
		}
		if (name === 'all-gone') {
			prefabs[2]?.destroy();
			after('all-gone', () => ({ live: prefabs[2]?.textures.some((texture) => texture.live) }));
		}
	});
	return {
		onUpdate() {
			if (reply === undefined || textures.uploads().waiting > 0) return;
			page.post(reply.name, reply.data());
			reply = undefined;
		},
	};
});
