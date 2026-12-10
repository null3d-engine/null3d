// The baked-light regression fixture: one light map, written in code, that holds each fault a venue
// can bake. Its four bands lie side by side on one quad that faces the camera. The first band is
// lit, with its direction along the quad's normal in its top half and 30 degrees from it in its
// bottom half. The second is lit, with a direction that points into the surface: exactly against
// the normal in its top half, as a direction worked out from lights above leaves an underside, and
// 150 degrees from it in its bottom half, the mirror image of the first band's. A block of
// zero-length directions sits inside the top half, so the GPU's filter blends a zero texel with an
// opposite one along its edges. The third band is lit along the normal, with a block of zero-length
// directions. The fourth holds a block of zero radiance and a block a few sRGB steps above it. The
// map loads without padding, so the shader reads each fault as the file holds it. The half-float
// copy also holds a block of small negative radiance, which an 8-bit map cannot hold: the least
// radiance leaves it alone at 0 and lifts it to a floor above 0. Materials of the same map with a
// least radiance show how the option lifts the two dark blocks, at creation on the map's own file
// scale and with `set` and `setUniform`, and through a map of another bake's scale and its
// half-float copy.
//
// The regression page draws the map quad at two pixels for each radiance texel, four for each
// direction texel, from a pixel's edge, so the filter blends an edge of the zero block with its
// opposite neighbour at exactly one eighth, where a direction that leans before its mirror cancels
// to zero. The probe page draws one pixel for each radiance texel and reads texel centres, so a
// probed pixel holds its texel's own value.
//
// Two relief quads under the map quad show the middle of its first two bands with their direction,
// one in each encoding, under a normal map that tilts the surface 45 degrees across the bands. Their
// coordinates change at one rate along both axes, so the tangent frame keeps the whole tilt. There the
// direction's weight differs from 1, so each half of the second band must draw as the first band's
// half beside it, the mirror image of its direction: an exact opposite as the normal, and the
// 150-degree direction as the 30-degree one, which a guard that took the normal would draw darker.
// A third relief quad carries a floor above the band's light with the direction: the weight shades
// the lifted light, which a floor after the weight would draw flat.
//
// Under the relief quads, four quads read the first band's light: a metal, a metal that takes no
// diffuse light from around it, a matte surface that takes none, and a matte surface with the
// default. The scene has no environment and no direct light, so the map alone lights the first
// frames. The page swaps the map quad between the plain map and the map with its direction, in the
// file's 8-bit encoding and in a half-float copy. Then it adds a reflection probe over a glowing
// panel behind the camera and gives the metals the light around them, and takes it away again.
// Last, it sets a light probe grid of even white light, which draws every lit surface through the
// grid's own shader builds, and swaps the map quad again.
import { defineSketch, type LightMapData, LightProbeGridData, type Material } from '@null3d/engine';
import { halfRadiance, lightMapUrl, withHalfBlock } from '../lib/light-map-files';

/** The radiance's texels across and down. The direction level is half of each. */
const WIDTH = 128;
const HEIGHT = 64;
/** The direction level's texels across each band. */
const BAND = WIDTH / 8;
/** The lit radiance, one sRGB byte for every channel. */
const LIT = 160;
/** The block of zero radiance in the fourth band: its first column and row, and its side. */
const ZERO_RADIANCE = [100, 20, 24] as const;
/** A block of near-black radiance in the fourth band, below the zero block, and its sRGB byte. */
const NEAR_BLACK = [96, 44, 12] as const;
const NEAR_BLACK_BYTE = 2;
/** A block that only the half-float map holds, with a radiance slightly below zero, and its side. */
const NEGATIVE = [112, 52, 4] as const;
const NEGATIVE_RADIANCE = -0.02;
/** The least radiance that the floored materials draw, in the file's decoded light. */
const FLOOR = 0.05;
/**
 * The floor of the material over the relief, in the file's decoded light. It is above the lit
 * band's light, so the floor lifts every texel and the direction's weight shades the lifted light.
 */
const ORDER_FLOOR = 0.5;
/** The left edge of the relief quad whose material carries the floor and the direction. */
const ORDER_RELIEF = 1.36;
/** The blocks of zero-length directions, at the direction level: in the second band and the third. */
const ZERO_OPPOSED = [24, 4, 6] as const;
const ZERO_DIRECTION = [34, 10, 12] as const;
/**
 * The map quad's corners in the world; the view frames its radiance texels at one or two pixels.
 */
const MAP_QUAD = [-0.64, 0.76, 0.64, 1.4] as const;
/** The relief quads' left edges, one for each encoding, and their bottom and top. */
const RELIEF = { rgb8: -1.28, half: 0.64, y0: -0.24, y1: 0.4 } as const;
/** A tangent-space normal turned 45 degrees across the bands, as linear bytes. */
const TILTED_NORMAL = [218, 128, 218, 255] as const;

/** Whether the texel at column `x` and row `y` lies in a square block of first texel and side. */
function inBlock(x: number, y: number, [first, top, side]: readonly [number, number, number]) {
	return x >= first && x < first + side && y >= top && y < top + side;
}

/** The radiance as three sRGB bytes a texel: lit everywhere but the two dark blocks. */
function radianceBytes(): Uint8Array {
	const bytes = new Uint8Array(WIDTH * HEIGHT * 3);
	for (let y = 0; y < HEIGHT; y++)
		for (let x = 0; x < WIDTH; x++) {
			const at = (y * WIDTH + x) * 3;
			if (inBlock(x, y, ZERO_RADIANCE)) continue;
			const byte = inBlock(x, y, NEAR_BLACK) ? NEAR_BLACK_BYTE : LIT;
			bytes.fill(byte, at, at + 3);
		}
	return bytes;
}

/** The across-the-bands axis of a direction 30 or 150 degrees from the normal, in signed bytes. */
const ACROSS = Math.round(0.5 * 127);

/** The direction at the direction level, as three signed bytes of 127 a texel. */
function directionBytes(): Uint8Array {
	const [width, height] = [WIDTH / 2, HEIGHT / 2];
	const bytes = new Int8Array(width * height * 3);
	for (let y = 0; y < height; y++)
		for (let x = 0; x < width; x++) {
			const top = y < height / 2;
			let axes = [0, 0, 127];
			if (x < BAND && !top) axes = [ACROSS, 0, 110];
			if (x >= BAND && x < 2 * BAND) axes = top ? [0, 0, -127] : [ACROSS, 0, -110];
			if (inBlock(x, y, ZERO_OPPOSED) || inBlock(x, y, ZERO_DIRECTION)) axes = [0, 0, 0];
			bytes.set(axes, (y * width + x) * 3);
		}
	return new Uint8Array(bytes.buffer);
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

export default defineSketch(
	async (context) => {
		const { scene, materials, geometry, assets, quality, post, page, textures, debug } = context;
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
					radiance: halfRadiance(radiance),
					direction,
				}),
				unpadded,
			),
		};
		const matte = { color: '#ffffff', roughness: 1, metalness: 0 } as const;
		// A copy of the 8-bit map at another bake's scale, and its half-float copy at the same light,
		// so the same least radiance draws the same light on three routes.
		const scaled = await assets.loadLightMap(
			lightMapUrl({ width: WIDTH, height: HEIGHT, scale: 4, radiance, direction }),
			unpadded,
		);
		const scaledHalf = await assets.loadLightMap(
			lightMapUrl({
				width: WIDTH,
				height: HEIGHT,
				encoding: 'rgba16float',
				radiance: halfRadiance(radiance, 4),
				direction,
			}),
			unpadded,
		);
		// A copy of the 8-bit map at scale 0: it draws no light, so the frame applies no floor.
		const zeroScale = await assets.loadLightMap(
			lightMapUrl({ width: WIDTH, height: HEIGHT, scale: 0, radiance, direction }),
			unpadded,
		);
		// A half-float map whose lit band carries a block of small negative radiance, which an 8-bit
		// map cannot hold. The least radiance leaves a negative texel alone until a floor is above 0.
		const negative = await assets.loadLightMap(
			lightMapUrl({
				width: WIDTH,
				height: HEIGHT,
				encoding: 'rgba16float',
				radiance: withHalfBlock(halfRadiance(radiance), WIDTH, NEGATIVE, [
					NEGATIVE_RADIANCE,
					NEGATIVE_RADIANCE,
					NEGATIVE_RADIANCE,
				]),
				direction,
			}),
			unpadded,
		);
		const byMessage: Record<string, Material> = {};
		for (const [encoding, map] of Object.entries(maps)) {
			byMessage[`plain:${encoding}`] = materials.standard({ ...matte, lightMap: map.texture });
			byMessage[`directional:${encoding}`] = materials.standard({
				...matte,
				lightMap: map.texture,
				lightMapDirection: map.directionTexture,
			});
		}
		// The least radiance, on the routes that a sketch can give it: at creation, with `set` and
		// with `setUniform`, and through a map of another scale in both encodings.
		const floorCreate = materials.standard({
			...matte,
			lightMap: maps.rgb8?.texture,
			lightMapMinRadiance: FLOOR,
		});
		const floorSet = materials.standard({ ...matte, lightMap: maps.rgb8?.texture });
		floorSet.set({ lightMapMinRadiance: FLOOR });
		const floorUniform = materials.standard({ ...matte, lightMap: maps.rgb8?.texture });
		floorUniform.setUniform('lightMapMinRadiance', FLOOR);
		byMessage['floor:create'] = floorCreate;
		byMessage['floor:set'] = floorSet;
		byMessage['floor:uniform'] = floorUniform;
		// The venue's shape: the create option, the two switches that its baked materials set, and
		// the later `setUniform` that its workaround calls.
		const floorVenue = materials.standard({
			...matte,
			lightMap: maps.rgb8?.texture,
			lightMapMinRadiance: FLOOR,
			probeReflections: false,
			envIntensity: 0,
		});
		floorVenue.setUniform('lightMapMinRadiance', FLOOR);
		byMessage['floor:venue'] = floorVenue;
		byMessage['floor:scale4'] = materials.standard({
			...matte,
			lightMap: scaled.texture,
			lightMapMinRadiance: FLOOR,
		});
		byMessage['floor:half4'] = materials.standard({
			...matte,
			lightMap: scaledHalf.texture,
			lightMapMinRadiance: FLOOR,
		});
		// A floor below the black threshold still draws black, and a file at scale 0 holds no floor.
		byMessage['floor:below-black'] = materials.standard({
			...matte,
			lightMap: maps.rgb8?.texture,
			lightMapMinRadiance: 0.001,
		});
		byMessage['floor:zero-scale'] = materials.standard({
			...matte,
			lightMap: zeroScale.texture,
			lightMapMinRadiance: FLOOR,
		});
		// The negative block without the option draws as it does without a least radiance, and with it
		// draws the floor, which is the test that a "no floor" is not a clamp at 0.
		byMessage['negative:plain'] = materials.standard({
			...matte,
			lightMap: negative.texture,
		});
		byMessage['negative:floor'] = materials.standard({
			...matte,
			lightMap: negative.texture,
			lightMapMinRadiance: FLOOR,
		});
		const surface = scene.createMesh({
			mesh: geometry.fromArrays(quad(...MAP_QUAD, [0, 0, 1, 1])),
			material: byMessage['plain:rgb8'] as Material,
		});
		// The relief quads, in the free space under the map quad.
		const normalMap = textures.fromData({
			width: 4,
			height: 4,
			colorSpace: 'linear',
			data: new Uint8Array(4 * 4 * 4).map((_, at) => TILTED_NORMAL[at % 4] as number),
		});
		for (const [encoding, map] of Object.entries(maps)) {
			const left = RELIEF[encoding as 'rgb8' | 'half'];
			scene.createMesh({
				mesh: geometry.fromArrays(
					quad(left, RELIEF.y0, left + 0.64, RELIEF.y1, [0, 0.25, 0.5, 0.75]),
				),
				material: materials.standard({
					...matte,
					lightMap: map.texture,
					lightMapDirection: map.directionTexture,
					normalMap,
				}),
			});
		}
		// A floored material with the direction over the same relief. The floor is above the band's
		// light, so the floor lifts every texel and the direction's weight shades the lifted light: a
		// floor that came after the weight would draw the floor flat.
		scene.createMesh({
			mesh: geometry.fromArrays(
				quad(ORDER_RELIEF, RELIEF.y0, ORDER_RELIEF + 0.64, RELIEF.y1, [0, 0.25, 0.5, 0.75]),
			),
			material: materials.standard({
				...matte,
				lightMap: maps.rgb8?.texture,
				lightMapDirection: maps.rgb8?.directionTexture,
				normalMap,
				lightMapMinRadiance: ORDER_FLOOR,
			}),
		});
		// The four quads under them read the inside of the first band.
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
			warnings: Object.values(maps).map((map) =>
				map.warnings.map(({ code, message }) => ({ code, message })),
			),
		});
		page.onMessage((message, data) => {
			if (message === 'pixel-probe') {
				// The page asks what the frame gives at a point, before it changes the scene's light.
				const { x, y } = data as { x: number; y: number };
				void debug.probePixel(x, y).then(
					(probe) => page.post('probed', probe),
					(error) => page.post('probe-failed', String(error)),
				);
				return;
			}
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
	},
	// The metals draw black until the page gives them the light around them, as the test expects, so
	// the scene's lighting check is off.
	{ lightingCheck: 'off' },
);
