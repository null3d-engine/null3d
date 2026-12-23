import { defineSketch, type SketchContext } from '@null3d/engine';
import { terrainMaps } from '@null3d/terrain';
const q = new URL(import.meta.url).searchParams;
const ISLAND = q.get('scene') === 'island', BLEND = q.get('blend') ?? 'own', LOW = q.get('sun') === 'low', FAR = q.get('view') === 'far';
const HALF = 12;
const common = /* wgsl */ `
var tiles: texture_2d_array<f32>;
var detail: texture_2d_array<f32>;
struct Skin { color: vec3f, height: f32, bump: vec2f, rough: f32, occlusion: f32 }
fn ground_skin(at: vec2f, dx: vec2f, dy: vec2f, tint: vec3f) -> Skin {
    let k = 1.0 / material.tile;
    let c = textureSampleGrad(tiles, tilesSampler, at * k, 0, dx * k, dy * k);
    let d = textureSampleGrad(detail, detailSampler, at * k, 0, dx * k, dy * k);
    let c2 = textureSampleGrad(tiles, tilesSampler, at * k * 0.8, 1, dx * k * 0.8, dy * k * 0.8);
    let d2 = textureSampleGrad(detail, detailSampler, at * k * 0.8, 1, dx * k * 0.8, dy * k * 0.8);
    let bare = smoothstep(0.42, 0.62, fbm3(vec3f(at.x, 0.0, at.y) * 0.7, 3) * 0.6 + 0.3 + 0.35 * (c2.a - c.a));
    return Skin(tint * mix(c.rgb / material.mean0, c2.rgb / material.mean1 * vec3f(1.0, 0.72, 0.6), bare), mix(c.a, c2.a, bare), mix(d.xy, d2.xy, bare) * 2.0 - 1.0, mix(d.z, d2.z, bare), mix(d.w, d2.w, bare));
}
`;
const uniforms = 'mean0: vec3f, tile: f32, mean1: vec3f, height: f32, mean2: vec3f, objectTile: f32, area: vec4f, edge: f32, mode: f32, amp: f32, moss: f32';
const groundWgsl = /* wgsl */ `
#import null3d::noise::{fbm3}
struct Uniforms { ${uniforms} }
${common}
fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let p = input.worldPosition;
    let g = ground_skin(p.xz, dpdx(p.xz), dpdy(p.xz), s.baseColor);
    s.baseColor = g.color; s.roughness = g.rough; s.occlusion = g.occlusion;
    s.normal = normalize(input.normal + vec3f(g.bump.x, 0.0, g.bump.y)); s.diffuseNormal = s.normal; s.ambientNormal = s.normal;
    return s;
}`;
const objectWgsl = /* wgsl */ `
#import null3d::noise::{fbm3, value3}
struct Uniforms { ${uniforms} }
${common}
var tintMap: texture_2d<f32>;
var heightMap: texture_2d<f32>;
fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let p = input.worldPosition;
    let n = normalize(input.normal);
    let dx = dpdx(p); let dy = dpdy(p);
    var axes = pow(abs(n), vec3f(6.0)); axes /= axes.x + axes.y + axes.z;
    let r = 1.0 / material.objectTile;
    let cx = textureSampleGrad(tiles, tilesSampler, p.zy * r, i32(material.moss), dx.zy * r, dy.zy * r);
    let cy = textureSampleGrad(tiles, tilesSampler, p.xz * r, i32(material.moss), dx.xz * r, dy.xz * r);
    let cz = textureSampleGrad(tiles, tilesSampler, p.xy * r, i32(material.moss), dx.xy * r, dy.xy * r);
    let ex = textureSampleGrad(detail, detailSampler, p.zy * r, i32(material.moss), dx.zy * r, dy.zy * r);
    let ey = textureSampleGrad(detail, detailSampler, p.xz * r, i32(material.moss), dx.xz * r, dy.xz * r);
    let ez = textureSampleGrad(detail, detailSampler, p.xy * r, i32(material.moss), dx.xy * r, dy.xy * r);
    let c = cx * axes.x + cy * axes.y + cz * axes.z;
    let d = ex * axes.x + ey * axes.y + ez * axes.z;
    let bump = vec3f(0.0, ex.y * 2.0 - 1.0, ex.x * 2.0 - 1.0) * axes.x + vec3f(ey.x * 2.0 - 1.0, 0.0, ey.y * 2.0 - 1.0) * axes.y + vec3f(ez.xy * 2.0 - 1.0, 0.0) * axes.z;
    var color = s.baseColor * c.rgb / material.mean2;
    var normal = normalize(n + bump - n * dot(bump, n));
    var rough = d.z; var occ = d.w;
    if (material.mode > 0.0) {
        let uv = (p.xz - material.area.xy) / material.area.zw;
        let held = textureSampleLevel(heightMap, heightMapSampler, uv, 0.0);
        let rise = p.y - held.x;
        let gn = normalize(vec3f(held.y, 1.0, held.z));
        let reach = material.height * mix(0.55, 1.0, smoothstep(-0.2, 0.7, n.y)) * (0.45 + 1.1 * value3(p * 1.7));
        if (rise < reach * 1.3) {
            // The ground goes on under the object: the way up its side counts as way along the ground.
            let fold = n.xz / max(1.0 + n.y, 0.6);
            let up = max(rise, 0.0);
            let at = p.xz - fold * up;
            let ax = dx.xz - fold * dx.y; let ay = dy.xz - fold * dy.y;
            let tint = textureSampleGrad(tintMap, tintMapSampler, (at - material.area.xy) / material.area.zw, ax / material.area.zw, ay / material.area.zw).rgb;
            var g = Skin(tint, 0.5, vec2f(0.0), 0.92, 1.0);
            if (material.mode > 1.5) { g = ground_skin(at, ax, ay, tint); }
            let v = 1.0 - 2.0 * rise / reach;
            let lead = v * (1.0 + material.amp) + material.amp * (g.height - c.a);
            let share = smoothstep(-material.edge, material.edge, lead);
            // Near the contact the light turns toward the ground's, so no hard crease shows.
            let near = 1.0 - smoothstep(0.0, reach * 0.6, up);
            let base = normalize(mix(n, gn, 0.75 * near));
            let across = vec3f(g.bump.x, 0.0, g.bump.y);
            let lift = across - base * dot(across, base);
            color = mix(color, g.color, share);
            normal = normalize(mix(normal, normalize(base + lift), share));
            rough = mix(rough, g.rough, share);
            occ = mix(occ, g.occlusion, share);
        }
    }
    s.baseColor = color; s.roughness = rough; s.occlusion = occ;
    s.normal = normal; s.diffuseNormal = normal; s.ambientNormal = normal;
    return s;
}`;
const wave = (x: number, z: number) => ISLAND ? 0.12 * Math.sin(x * 0.5 + 1) * Math.cos(z * 0.6) : 0.28 * Math.sin(x * 0.55) * Math.cos(z * 0.5 + 0.6) + 0.06 * Math.sin(x * 1.9 + z * 1.3);
const hash = (i: number, j: number, k: number) => { const s = Math.sin(i * 127.1 + j * 311.7 + k * 74.7) * 43758.5453; return s - Math.floor(s); };
function noise(x: number, y: number, z: number) {
	const f = [x, y, z].map(Math.floor) as [number, number, number]; const t = [x - f[0], y - f[1], z - f[2]].map((v) => v * v * (3 - 2 * v)) as [number, number, number];
	let sum = 0;
	for (let c = 0; c < 8; c++) { const o = [c & 1, (c >> 1) & 1, c >> 2] as const; sum += hash(f[0] + o[0], f[1] + o[1], f[2] + o[2]) * (o[0] ? t[0] : 1 - t[0]) * (o[1] ? t[1] : 1 - t[1]) * (o[2] ? t[2] : 1 - t[2]); }
	return sum;
}
/** A grid mesh over u, v from 0 to 1, with normals from its own slopes. */
function grid(cols: number, rows: number, at: (u: number, v: number) => [number, number, number], color?: (p: [number, number, number]) => [number, number, number]) {
	const positions: number[] = [], normals: number[] = [], colors: number[] = [], indices: number[] = [];
	for (let j = 0; j <= rows; j++) for (let i = 0; i <= cols; i++) {
		const u = i / cols, v = j / rows, e = 1e-3, p = at(u, v), a = at(u + e, v), b = at(u - e, v), c = at(u, v + e), d = at(u, v - e);
		const x = [a[0] - b[0], a[1] - b[1], a[2] - b[2]] as const, y = [c[0] - d[0], c[1] - d[1], c[2] - d[2]] as const;
		const n = [y[1] * x[2] - y[2] * x[1], y[2] * x[0] - y[0] * x[2], y[0] * x[1] - y[1] * x[0]] as const, l = Math.hypot(...n) || 1;
		positions.push(...p); normals.push(n[0] / l, n[1] / l, n[2] / l);
		if (color) colors.push(...color(p), 1);
		if (i < cols && j < rows) { const k = j * (cols + 1) + i; indices.push(k, k + cols + 1, k + 1, k + 1, k + cols + 1, k + cols + 2); }
	}
	return { positions, normals, indices, ...(color ? { colors } : {}) };
}
const rockAt = (seed: number, size: number, cx: number, cz: number, sink: number) => (u: number, v: number): [number, number, number] => {
	const a = u * Math.PI * 2, b = Math.min(Math.max(v, 0.00002), 0.99998) * Math.PI, s = Math.sin(b), d = [Math.cos(a) * s, Math.cos(b), Math.sin(a) * s] as const;
	let r = 1;
	for (let k = 0; k < 9; k++) { const w = [hash(k, seed, 1) * 2 - 1, hash(k, seed, 2) * 1.6 - 0.5, hash(k, seed, 3) * 2 - 1], l = Math.hypot(...(w as [number, number, number])), dot = (d[0] * w[0]! + d[1] * w[1]! + d[2] * w[2]!) / l; if (dot > 0.05) r = Math.min(r, (0.72 + 0.16 * hash(k, seed, 4)) / dot); }
	r *= 0.95 + 0.12 * noise(d[0] * 3 + seed, d[1] * 3, d[2] * 3);
	const y = wave(cx, cz);
	return [cx + d[0] * r * size, y + size * (0.62 * d[1] * r * 1.1 - sink + 0.42), cz + d[2] * r * size * 0.85];
};
export default defineSketch(async (ctx: SketchContext) => {
	const { scene, geometry, materials, assets, textures } = ctx;
	const at = LOW ? [0.82, -0.26, -0.5] : [0.45, -0.8, -0.4];
	scene.setBackground(LOW ? '#d9b48f' : '#a9c1d6');
	scene.createDirectionalLight({ direction: at as never, color: LOW ? '#ffc48a' : '#fff1da', intensity: LOW ? 9 : 8, castShadows: true, shadow: { maxDistance: 30 } as never });
	scene.createAmbientLight({ color: '#b9cfe8', intensity: LOW ? 2 : 2.4 });
	let tiles, detail;
	if (ISLAND) {
		const [color, normal] = await Promise.all([assets.loadImageBitmap(new URL('./wall-color.jpg', import.meta.url).href), assets.loadImageBitmap(new URL('./wall-normal.jpg', import.meta.url).href, { colorSpace: 'linear' })]);
		const packed = terrainMaps(textures, { size: 1024, seed: 3, layers: ['grass', 'soil', { color, normal }, 'rock'] });
		tiles = packed.color; detail = packed.surface!;
	} else {
		const t = { wrap: 'repeat', anisotropy: 8 } as const;
		[tiles, detail] = await Promise.all([assets.loadTexture(new URL('./creek/ground-color.ktx2', import.meta.url).href, t), assets.loadTexture(new URL('./creek/ground-detail.ktx2', import.meta.url).href, t)]);
	}
	const tint = (x: number, z: number): [number, number, number] => { const f = 0.8 + 0.4 * noise(x * 0.5, 0, z * 0.5), h = noise(x * 0.3 + 9, 2, z * 0.3); return ISLAND ? [0.1 * f + 0.03 * h, 0.15 * f, 0.05 * f] : [0.085 * f + 0.02 * h, 0.095 * f, 0.026 * f]; };
	const N = Number(q.get('texels') ?? 256), T = Number(q.get('tint') ?? 256);
	const heights = new Float32Array(N * N * 4), tints = new Uint8Array(T * T * 4);
	const start = performance.now();
	for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) { const x = -HALF + ((i + 0.5) / N) * 2 * HALF, z = -HALF + ((j + 0.5) / N) * 2 * HALF, e = 0.05; heights.set([wave(x, z), (wave(x - e, z) - wave(x + e, z)) / (2 * e), (wave(x, z - e) - wave(x, z + e)) / (2 * e), 1], (j * N + i) * 4); }
	const srgb = (v: number) => Math.round(255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055));
	for (let j = 0; j < T; j++) for (let i = 0; i < T; i++) { const c = tint(-HALF + ((i + 0.5) / T) * 2 * HALF, -HALF + ((j + 0.5) / T) * 2 * HALF); tints.set([srgb(c[0]), srgb(c[1]), srgb(c[2]), 255], (j * T + i) * 4); }
	console.log('bake ms', performance.now() - start);
	const heightMap = textures.fromData({ width: N, height: N, format: 'rgba16float', data: heights }), tintMap = textures.fromData({ width: T, height: T, colorSpace: 'srgb', data: tints });
	const values = { mean0: ISLAND ? [0.09, 0.14, 0.04] : [0.069, 0.13, 0.015], tile: ISLAND ? 1.6 : 0.75, mean1: ISLAND ? [0.16, 0.12, 0.08] : [0.138, 0.1, 0.072], height: Number(q.get('height') ?? (ISLAND ? 0.3 : 0.35)), mean2: ISLAND ? [0.35, 0.3, 0.25] : [0.08, 0.072, 0.061], objectTile: ISLAND ? 1.6 : 1.2, area: [-HALF, -HALF, 2 * HALF, 2 * HALF], edge: Number(q.get('edge') ?? 0.3), mode: BLEND === 'off' ? 0 : BLEND === 'picture' ? 1 : 2, amp: Number(q.get('amp') ?? 1.2), moss: 0 } as never;
	scene.createMesh({ mesh: geometry.fromArrays(grid(200, 200, (u, v) => { const x = (u * 2 - 1) * HALF, z = (v * 2 - 1) * HALF; return [x, wave(x, z), z]; }, (p) => tint(p[0], p[2])) as never), material: materials.shader({ wgsl: groundWgsl, vertexColors: true, uniforms: values, textures: { tiles, detail } as never }), castShadows: true, receiveShadows: true });
	const object = (color: string, layer = 2, over = {}) => materials.shader({ wgsl: objectWgsl, color, uniforms: { ...(values as object), moss: layer, ...over } as never, textures: { tiles, detail, tintMap, heightMap } as never });
	const flip = (a: any) => ({ ...a, normals: a.normals.map((v: number) => -v), indices: a.indices.map((_: number, i: number) => a.indices[i - (i % 3) + 2 - (i % 3)]) });
	const put = (arrays: object, material: never) => scene.createMesh({ mesh: geometry.fromArrays(flip(arrays) as never), material, castShadows: true, receiveShadows: true });
	if (ISLAND) {
		const wall = object('#b9ab95') as never, bark = object('#6b543c', 3, { mean2: [0.2, 0.19, 0.18], objectTile: 0.9 }) as never;
		const face = (x0: number, z0: number, x1: number, z1: number) => put(grid(60, 30, (u, v) => [x0 + (x1 - x0) * u, wave(0, 0) - 0.5 + v * 3, z0 + (z1 - z0) * u]), wall);
		face(-6, -1.2, 0.2, -1.2); face(0.2, -1.2, 0.2, -6);
		put(grid(160, 80, (u, v) => { const a = -u * Math.PI * 2, y = -0.35 + v * 4, flare = 0.62 * Math.exp(-Math.max(y + 0.1, 0) * 2.6), r = 0.24 + flare * (0.35 + 0.65 * Math.max(0, Math.cos(a * 5 + 1)) ** 2) - 0.02 * y; return [1.9 + Math.cos(a) * r, wave(1.9, 0.2) + y, 0.2 + Math.sin(a) * r]; }), bark);
	} else {
		const rock = object('#7a7468') as never;
		put(grid(160, 80, rockAt(3, 0.75, 0, 0, 0.1)), rock); put(grid(120, 60, rockAt(8, 0.42, 1.35, 0.5, 0.05)), rock); put(grid(160, 80, rockAt(5, 1.1, -2.2, -1.4, 0.15)), rock); put(grid(90, 50, rockAt(12, 0.25, 0.75, 1.1, 0.05)), rock);
	}
	const target = ISLAND ? [0.9, 0.35, -0.4] : [0.35, 0.25, 0.2];
	const eye = FAR ? (ISLAND ? [6, 4, 13] : [5, 4, 13.5]) : ISLAND ? [1.2, 1.35, 2.6] : [0.9, 1.1, 2.7];
	scene.setActiveCamera(scene.createPerspectiveCamera({ fov: FAR ? 30 : 50, near: 0.05, far: 200, position: eye as never, target: target as never }));
});
