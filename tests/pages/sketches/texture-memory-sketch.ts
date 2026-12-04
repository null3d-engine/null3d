// Makes textures of known sizes and formats when the page asks, and destroys them on the next ask,
// for the browser test that sums their bytes on its own and compares the sum with engine.measure():
// a 1024 x 1024 data map with every mip level, a 512 x 512 KTX2 file of ten levels, a directional
// light map of two levels, a cube background of six 32 x 32 faces and an 8 x 8 x 8 grading table.
// It sets the texture memory budget, so the test knows that figure too. Each reply waits for a
// frame with no upload left.
import { defineSketch, type Texture } from '@null3d/engine';
import { pictureUrl } from '../lib/picture';

const KTX2 = new URL('../assets/textures/budget-checker-etc1s.ktx2', import.meta.url);
/** The texture memory budget that the sketch sets, in MiB. */
const BUDGET_MIB = 384;
/** The data map's side. */
const DATA_SIDE = 1024;
/** The light map's radiance side; its direction takes the second level, half as wide. */
const LIGHT_SIDE = 64;
/** The side of each face of the cube background. */
const FACE_SIDE = 32;
/** The grading table's side. */
const LUT_SIDE = 8;

/** A blob address for some bytes, which the asset loader downloads. */
function blobUrl(bytes: Uint8Array, type: string): string {
	return URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type }));
}

/** A directional light map in the baked light format: an even gray light from straight ahead. */
function lightMapUrl(): string {
	const half = LIGHT_SIDE / 2;
	const radiance = blobUrl(
		new Uint8Array(LIGHT_SIDE * LIGHT_SIDE * 3).fill(128),
		'application/octet-stream',
	);
	const direction = new Uint8Array(half * half * 3);
	for (let k = 2; k < direction.length; k += 3) direction[k] = 127;
	const directionFile = blobUrl(direction, 'application/octet-stream');
	const metadata = {
		format: 'null3d.baked-light',
		version: 2,
		kind: 'light-map',
		width: LIGHT_SIDE,
		height: LIGHT_SIDE,
		encoding: 'rgb8',
		scale: 1,
		directionWidth: half,
		directionHeight: half,
		radianceFile: radiance,
		directionFile,
	};
	return blobUrl(new TextEncoder().encode(JSON.stringify(metadata)), 'application/json');
}

export default defineSketch(({ scene, textures, assets, quality, page }) => {
	quality.set({ governor: false, textureMemoryMiB: BUDGET_MIB });
	scene.setBackground('#000000');
	scene.setActiveCamera(scene.createPerspectiveCamera({ position: [0, 0, 4], target: [0, 0, 0] }));
	let destroyers: (() => void)[] = [];
	let reply: string | undefined;
	let made: unknown;

	const make = async () => {
		const data = textures.fromData({
			width: DATA_SIDE,
			height: DATA_SIDE,
			data: new Uint8Array(DATA_SIDE * DATA_SIDE * 4).fill(200),
			mipmaps: true,
		});
		const file = await assets.loadTexture(KTX2);
		const light = await assets.loadLightMap(lightMapUrl());
		const face = Array.from({ length: FACE_SIDE }, () => Array<string>(FACE_SIDE).fill('#6080a0'));
		const faces = await Promise.all(Array.from({ length: 6 }, () => pictureUrl(face)));
		const cube = await assets.loadCubemap(faces);
		for (const url of faces) URL.revokeObjectURL(url);
		const lut = await assets.lutFromData({
			size: LUT_SIDE,
			data: new Float32Array(LUT_SIDE ** 3 * 3).fill(0.5),
		});
		destroyers = [
			() => data.destroy(),
			() => file.destroy(),
			() => light.texture.destroy(),
			() => cube.destroy(),
			() => lut.destroy(),
		];
		const describe = (t: Texture) => ({ format: t.format, width: t.width, height: t.height });
		made = { data: describe(data), file: describe(file), light: describe(light.texture) };
		reply = 'made';
	};

	page.onMessage((name) => {
		if (name === 'make') void make();
		if (name === 'destroy') {
			for (const destroy of destroyers) destroy();
			destroyers = [];
			made = undefined;
			reply = 'destroyed';
		}
	});
	return {
		onUpdate() {
			if (reply === undefined || textures.uploads().waiting > 0) return;
			page.post(reply, made);
			reply = undefined;
		},
	};
});
