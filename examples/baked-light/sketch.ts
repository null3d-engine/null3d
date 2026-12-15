// Baked light: a room lit by light maps that the sketch bakes at its start. The room is a glTF
// model that room.ts makes in code and the sketch loads like a file, so the loader makes its
// materials. prefab.materialValues lists the file's materials, each with the materials made from
// it, so one loop reaches them all. The Baked light button gives each of them the day bake, the
// evening bake or no light map with material.setMaps, which changes a material's maps in place. The
// labels give the file's materials and the engine's count of materials in use, which stays the same
// with each bake: a swap makes no new material. bake.ts works out the light of each texel. A light
// map lights only a surface's diffuse color, so a metal takes none of it: the brass vase and the
// steel ball show the room through a reflection probe over it, captured again with each bake. The
// room's materials take `environmentDiffuse: false`, so the probe gives them its gloss but not its
// diffuse light, which their light map already holds.
import { defineSketch, type Texture } from '@null3d/engine';
import { createObjectUrl } from '@null3d/engine/host/services/blob';
import { interact } from '../lib/interact';
import { reportLoading } from '../lib/progress';
import { bake, type Daylight } from './bake';
import { faces, LIGHT_MAP_WIDTH, metalProps, PROPS, ROOM, roomFile } from './room';

/** A direction of length 1. */
function unit(x: number, y: number, z: number): [number, number, number] {
	const length = Math.hypot(x, y, z);
	return [x / length, y / length, z / length];
}

/** The bakes: a high white sun under a blue sky, and a low orange sun at dusk. */
const BAKES: Record<string, Daylight & { background: string }> = {
	Day: {
		sun: unit(-0.62, 0.66, -0.28),
		sunLight: [3.4, 3.1, 2.7],
		zenith: [0.3, 0.5, 0.95],
		horizon: [0.8, 0.9, 1.05],
		ground: [0.35, 0.33, 0.27],
		background: '#9ec3e6',
	},
	Evening: {
		sun: unit(-0.94, 0.24, -0.2),
		sunLight: [3.2, 1.5, 0.55],
		zenith: [0.14, 0.16, 0.38],
		horizon: [0.75, 0.48, 0.38],
		ground: [0.13, 0.1, 0.08],
		background: '#d9905f',
	},
};
/** The point that the camera looks at, low in the room's far half. */
const TARGET = [-0.6, 0.9, -1.8] as const;

export default defineSketch<{ light?: string }>(async (ctx) => {
	const { scene, assets, textures, debug, page, ui, post, engine } = ctx;
	reportLoading(ctx);
	post.set({
		toneMapping: 'aces',
		exposure: 1.6,
		bloom: { intensity: 0.15, threshold: 1 },
		ao: { radius: 0.4 },
		vignette: { intensity: 0.5 },
	});
	scene.createAmbientLight({ color: '#c8d4e6', intensity: 0.1 });
	page.post('loading', 'Building the room');
	const { faces: all, height } = faces();
	const room = await assets.loadGltf(createObjectUrl(await roomFile(all, height)));
	const copy = scene.instantiate(room);
	for (const file of room.materialValues)
		for (const material of file.materials) material.set({ environmentDiffuse: false });
	const probe = scene.createReflectionProbe({
		box: { min: ROOM.min, max: ROOM.max },
		position: [0, 1.4, -1.5],
	});
	metalProps(ctx);

	// Each bake runs once, when it is first shown, and its light map stays for the next time.
	const baked = new Map<string, Texture>();
	const lightMap = (name: string, daylight: Daylight) => {
		let map = baked.get(name);
		if (!map) {
			page.post('loading', `Baking the ${name.toLowerCase()} light`);
			const data = bake(all, LIGHT_MAP_WIDTH, height, daylight);
			map = textures.fromData({
				width: LIGHT_MAP_WIDTH,
				height,
				format: 'rgba16float',
				data,
				uvSet: 1,
			});
			baked.set(name, map);
		}
		return map;
	};
	const show = (name: string) => {
		const daylight = BAKES[name];
		const map = daylight ? lightMap(name, daylight) : null;
		for (const file of room.materialValues)
			for (const material of file.materials) material.setMaps({ lightMap: map });
		scene.setBackground((daylight ?? BAKES.Day)?.background ?? '#9ec3e6');
		// The probe captures the room again once the new bake is on the GPU.
		void engine.resident().then(() => probe.capture());
	};
	page.onMessage((name, value) => {
		if (name === 'light') show(String(value));
	});
	// The page's address can name the bake to start with, which the page passes as start data.
	show(ctx.data?.light ?? 'Day');

	const made = room.materialValues.reduce((sum, file) => sum + file.materials.length, 0);
	ui.trackLabel(copy, 'file', { offset: [0.6, 2.75, -3.95] });
	ui.trackLabel(copy, 'used', { offset: [0.6, 2.5, -3.95] });
	page.post('label', {
		id: 'file',
		text: `${room.materialValues.length} materials in the file, ${made} made from them`,
	});
	let shown = -1;
	const used = () => {
		const count = debug.frameStats().materials;
		if (count === shown) return;
		shown = count;
		const text =
			count > 0 ? `Materials in use: ${count}, the same with each bake` : 'Materials in use: …';
		page.post('label', { id: 'used', text });
	};
	used();

	const camera = scene.createPerspectiveCamera({
		fov: 60,
		near: 0.05,
		far: 50,
		position: [0.4, 1.5, 1.6],
		target: TARGET,
		layers: 1 | PROPS,
	});
	scene.setActiveCamera(camera);
	// The limits keep the camera inside the room's near half, below the ceiling.
	const view = interact(ctx, camera, {
		target: TARGET,
		minDistance: 1,
		maxDistance: 3.6,
		enablePan: false,
		minPolarAngle: 1.1,
		maxPolarAngle: 1.75,
		minAzimuthAngle: -0.6,
		maxAzimuthAngle: 0.9,
	});
	return {
		onUpdate(dt) {
			view.update(dt);
			used();
		},
	};
});
