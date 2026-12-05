// 438 textures on a grid of quads, for the residency groups test: the first 60 load in the first
// view's group and the rest in a later group, 'detail'. A small per-frame upload budget takes about
// four textures a frame, so the later group's textures wait for many frames after the first view's
// are on the GPU. Each material has a magenta base color, which the map multiplies: a quad whose
// map is not on the GPU draws magenta. The sketch tells the page the frame and the waiting uploads
// at the first frame and as each group becomes resident. The start data's `mode` says when the
// later group loads:
// - 'all': the setup awaits every load, so all 438 textures wait to upload as the setup returns.
// - 'first-view': the setup starts every load and awaits the first view's alone, so the later
//   group's loads land after the setup, and each quad stands as its texture arrives.
// - 'first-frame': the setup loads the first view alone, and the later group's loads start at the
//   first frame. Once that group is resident, a second wave of loads into it starts, and the
//   sketch's wait for the group, made after the wave started, must wait for the wave.
import { defineSketch, type MeshArrays, type Texture } from '@null3d/engine';

const MAP = new URL('../assets/textures/quarters.png', import.meta.url);

/** A square that faces the camera, a little smaller than its cell, with the map's whole area on it. */
const QUAD: MeshArrays = {
	positions: [-0.4, -0.4, 0, 0.4, -0.4, 0, 0.4, 0.4, 0, -0.4, 0.4, 0],
	normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
	uvs: [0, 0, 1, 0, 1, 1, 0, 1],
	indices: [0, 1, 2, 0, 2, 3],
};

/** When the later group's loads start, as the file's header describes. */
export type GroupsMode = 'all' | 'first-view' | 'first-frame';

/**
 * How each load's address keeps it apart from the others: a fragment, or the query that a production
 * build breaks when it inlines the map as a data URL. The page gives the query only as the
 * production test's control.
 */
export type GroupsAddress = 'fragment' | 'query';

/** The page's start data: the textures, the first view's share, and the grid that the page reads. */
export interface GroupsData {
	total: number;
	firstView: number;
	mode: GroupsMode;
	address?: GroupsAddress;
	columns: number;
	rows: number;
}

/** The loads of the second wave into the later group, at addresses that no quad's map has. */
const WAVE = 40;
const WAVE_FIRST = 1000;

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
		const { total, firstView, mode, address = 'fragment', columns, rows } = data as GroupsData;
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
		// Every load has its own address, so each load decodes its own texture. A fragment keeps the
		// addresses apart without changing the bytes fetched, which a production build needs when it
		// inlines the small map as a data URL: a query would make that URL unreadable. The page asks
		// for the query only to prove the production test would fail without the fragment.
		const load = (k: number) =>
			assets.loadTexture(
				new URL(address === 'query' ? `?texture=${k}` : `#texture=${k}`, MAP),
				k < firstView ? {} : { group: 'detail' },
			);
		/** The later group's loads that have landed. */
		let landed = 0;
		/** Starts the load of cell `k`, which counts as it lands when it is the later group's. */
		const start = (k: number) => {
			const loading = load(k);
			if (k >= firstView)
				void loading.then(() => {
					landed++;
				});
			return loading;
		};
		const loads = Array.from({ length: mode === 'first-frame' ? firstView : total }, (_, k) =>
			start(k),
		);
		const report = (name: string) => () =>
			page.post(name, { frame: time.frame, waiting: textures.pendingUploads });
		void engine.firstFrame.then(report('first-frame'));
		void engine.resident().then(report('first-view'));
		void engine.resident('detail').then(report('detail'));
		if (mode === 'all') {
			for (const [k, map] of (await Promise.all(loads)).entries()) place(k, map);
			return {};
		}
		if (mode === 'first-frame') {
			void engine.firstFrame.then(() => {
				page.post('detail-start', { frame: time.frame });
				for (let k = firstView; k < total; k++) void start(k).then((map) => place(k, map));
			});
			void engine.resident('detail').then(() => {
				let waveLanded = 0;
				for (let k = 0; k < WAVE; k++)
					void load(WAVE_FIRST + k).then(() => {
						waveLanded++;
					});
				const from = time.frame;
				void engine.resident('detail').then(() =>
					page.post('wave', {
						from,
						frame: time.frame,
						waiting: textures.pendingUploads,
						landed: waveLanded,
					}),
				);
			});
		}
		for (const [k, map] of (await Promise.all(loads.slice(0, firstView))).entries()) place(k, map);
		if (mode === 'first-view')
			for (const [k, map] of loads.entries())
				if (k >= firstView) void map.then((texture) => place(k, texture));
		page.post('setup', { landed });
		return {};
	},
);
