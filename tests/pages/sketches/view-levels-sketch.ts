// A mirror that picks levels of detail in its own pixels. A row of meshes stands on a mirror floor,
// whose reflection pass takes its scale from the live `reflectionScale` setting, so the page can
// count the triangles that the mirror draws at each scale, and without the mirror. The meshes are
// bumpy grids, or crowns of leaf cards with `?case=cards`, which thin their cards. `?case=lamps`
// stands small glowing balls far away, each between one and two pixels wide in the camera's view. `?instances=` sets how many stand in the scene, 16 unless it is given.
import { defineSketch, type SketchContext } from '@null3d/engine';
import { bumpyGrid } from '../../lib/level-meshes';

const params = new URL(import.meta.url).searchParams;
const INSTANCES = Number(params.get('instances') ?? 16);

const mirrorWgsl = /* wgsl */ `
#import null3d::reflection::{reflection_uv}

var mirror: texture_2d<f32>;

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let clip = camera.viewProjection * vec4f(input.relativePosition, 1.0);
    let uv = reflection_uv(clip, vec2f(0.0));
    s.reflection = vec4f(textureSampleLevel(mirror, mirrorSampler, uv, 0.0).rgb, 1.0);
    return s;
}
`;

/** A crown of separate quads that face every way, spread evenly inside a ball. */
function crown(cards: number, radius: number, side: number) {
	const positions: number[] = [];
	const normals: number[] = [];
	const uvs: number[] = [];
	const indices: number[] = [];
	const golden = Math.PI * (3 - Math.sqrt(5));
	for (let k = 0; k < cards; k++) {
		const share = (k + 0.5) / cards;
		const y = 1 - 2 * share;
		const ring = Math.sqrt(1 - y * y);
		const reach = radius * Math.cbrt((k * 0.618034) % 1);
		const center = [ring * Math.cos(golden * k), y, ring * Math.sin(golden * k)].map(
			(v) => v * reach,
		) as [number, number, number];
		const [a, b] = [k * 2.4, k * 1.7];
		const u = [Math.cos(a), 0, Math.sin(a)] as const;
		const v = [-Math.sin(a) * Math.sin(b), Math.cos(b), Math.cos(a) * Math.sin(b)] as const;
		const n = [
			u[1] * v[2] - u[2] * v[1],
			u[2] * v[0] - u[0] * v[2],
			u[0] * v[1] - u[1] * v[0],
		] as const;
		const start = 4 * k;
		for (const [i, j] of [
			[-0.5, -0.5],
			[0.5, -0.5],
			[0.5, 0.5],
			[-0.5, 0.5],
		] as const) {
			for (let axis = 0; axis < 3; axis++)
				positions.push(
					(center[axis] as number) + side * (i * (u[axis] as number) + j * (v[axis] as number)),
				);
			normals.push(...n);
			uvs.push(i + 0.5, j + 0.5);
		}
		indices.push(start, start + 1, start + 2, start, start + 2, start + 3);
	}
	return { positions, normals, uvs, indices };
}

/** A round leaf cut out of a white square. */
function roundLeaf(textures: SketchContext['textures']) {
	const size = 16;
	const data = new Uint8Array(size * size * 4).fill(255);
	for (let y = 0; y < size; y++)
		for (let x = 0; x < size; x++) {
			const r = Math.hypot(x + 0.5 - size / 2, y + 0.5 - size / 2) / (size / 2);
			data[4 * (y * size + x) + 3] = Math.round(255 * Math.max(0, Math.min(1, (1 - r) * 3)));
		}
	return textures.fromData({ width: size, height: size, data, colorSpace: 'srgb' });
}

export default defineSketch(
	async ({ scene, geometry, materials, textures, render, quality, page, debug }) => {
		// Every build then counts the triangles of the draws that the GPU culls.
		debug.frameStats();
		scene.setBackground('#202830');
		scene.createAmbientLight({ intensity: 1 });
		scene.setActiveCamera(
			scene.createPerspectiveCamera({ fov: 50, position: [0, 3, 12], target: [0, 0.5, -10] }),
		);
		const cards = params.get('case') === 'cards';
		const lamps = params.get('case') === 'lamps';
		// A fine threshold spreads the grids over many levels at these distances.
		await quality.set({ lodThreshold: cards || lamps ? 1 : 0.25 });
		const mesh = lamps
			? geometry.sphere({ radius: 0.1 })
			: geometry.fromArrays(
					cards ? { ...crown(900, 0.5, 0.3), levels: { cards: true } } : bumpyGrid(128),
				);
		const material = cards
			? materials.standard({
					map: roundLeaf(textures),
					color: '#8fa86a',
					alphaMode: 'mask',
					alphaCutoff: 0.5,
					alphaToCoverage: false,
				})
			: lamps
				? materials.unlit({ color: '#ffd080' })
				: materials.standard({ color: '#8fa86a', roughness: 0.9 });
		for (let k = 0; k < INSTANCES; k++)
			scene.createMesh({
				mesh,
				material,
				position: [((k % 4) - 1.5) * 4, 1, (lamps ? -34 : 0) - (lamps ? 1 : 5) * Math.floor(k / 4)],
				...(!lamps && { scale: [3, 3, 3] }),
			});
		const reflection = render.addPass({
			kind: 'reflection',
			writes: 'floor',
			plane: { point: [0, 0, 0] },
		});
		scene.createMesh({
			mesh: geometry.plane({ width: 200, height: 200 }),
			material: materials.shader({
				wgsl: mirrorWgsl,
				textures: { mirror: textures.fromPass(reflection) },
			}),
			rotation: [-Math.SQRT1_2, 0, 0, Math.SQRT1_2],
		});
		mesh.buildLevels().then(
			(levels) => page.post('ready', levels.length),
			(error: unknown) => page.post('failed', String(error)),
		);
		page.onMessage(async (type, data) => {
			if (type !== 'scale') return;
			const scale = data as 0 | 0.25 | 0.5 | 1;
			render.setPassEnabled(reflection, scale > 0);
			if (scale !== 0) await quality.set({ reflectionScale: scale });
			await scene.warmUp();
			page.post('moved', data);
		});
		return {};
	},
);
