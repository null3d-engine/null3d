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
/** The KTX2 file, whose transcoded data waits in engine memory until its upload, as the game's do. */
const KTX2 = new URL('../assets/textures/budget-checker-etc1s.ktx2', import.meta.url);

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
 * How each load's address keeps it apart from the others: a fragment, the query that a production
 * build breaks when it inlines the map as a data URL, or the form that fits the map: the query for
 * a file and the fragment for a data URL. The page gives the query alone as the production test's
 * control.
 */
export type GroupsAddress = 'auto' | 'fragment' | 'query';

/** The page's start data: the textures, the first view's share, and the grid that the page reads. */
export interface GroupsData {
	total: number;
	firstView: number;
	mode: GroupsMode;
	address?: GroupsAddress;
	columns: number;
	rows: number;
	/** True to upload a reduced first map and the full chain behind it. */
	progressive?: boolean;
	/** The mip levels that a progressive first map leaves out. */
	holdBackLevels?: number;
	/** True to load a KTX2 file, so the textures' data waits in engine memory. */
	ktx2?: boolean;
	/** The texel bytes that one frame uploads, or undefined for the page's own figure. */
	uploadBytesPerFrame?: number;
	/** False to skip the second wave of later-group loads. */
	wave?: boolean;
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
		quality.set({
			uploadBytesPerFrame: (data as GroupsData).uploadBytesPerFrame ?? 64 * 1024,
			minRenderScale: 1,
			maxRenderScale: 1,
		});
		post.set({ toneMapping: 'none' });
		scene.setBackground('#000000');
		const {
			total,
			firstView,
			mode,
			address = 'auto',
			columns,
			rows,
			progressive: wanted,
			holdBackLevels,
			ktx2,
			wave: withWave = true,
		} = data as GroupsData;
		const map = ktx2 ? KTX2 : MAP;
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
		/** The map that each cell's quad draws, as its load lands. */
		const maps: (Texture | undefined)[] = [];
		/** Cell `k` counts from the top left, row by row. */
		const place = (k: number, map: Texture) => {
			maps[k] = map;
			scene.createMesh({
				mesh: quad,
				material: materials.unlit({ color: '#ff00ff', map }),
				position: [(k % columns) + 0.5, rows - Math.floor(k / columns) - 0.5, 0],
			});
		};
		// Every load has its own address, so each load decodes its own texture. A production build
		// inlines the small map as a data URL, where a query makes the URL unreadable; the address
		// then takes a fragment. A file keeps the query, which fetches each map's bytes once. The
		// page asks for the query alone as the production test's control.
		const query = address === 'query' || (address === 'auto' && map.protocol !== 'data:');
		const textureUrl = (k: number): URL => new URL(query ? `?texture=${k}` : `#texture=${k}`, map);
		const progressive = wanted ? { progressive: true, holdBackLevels } : {};
		const load = (k: number) =>
			assets.loadTexture(textureUrl(k), {
				...(k < firstView ? {} : { group: 'detail' }),
				...progressive,
			});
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
		/** The mip levels that the quads' maps hold back, and those that the budget dropped. */
		const heldBack = () => maps.map((map) => map?.heldBackLevels ?? -1);
		const dropped = () => maps.map((map) => map?.droppedLevels ?? -1);
		void engine.firstFrame.then(() =>
			page.post('first-frame', {
				frame: time.frame,
				waiting: textures.pendingUploads,
				heldBack: maps.slice(0, firstView).map((map) => map?.heldBackLevels ?? -1),
			}),
		);
		void engine.resident().then(report('first-view'));
		void engine.resident('detail').then(report('detail'));
		void engine
			.resident('detail', { full: true })
			.then(() =>
				page.post('full', { frame: time.frame, heldBack: heldBack(), dropped: dropped() }),
			);
		if (mode === 'all') {
			for (const [k, map] of (await Promise.all(loads)).entries()) place(k, map);
			return {};
		}
		if (mode === 'first-frame') {
			void engine.firstFrame.then(() => {
				page.post('detail-start', { frame: time.frame });
				for (let k = firstView; k < total; k++) void start(k).then((map) => place(k, map));
			});
			if (withWave)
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
		page.post('setup', { landed, mapProtocol: map.protocol });
		return {};
	},
);
