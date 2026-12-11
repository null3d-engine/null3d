// A crown of leaf cards made in code, whose levels the engine plans as group cards on the job
// workers. The crown is a ball of square cards that read a texture of two leaf pictures, which the
// sketch paints, or the arrays and leaf picture that the page sends from a model file. The sketch
// builds the levels when the page asks, reports how long they took and what they are, and then
// shows the full crown or one level alone, from the side or from above, for the page to count the
// pixels that each covers.
import {
	defineSketch,
	type Material,
	type Mesh,
	type MeshArrays,
	type MeshLevel,
} from '@null3d/engine';

/** The procedural crown's cards, each a square of {@link CARD} meters, round a ball of radius 1. */
const CARDS = 1200;
const CARD = 0.22;
/** The leaf texture's side, in texels: two leaf pictures side by side. */
const TEXTURE = 256;
/** The background color, which no leaf has, so the page can tell covered pixels. */
export const BACKGROUND = '#ff00ff';

/** A crown that the page sends: its arrays, and its leaf picture as a PNG or JPEG file. */
interface SentCrown {
	arrays: MeshArrays;
	picture: Blob;
	cutoff: number;
}

/** A random stream of its own seed, so every run makes the same crown. */
function randomStream(seed: number): () => number {
	let state = seed >>> 0;
	return () => {
		state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
		return state / 2 ** 32;
	};
}

/** A ball of square leaf cards, each facing out, turned its own way and showing one of two leaves. */
function crownArrays(): MeshArrays {
	const random = randomStream(7);
	const positions: number[] = [];
	const normals: number[] = [];
	const uvs: number[] = [];
	const indices: number[] = [];
	for (let k = 0; k < CARDS; k++) {
		let [x, y, z] = [random() * 2 - 1, random() * 2 - 1, random() * 2 - 1];
		const length = Math.hypot(x, y, z) || 1;
		[x, y, z] = [x / length, y / length, z / length];
		const r = 1 + random() * 0.15;
		const turn = random() * Math.PI * 2;
		const up = Math.abs(y) < 0.9 ? [0, 1, 0] : [1, 0, 0];
		let across = [
			(up[1] as number) * z - (up[2] as number) * y,
			(up[2] as number) * x - (up[0] as number) * z,
			(up[0] as number) * y - (up[1] as number) * x,
		];
		const size = Math.hypot(...across);
		across = across.map((v) => v / size);
		const along = [
			y * across[2]! - z * across[1]!,
			z * across[0]! - x * across[2]!,
			x * across[1]! - y * across[0]!,
		];
		const [c, s] = [Math.cos(turn), Math.sin(turn)];
		const u = across.map((v, i) => v * c + along[i]! * s);
		const v = along.map((w, i) => w * c - across[i]! * s);
		const left = k % 2 === 0 ? 0 : 0.5;
		const first = positions.length / 3;
		for (const [a, b] of [
			[-1, -1],
			[1, -1],
			[1, 1],
			[-1, 1],
		] as const) {
			const half = CARD / 2;
			positions.push(
				x * r + (u[0]! * a + v[0]! * b) * half,
				y * r + (u[1]! * a + v[1]! * b) * half,
				z * r + (u[2]! * a + v[2]! * b) * half,
			);
			normals.push(x, y, z);
			uvs.push(left + (a < 0 ? 0 : 0.5), b < 0 ? 1 : 0);
		}
		indices.push(first, first + 1, first + 2, first, first + 2, first + 3);
	}
	return {
		positions: new Float32Array(positions),
		normals: new Float32Array(normals),
		uvs: new Float32Array(uvs),
		indices: new Uint32Array(indices),
	};
}

/** Two leaf pictures side by side: a pointed leaf of two greens on clear texels, in sRGB bytes. */
function leafTexels(): Uint8Array {
	const [width, height] = [TEXTURE, TEXTURE / 2];
	const data = new Uint8Array(width * height * 4);
	for (let y = 0; y < height; y++)
		for (let x = 0; x < width; x++) {
			const [lx, ly] = [((x % height) + 0.5) / height - 0.5, (y + 0.5) / height - 0.5];
			// A leaf: an ellipse pinched toward its tips, with a darker vein down its middle.
			const inside = (lx / 0.42) ** 2 + (ly / (0.2 * (1 - Math.abs(lx) * 1.4))) ** 2 < 1;
			const vein = Math.abs(ly) < 0.015;
			const shade = x < height ? [52, 120, 40] : [80, 140, 46];
			data.set(vein ? [40, 80, 30, 255] : [...shade, inside ? 255 : 0], (y * width + x) * 4);
		}
	return data;
}

/** The farthest any vertex of `positions` lies from `centre`. */
function radiusOf(positions: ArrayLike<number>, centre: readonly number[]): number {
	let radius = 0;
	for (let i = 0; i < positions.length; i += 3)
		radius = Math.max(
			radius,
			Math.hypot(
				(positions[i] as number) - (centre[0] as number),
				(positions[i + 1] as number) - (centre[1] as number),
				(positions[i + 2] as number) - (centre[2] as number),
			),
		);
	return radius;
}

export default defineSketch(({ scene, geometry, materials, textures, page }) => {
	scene.setBackground(BACKGROUND);
	scene.createAmbientLight({ intensity: 1.2 });
	scene.createDirectionalLight({ direction: [-0.4, -1, -0.3], intensity: 1.5, castShadows: false });
	const camera = scene.createOrthographicCamera({ near: 0.1, far: 200, position: [0, 0, 20] });
	scene.setActiveCamera(camera);

	let crown: {
		arrays: MeshArrays;
		material: Material;
		full: Mesh;
		radius: number;
		centre: number[];
	};
	let shown: Mesh[] = [];
	let levels: readonly MeshLevel[] = [];
	const warnings: string[] = [];
	const warn = console.warn;
	console.warn = (...args: unknown[]) => {
		warnings.push(args.map(String).join(' '));
		warn(...args);
	};

	/** Makes the crown from `sent`, or the procedural one, and draws it whole. */
	async function makeCrown(sent?: SentCrown) {
		const arrays = sent?.arrays ?? crownArrays();
		const map = sent
			? textures.fromImageBitmap(
					await createImageBitmap(sent.picture, {
						premultiplyAlpha: 'none',
						colorSpaceConversion: 'none',
					}),
					{ colorSpace: 'srgb', mipmaps: true, wrap: 'repeat' },
				)
			: textures.fromData({
					width: TEXTURE,
					height: TEXTURE / 2,
					data: leafTexels(),
					colorSpace: 'srgb',
					mipmaps: true,
				});
		const material = materials.standard({
			name: 'leaves',
			map,
			alphaMode: 'mask',
			alphaCutoff: sent?.cutoff ?? 0.5,
			doubleSided: true,
			roughness: 0.8,
		});
		const full = scene.createMesh({
			mesh: geometry.fromArrays({ ...arrays, levels: false }),
			material,
			castShadows: false,
		});
		const positions = arrays.positions as Float32Array;
		const lo = [Infinity, Infinity, Infinity];
		const hi = [-Infinity, -Infinity, -Infinity];
		for (let i = 0; i < positions.length; i += 3)
			for (let c = 0; c < 3; c++) {
				lo[c] = Math.min(lo[c] as number, positions[i + c] as number);
				hi[c] = Math.max(hi[c] as number, positions[i + c] as number);
			}
		const centre = [0, 1, 2].map((c) => ((lo[c] as number) + (hi[c] as number)) / 2);
		crown = { arrays, material, full, radius: radiusOf(positions, centre), centre };
		shown = [full];
		view(0, 0);
	}

	/** Points the camera at the crown from heading `turn` and `rise` above, in degrees. */
	function view(turn: number, rise: number) {
		const [a, r] = [(turn * Math.PI) / 180, (rise * Math.PI) / 180];
		const { centre, radius } = crown;
		const far = radius * 4;
		camera.setPosition(
			(centre[0] as number) + Math.cos(r) * Math.sin(a) * far,
			(centre[1] as number) + Math.sin(r) * far,
			(centre[2] as number) + Math.cos(r) * Math.cos(a) * far,
		);
		camera.lookAt(centre[0] as number, centre[1] as number, centre[2] as number);
		camera.setOrthoHeight(radius * 3);
	}

	/** Builds the crown's levels from a mesh of its own, and reports them. */
	async function build() {
		const mesh = geometry.fromArrays({ ...crown.arrays, levels: false });
		warnings.length = 0;
		const start = performance.now();
		levels = await mesh.buildLevels({ cards: true, material: crown.material });
		const ms = performance.now() - start;
		page.post('levels', {
			ms,
			count: levels.length,
			grouped: levels.map(
				(level) => level.material !== undefined && level.material !== crown.material,
			),
			errors: levels.map((level) => level.error ?? 0),
			warnings: [...warnings],
		});
	}

	/** Shows the full crown, for `level` 0, or one level alone. */
	function show(level: number) {
		for (const mesh of shown) if (mesh !== crown.full) mesh.destroy();
		crown.full.setVisible(level === 0);
		shown = [crown.full];
		if (level === 0) return;
		const chosen = levels[level - 1];
		if (!chosen) throw new Error(`the crown has no level ${level}`);
		shown.push(
			scene.createMesh({
				mesh: chosen.mesh,
				material: chosen.material ?? crown.material,
				castShadows: false,
			}),
		);
	}

	page.onMessage((type, data) => {
		const answer = (work: Promise<unknown> | unknown) =>
			Promise.resolve(work)
				.then(() => page.post(`${type} done`, data))
				.catch((error: unknown) => page.post('failed', { message: String(error) }));
		if (type === 'crown') answer(makeCrown(data as SentCrown | undefined));
		else if (type === 'build') answer(build());
		else if (type === 'show') {
			const { level, turn, rise } = data as { level: number; turn: number; rise: number };
			answer(
				(() => {
					show(level);
					view(turn, rise);
				})(),
			);
		}
	});
	return {};
});
