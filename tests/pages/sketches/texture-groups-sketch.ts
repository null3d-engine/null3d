// 438 textures on a grid of quads, for the residency groups test: the first 60 load in the first
// view's group and the rest in a later group, 'detail'. A small per-frame upload budget takes about
// four textures a frame, so the later group's textures wait for many frames after the first view's
// are on the GPU. Each material has a magenta base color, which the map multiplies: a quad whose
// map is not on the GPU draws magenta. The sketch tells the page the frame and the waiting uploads
// at the first frame and as each group becomes resident. With `awaitAll`, the setup awaits every
// load, so all 438 textures wait to upload as the setup returns. Otherwise it awaits the first view
// alone, and the later group's loads land after the setup, each quad as its texture arrives.
import { defineSketch, type MeshArrays, type Texture } from '@null3d/engine';

const MAP = new URL('../assets/textures/quarters.png', import.meta.url);

/** A square that faces the camera, a little smaller than its cell, with the map's whole area on it. */
const QUAD: MeshArrays = {
	positions: [-0.4, -0.4, 0, 0.4, -0.4, 0, 0.4, 0.4, 0, -0.4, 0.4, 0],
	normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
	uvs: [0, 0, 1, 0, 1, 1, 0, 1],
	indices: [0, 1, 2, 0, 2, 3],
};

/** The page's start data: the textures, the first view's share, and the grid that the page reads. */
export interface GroupsData {
	total: number;
	firstView: number;
	awaitAll: boolean;
	columns: number;
	rows: number;
}

export default defineSketch<GroupsData>(
	async ({
		scene,
		materials,
		geometry,
		assets,
		textures,
		quality,
		post,
		page,
		data,
		time,
		engine,
	}) => {
		quality.set({ uploadBytesPerFrame: 64 * 1024, minRenderScale: 1, maxRenderScale: 1 });
		post.set({ toneMapping: 'none' });
		scene.setBackground('#000000');
		const { total, firstView, awaitAll, columns, rows } = data as GroupsData;
		const camera = scene.createOrthographicCamera({
			left: 0,
			right: columns,
			top: rows,
			bottom: 0,
			near: 0.1,
			far: 10,
			position: [0, 0, 5],
			target: [0, 0, 0],
		});
		scene.setActiveCamera(camera);
		const quad = geometry.fromArrays(QUAD);
		/** Cell `k` counts from the top left, row by row. */
		const place = (k: number, map: Texture) =>
			scene.createMesh({
				mesh: quad,
				material: materials.unlit({ color: '#ff00ff', map }),
				position: [(k % columns) + 0.5, rows - Math.floor(k / columns) - 0.5, 0],
			});
		// Every file has its own address, so each load downloads and decodes its own texture.
		const load = (k: number) =>
			assets.loadTexture(new URL(`?texture=${k}`, MAP), k < firstView ? {} : { group: 'detail' });
		/** The later group's loads that have landed. */
		let landed = 0;
		const loads = Array.from({ length: total }, (_, k) => {
			const loading = load(k);
			if (k >= firstView)
				void loading.then(() => {
					landed++;
				});
			return loading;
		});
		const report = (name: string) => () =>
			page.post(name, { frame: time.frame, waiting: textures.pendingUploads });
		void engine.firstFrame.then(report('first-frame'));
		void engine.resident().then(report('first-view'));
		void engine.resident('detail').then(report('detail'));
		if (awaitAll) {
			for (const [k, map] of (await Promise.all(loads)).entries()) place(k, map);
			return {};
		}
		for (const [k, map] of (await Promise.all(loads.slice(0, firstView))).entries()) place(k, map);
		for (const [k, map] of loads.entries())
			if (k >= firstView) void map.then((texture) => place(k, texture));
		page.post('setup', { landed });
		return {};
	},
);
