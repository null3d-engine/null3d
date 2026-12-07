// The baked-light regression fixture: one light map, written in code, that holds each fault a venue
// can bake. Its four bands lie side by side on one quad that faces the camera. The first band is
// lit, with its direction along the quad's normal. The second is lit, with a direction that points
// into the surface: exactly against the normal in its top half, as a direction worked out from
// lights above leaves an underside, and 150 degrees from it in its bottom half. A block of
// zero-length directions sits inside the top half, so the GPU's filter blends a zero texel with an
// opposite one along its edges. The third band is lit along the normal, with a block of zero-length
// directions. The fourth holds a block of zero radiance. The map loads without padding, so the
// shader reads each fault as the file holds it.
//
// The map quad draws two pixels for each radiance texel, four for each direction texel, from a
// pixel's edge. The filter then blends an edge of the zero block with its opposite neighbour at
// exactly one eighth, where a direction that leans before its mirror cancels to zero.
//
// Under the map quad, four quads read the first band's light: a metal, a metal that takes no
// diffuse light from around it, a matte surface that takes none, and a matte surface with the
// default. The scene has no environment and no direct light, so the map alone lights the first
// frames. The page swaps the map quad between the plain map and the map with its direction, in the
// file's 8-bit encoding and in a half-float copy. Then it adds a reflection probe over a glowing
// panel behind the camera and gives the metals the light around them, and takes it away again.
// Last, it sets a light probe grid of even white light, which draws every lit surface through the
// grid's own shader builds, and swaps the map quad again.
import { defineSketch, type LightMapData, LightProbeGridData, type Material } from '@null3d/engine';
import { lightMapUrl } from '../lib/light-map-files';

/** The radiance's texels across and down. The direction level is half of each. */
const WIDTH = 128;
const HEIGHT = 64;
/** The direction level's texels across each band. */
const BAND = WIDTH / 8;
/** The lit radiance, one sRGB byte for every channel. */
const LIT = 160;
/** The block of zero radiance in the fourth band: its first column and row, and its side. */
const ZERO_RADIANCE = [100, 20, 24] as const;
/** The blocks of zero-length directions, at the direction level: in the second band and the third. */
const ZERO_OPPOSED = [24, 4, 6] as const;
const ZERO_DIRECTION = [34, 10, 12] as const;
/** The map quad's corners in the world: 256 by 128 pixels of a 600-pixel-tall canvas. */
const MAP_QUAD = [-0.64, 0.76, 0.64, 1.4] as const;

/** Whether the texel at column `x` and row `y` lies in a square block of first texel and side. */
function inBlock(x: number, y: number, [first, top, side]: readonly [number, number, number]) {
	return x >= first && x < first + side && y >= top && y < top + side;
}

/** The radiance as three sRGB bytes a texel: lit everywhere but the zero block. */
function radianceBytes(): Uint8Array {
	const bytes = new Uint8Array(WIDTH * HEIGHT * 3);
	for (let y = 0; y < HEIGHT; y++)
		for (let x = 0; x < WIDTH; x++)
			if (!inBlock(x, y, ZERO_RADIANCE))
				bytes.fill(LIT, (y * WIDTH + x) * 3, (y * WIDTH + x + 1) * 3);
	return bytes;
}

/** The direction at the direction level, as three signed bytes of 127 a texel. */
function directionBytes(): Uint8Array {
	const [width, height] = [WIDTH / 2, HEIGHT / 2];
	const bytes = new Int8Array(width * height * 3);
	for (let y = 0; y < height; y++)
		for (let x = 0; x < width; x++) {
			let axes = [0, 0, 127];
			if (x >= BAND && x < 2 * BAND)
				axes = y < height / 2 ? [0, 0, -127] : [Math.round(0.5 * 127), 0, -110];
			if (inBlock(x, y, ZERO_OPPOSED) || inBlock(x, y, ZERO_DIRECTION)) axes = [0, 0, 0];
			bytes.set(axes, (y * width + x) * 3);
		}
	return new Uint8Array(bytes.buffer);
}

/** The half float closest to `value`, for a value of 0 to 1 that needs no subnormal. */
function toHalf(value: number): number {
	if (value === 0) return 0;
	const exponent = Math.floor(Math.log2(value));
	let mantissa = Math.round((value / 2 ** exponent - 1) * 1024);
	let biased = exponent + 15;
	if (mantissa === 1024) {
		mantissa = 0;
		biased++;
	}
	return (biased << 10) | mantissa;
}

/** The radiance as linear half floats, four a texel: the same light as the 8-bit payload. */
function halfBytes(source: Uint8Array): Uint8Array {
	const linear = (byte: number) => {
		const c = byte / 255;
		return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
	};
	const halves = new Uint16Array(WIDTH * HEIGHT * 4);
	for (let from = 0, at = 0; at < halves.length; at += 4, from += 3) {
		for (let c = 0; c < 3; c++) halves[at + c] = toHalf(linear(source[from + c] as number));
		halves[at + 3] = toHalf(1);
	}
	return new Uint8Array(halves.buffer);
}

/** A quad in the plane z = 0 that faces the camera, between two corners, and its map coordinates. */
function quad(x0: number, y0: number, x1: number, y1: number, uv: readonly number[]) {
	const [u0, v0, u1, v1] = uv as [number, number, number, number];
	return {
		positions: new Float32Array([x0, y0, 0, x1, y0, 0, x0, y1, 0, x1, y1, 0]),
		normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
		uvs: new Float32Array([u0, v1, u1, v1, u0, v0, u1, v0]),
		indices: new Uint16Array([0, 1, 3, 0, 3, 2]),
	};
}

/** The texels of a loaded direction whose three axes are zero. */
function zeroDirections(map: LightMapData): number {
	const direction = map.direction ?? new Int8Array(0);
	let zero = 0;
	for (let at = 0; at < direction.length; at += 3)
		if (direction[at] === 0 && direction[at + 1] === 0 && direction[at + 2] === 0) zero++;
	return zero;
}

/** A grid of two probes along each axis around the scene, each with even light of `level`. */
function evenGrid(level: number): LightProbeGridData {
	const probes = 8;
	const baked = new Float32Array(probes * 12);
	for (let probe = 0; probe < probes; probe++) baked.fill(level, probe * 12, probe * 12 + 3);
	return new LightProbeGridData(
		new Float32Array([-3, -2, -1]),
		new Float32Array([6, 4, 2]),
		[2, 2, 2],
		baked,
		new Float32Array(probes).fill(1),
		new Float32Array(probes),
	);
}

export default defineSketch(async (context) => {
	const { scene, materials, geometry, assets, quality, post, page, textures } = context;
	// The light map alone lights the surfaces, and the canvas shows its linear light in sRGB.
	quality.set({ governor: false, bounceRays: 0 });
	post.set({ toneMapping: 'none', exposure: 1 });
	scene.setBackground('#000000');
	scene.setActiveCamera(
		scene.createOrthographicCamera({
			height: 3,
			near: 0.1,
			far: 20,
			position: [0, 0, 5],
			target: [0, 0, 0],
		}),
	);
	const radiance = radianceBytes();
	const direction = directionBytes();
	const unpadded = { padding: 0 };
	const maps: Record<string, LightMapData> = {
		rgb8: await assets.loadLightMap(
			lightMapUrl({ width: WIDTH, height: HEIGHT, radiance, direction }),
			unpadded,
		),
		half: await assets.loadLightMap(
			lightMapUrl({
				width: WIDTH,
				height: HEIGHT,
				encoding: 'rgba16float',
				radiance: halfBytes(radiance),
				direction,
			}),
			unpadded,
		),
	};
	const matte = { color: '#ffffff', roughness: 1, metalness: 0 } as const;
	const byMessage: Record<string, Material> = {};
	for (const [encoding, map] of Object.entries(maps)) {
		byMessage[`plain:${encoding}`] = materials.standard({ ...matte, lightMap: map.texture });
		byMessage[`directional:${encoding}`] = materials.standard({
			...matte,
			lightMap: map.texture,
			lightMapDirection: map.directionTexture,
		});
	}
	const surface = scene.createMesh({
		mesh: geometry.fromArrays(quad(...MAP_QUAD, [0, 0, 1, 1])),
		material: byMessage['plain:rgb8'] as Material,
	});
	// The four quads under it read the inside of the first band.
	const firstBand = [0.03, 0.1, 0.22, 0.9];
	const lightMap = maps.rgb8?.texture;
	const shiny = { color: '#ffffff', metalness: 1, roughness: 0.25, lightMap, envIntensity: 0 };
	const metals = [
		materials.standard(shiny),
		materials.standard({ ...shiny, environmentDiffuse: false }),
	];
	const kept = materials.standard({ ...matte, lightMap, environmentDiffuse: false });
	const doubled = materials.standard({ ...matte, lightMap });
	for (const [x, material] of [
		[-1.9, metals[0]],
		[-0.95, metals[1]],
		[0, kept],
		[0.95, doubled],
	] as const)
		scene.createMesh({
			mesh: geometry.fromArrays(quad(x, -1.4, x + 0.8, -0.4, firstBand)),
			material: material as Material,
		});
	// A glowing panel behind the camera, which only the probe's captures see.
	scene.createMesh({
		mesh: geometry.box({ width: 12, height: 12, depth: 0.2 }),
		material: materials.standard({ color: '#000000', emissive: '#ffffff', emissiveIntensity: 1 }),
		position: [0, 0, 8],
	});

	page.post('ready', {
		width: maps.rgb8?.width,
		height: maps.rgb8?.height,
		formats: Object.values(maps).map((map) => map.texture.format),
		zeroDirections: Object.values(maps).map(zeroDirections),
	});
	page.onMessage((message) => {
		if (message === 'probe') {
			scene.createReflectionProbe({
				box: { min: [-3, -2, -1], max: [3, 2, 9] },
				position: [0, 0, 3],
				blend: 0,
			});
			for (const metal of metals) metal.set({ envIntensity: 1 });
		} else if (message === 'metal-off') {
			for (const metal of metals) metal.set({ envIntensity: 0 });
		} else if (message === 'grid') {
			const grid = evenGrid(1);
			scene.setLightProbeGrid({
				texture: grid.toTexture(textures),
				origin: grid.origin,
				spacing: grid.spacing,
				counts: grid.counts,
			});
		} else {
			const material = typeof message === 'string' ? byMessage[message] : undefined;
			if (!material) return;
			surface.setMaterial(material);
		}
		void scene.warmUp().then(() => page.post('settled', message));
	});
});
