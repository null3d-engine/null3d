// A brick wall and a paved floor whose joints get their depth from a height map alone, under a low
// sun. `surface=custom` draws them with a surface function that reads its own texture array through
// `null3d::relief`, and `surface=standard` with the standard material's parallax. `view=front`,
// `view=side` and `view=graze` turn the camera from head on to nearly along the wall. `shade=off`
// leaves the relief's own shade out, `relief=off` keeps the standard material's displacement alone,
// and `turn=on` turns the texture coordinates by a quarter.
// `stones=round` makes the stones domes with deeper joints between them, whose slopes a normal map
// gives to the standard material. `sun=low` turns the sun nearly into the plane of the wall and
// close to the floor's. `quality=` holds the quality settings that the setting-switch page starts it
// with.
import { defineSketch, type Material, type Texture } from '@null3d/engine';
import { followQuality } from '../lib/follow-quality';

const switches = new URL(import.meta.url).searchParams;
const CUSTOM = switches.get('surface') !== 'standard';
const SHADE = switches.get('shade') !== 'off';
const RELIEF = switches.get('relief') !== 'off';
const TURN = switches.get('turn') === 'on';
const ROUND = switches.get('stones') === 'round';
const LOW = switches.get('sun') === 'low';
const VIEW = switches.get('view') ?? 'side';

const TEXELS = 256;
/** One repeat of the maps in meters, and how deep the joints go. */
const REPEAT = 1.2;
const DEPTH = ROUND ? 0.1 : 0.035;

/** A repeatable number from 0 to 1 for two whole numbers. */
function hash(i: number, j: number): number {
	let h = Math.imul(i, 374761393) ^ Math.imul(j, 668265263);
	h = Math.imul(h ^ (h >>> 13), 1103515245);
	return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** The height from 0 to 1 and the tone of stones in rows, `across` by `rows` of them a repeat. */
function stones(u: number, v: number, across: number, rows: number, joint: number) {
	const row = Math.floor(v * rows);
	const along = u * across + (row % 2) * 0.5;
	const stone = Math.floor(along) % across;
	const edge = Math.min(
		(0.5 - Math.abs((along % 1) - 0.5)) / across,
		(0.5 - Math.abs(((v * rows) % 1) - 0.5)) / rows,
	);
	const top = 0.85 + 0.15 * hash(stone, row);
	const dome = Math.sin(Math.PI * (along % 1)) * Math.sin(Math.PI * ((v * rows) % 1));
	return {
		height: (ROUND ? dome : Math.min(1, Math.max(0, (edge - joint) / 0.008))) * top,
		tone: 0.7 + 0.3 * hash(row, stone + 7),
	};
}

/** Each layer's stones and their color: bricks, then paving slabs. */
const LAYERS = [
	{ across: 4, rows: 12, joint: 0.006, color: [168, 84, 60] },
	{ across: 3, rows: 4, joint: 0.009, color: [176, 168, 150] },
] as const;

/** The color of the joints' ground. */
const MORTAR = [150, 146, 138];

/** One layer's texels: the color, with the height in the alpha channel or, for `gray`, everywhere. */
function texels(layer: (typeof LAYERS)[number], gray: boolean): Uint8Array {
	const data = new Uint8Array(TEXELS * TEXELS * 4).fill(255);
	for (let y = 0; y < TEXELS; y++)
		for (let x = 0; x < TEXELS; x++) {
			const { height, tone } = stones(
				(x + 0.5) / TEXELS,
				(y + 0.5) / TEXELS,
				layer.across,
				layer.rows,
				layer.joint,
			);
			const at = (y * TEXELS + x) * 4;
			if (gray) data.fill(height * 255, at, at + 3);
			else
				data.set([...(height > 0 ? layer.color.map((c) => c * tone) : MORTAR), height * 255], at);
		}
	return data;
}

/** One layer's normal map: the slopes of its heights, which repeat across the map's edges. */
function slopes(layer: (typeof LAYERS)[number]): Uint8Array {
	const heights = texels(layer, true);
	const data = new Uint8Array(heights.length).fill(255);
	const height = (x: number, y: number) =>
		(heights[(((y + TEXELS) % TEXELS) * TEXELS + ((x + TEXELS) % TEXELS)) * 4] as number) / 255;
	const rise = (DEPTH * TEXELS) / REPEAT / 2;
	for (let y = 0; y < TEXELS; y++)
		for (let x = 0; x < TEXELS; x++) {
			const across = (height(x - 1, y) - height(x + 1, y)) * rise;
			const up = (height(x, y - 1) - height(x, y + 1)) * rise;
			const length = Math.hypot(across, up, 1);
			data.set(
				[across, up, 1].map((part) => (part / length) * 127.5 + 127.5),
				(y * TEXELS + x) * 4,
			);
		}
	return data;
}

const SURFACE = /* wgsl */ `
#import null3d::mesh::{to_sun}
#import null3d::relief::{relief_at, relief_light, relief_shadow_at, relief_shadow_start, relief_shadow_step}
#import null3d::relief::{relief_start, relief_step, relief_uv}

struct Uniforms { layer: i32, depth: f32, shade: f32 }
var stones: texture_2d_array<f32>;

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let dx = dpdx(input.uv);
    let dy = dpdy(input.uv);
    var relief = relief_start(
        input.uv, dx, dy, input.normal, input.viewDirection,
        dpdx(input.relativePosition), dpdy(input.relativePosition), material.depth,
    );
    while relief.steps > 0u {
        let height = textureSampleGrad(stones, stonesSampler, relief_at(relief), material.layer, dx, dy).a;
        relief_step(&relief, height);
    }
    var shadow = relief_shadow_start(relief, to_sun());
    while shadow.steps > 0u {
        let height = textureSampleGrad(stones, stonesSampler, relief_shadow_at(shadow), material.layer, dx, dy).a;
        relief_shadow_step(&shadow, height);
    }
    s.baseColor = textureSampleGrad(stones, stonesSampler, relief_uv(relief), material.layer, dx, dy).rgb;
    s.roughness = 0.85;
    s.sunlight = mix(1.0, relief_light(shadow), material.shade);
    return s;
}
`;

export default defineSketch((context) => {
	const { scene, geometry, materials, textures } = context;
	followQuality(context, import.meta.url);
	scene.setBackground('#8fa6bd');
	const target = [0, 0.8, 0] as const;
	const eyes = { front: [0, 1.2, 4], side: [2.6, 1.3, 2.6], graze: [3.6, 1, 0.7] } as const;
	const position = eyes[VIEW as keyof typeof eyes] ?? eyes.side;
	scene.setActiveCamera(scene.createPerspectiveCamera({ fov: 42, position, target }));
	scene.createDirectionalLight({
		direction: LOW ? [-0.98, -0.17, -0.05] : [-0.8, -0.35, -0.55],
		intensity: 3.5,
		castShadows: true,
		shadow: { distance: 20 },
	});
	scene.createAmbientLight({ color: '#b8c8e8', intensity: 0.6 });

	const tiled = {
		width: TEXELS,
		height: TEXELS,
		wrap: 'repeat',
		mipmaps: true,
		anisotropy: 8,
	} as const;
	const looks: Material[] = [];
	if (CUSTOM) {
		const sheets = LAYERS.map((layer) => texels(layer, false));
		const data = new Uint8Array(sheets.reduce((sum, sheet) => sum + sheet.length, 0));
		for (const [k, sheet] of sheets.entries()) data.set(sheet, k * sheet.length);
		const array: Texture = textures.fromData({
			...tiled,
			depth: LAYERS.length,
			data,
			colorSpace: 'srgb',
		});
		for (const layer of LAYERS.keys())
			looks.push(
				materials.shader({
					wgsl: SURFACE,
					textures: { stones: array },
					uniforms: { layer, depth: DEPTH, shade: SHADE ? 1 : 0 },
				}),
			);
	} else
		for (const layer of LAYERS)
			looks.push(
				materials.standard({
					map: textures.fromData({ ...tiled, data: texels(layer, false), colorSpace: 'srgb' }),
					displacementMap: textures.fromData({
						...tiled,
						data: texels(layer, true),
						colorSpace: 'linear',
					}),
					...(ROUND && {
						normalMap: textures.fromData({ ...tiled, data: slopes(layer), colorSpace: 'linear' }),
					}),
					displacementScale: DEPTH,
					parallax: RELIEF,
					roughness: 0.85,
				}),
			);

	/** A flat sheet with one repeat of the maps for each stretch of `REPEAT`. */
	const sheet = (width: number, height: number) => {
		const [x, y] = [width / 2, height / 2];
		const place = (u: number, v: number) => (TURN ? [-v, u] : [u, v]);
		return geometry.fromArrays({
			positions: new Float32Array([-x, -y, 0, x, -y, 0, x, y, 0, -x, y, 0]),
			normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
			uvs: new Float32Array(
				[
					[0, 0],
					[width, 0],
					[width, height],
					[0, height],
				].flatMap(([u, v]) => place((u as number) / REPEAT, (v as number) / REPEAT)),
			),
			indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
		});
	};
	const solid = { castShadows: true, receiveShadows: true };
	scene.createMesh({
		mesh: sheet(6, 2.4),
		material: looks[0] as Material,
		position: [0, 1.2, 0],
		...solid,
	});
	scene.createMesh({
		mesh: sheet(6, 5),
		material: looks[1] as Material,
		position: [0, 0, 2.5],
		rotation: [-Math.SQRT1_2, 0, 0, Math.SQRT1_2],
		...solid,
	});
	// A post whose shadow crosses the joints, which must not get darker where the two shades meet.
	scene.createMesh({
		mesh: geometry.box({ width: 0.12, height: 1.4, depth: 0.12 }),
		material: materials.standard({ color: '#d8d4cc', roughness: 0.7 }),
		position: [0.75, 0.7, 0.7],
		...solid,
	});
});
