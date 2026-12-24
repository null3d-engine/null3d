// A procedural hillside with no model files, for timing a phone's first visit: custom materials,
// standard materials with maps made in code, instanced trees and rocks, sprites and glass. The far
// hills build after the first frame. `?materials=` limits how many custom materials it draws with,
// and `?warm` compiles the scene in the setup. `?order=` adds the work of a procedural scene, a large
// texture painted in code, and picks where the setup does it: `none` paints first and leaves the
// compiles to the first frame, `last` paints first and awaits a warm-up at the end, and `first`
// makes the scene with a small texture, starts a warm-up, then paints while the shaders compile.
import { defineSketch, type Material, type MeshGeometry } from '@null3d/engine';

const ground = /* wgsl */ `
#import null3d::noise::{fbm2, value2}
struct Uniforms { grass: vec3f, soil: vec3f, scale: f32 }
fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let p = input.uv * material.scale;
    let patches = smoothstep(0.35, 0.65, fbm2(p, 4u));
    let blades = value2(p * 24.0);
    s.baseColor = mix(material.soil, material.grass, patches) * (0.7 + 0.5 * blades);
    s.roughness = mix(0.95, 0.8, patches);
    return s;
}
`;
const water = /* wgsl */ `
#import null3d::noise::{value2}
struct Uniforms { deep: vec3f, shallow: vec3f }
fn ripple(p: vec2f, t: f32) -> f32 {
    return value2(p * 3.0 + t) + 0.5 * value2(p * 7.0 - t * 1.4);
}
fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let p = input.uv * 12.0;
    let t = frame.time * 0.6;
    let h = ripple(p, t);
    let slope = vec2f(ripple(p + vec2f(0.03, 0.0), t) - h, ripple(p + vec2f(0.0, 0.03), t) - h);
    s.normal = normalize(input.normal + vec3f(-slope.x, 0.0, -slope.y) * 2.0);
    s.baseColor = mix(material.deep, material.shallow, saturate(h * 0.6));
    s.roughness = 0.12;
    return s;
}
`;
const leaves = /* wgsl */ `
#import null3d::noise::{value3}
struct Uniforms { tint: vec3f, sway: f32 }
fn vertexOffset(input: VertexInput) -> vec3f {
    let phase = f32(input.instance) * 0.7;
    let bend = sin(frame.time * 1.3 + phase) * material.sway * input.uv.y;
    return vec3f(bend, 0.0, bend * 0.5);
}
fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let clump = value3(input.relativePosition * 4.0);
    s.baseColor = material.tint * (0.6 + 0.6 * clump) * (0.8 + 0.4 * object.values.x);
    s.emissive = material.tint * 0.03 * clump;
    return s;
}
`;
const bark = /* wgsl */ `
#import null3d::noise::{value2}
fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let ridges = value2(vec2f(input.uv.x * 40.0, input.uv.y * 5.0));
    s.baseColor = mix(vec3f(0.12, 0.08, 0.05), vec3f(0.36, 0.26, 0.18), ridges);
    s.roughness = 0.9;
    return s;
}
`;
const rock = /* wgsl */ `
#import null3d::noise::{fbm3}
struct Uniforms { moss: f32 }
fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let grain = fbm3(input.relativePosition * 3.0, 4u);
    let up = saturate(input.normal.y * 1.4 - 0.4);
    s.baseColor = mix(vec3f(0.3 + 0.25 * grain), vec3f(0.16, 0.26, 0.08), up * material.moss);
    s.roughness = 0.85;
    return s;
}
`;
const wall = /* wgsl */ `
#import null3d::noise::{random2}
struct Uniforms { night: f32 }
fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let cell = input.uv * vec2f(5.0, 8.0);
    let inside = fract(cell);
    let pane = step(0.25, inside.x) * step(inside.x, 0.75) * step(0.3, inside.y) * step(inside.y, 0.8);
    let lit = step(0.5, random2(floor(cell) + f32(object.id)));
    s.baseColor = mix(vec3f(0.7, 0.62, 0.52), vec3f(0.05, 0.07, 0.1), pane);
    s.roughness = mix(0.8, 0.15, pane);
    s.emissive = vec3f(1.0, 0.7, 0.35) * pane * lit * material.night;
    return s;
}
`;
const roof = /* wgsl */ `
fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let row = floor(input.uv.y * 14.0);
    let tile = fract(vec2f(input.uv.x * 18.0 + 0.5 * (row % 2.0), input.uv.y * 14.0));
    let edge = smoothstep(0.0, 0.15, tile.y) * smoothstep(0.0, 0.08, tile.x);
    s.baseColor = vec3f(0.5, 0.18, 0.1) * (0.5 + 0.5 * edge);
    s.occlusion = 0.5 + 0.5 * edge;
    return s;
}
`;
const path = /* wgsl */ `
#import null3d::noise::{value2}
fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let cell = input.uv * vec2f(6.0, 60.0);
    let stone = length(fract(cell) - 0.5);
    let shape = smoothstep(0.5, 0.4, stone + 0.1 * value2(cell * 3.0));
    s.baseColor = mix(vec3f(0.2, 0.17, 0.13), vec3f(0.55, 0.53, 0.5), shape);
    s.roughness = 0.9;
    return s;
}
`;
const lamp = /* wgsl */ `
struct Uniforms { glow: vec3f }
fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let flicker = 0.9 + 0.1 * sin(frame.time * 9.0 + f32(input.instance));
    s.baseColor = vec3f(0.02);
    s.emissive = material.glow * flicker * 4.0;
    return s;
}
`;
const flag = /* wgsl */ `
struct Uniforms { first: vec3f, second: vec3f }
fn vertexOffset(input: VertexInput) -> vec3f {
    return vec3f(0.0, 0.0, sin(input.uv.x * 6.0 - frame.time * 5.0) * 0.12 * input.uv.x);
}
fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    s.baseColor = mix(material.first, material.second, step(0.5, fract(input.uv.y * 3.0)));
    s.roughness = 0.7;
    return s;
}
`;

const SIZE = 128;
const PAINTED = 1024;

/** A repeatable random number from 0 to 1 for each call. */
function randomNumbers(seed: number): () => number {
	let state = seed;
	return () => {
		state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
		return state / 0x100000000;
	};
}

export default defineSketch(
	async ({ scene, materials, geometry, textures, engine, page, time }) => {
		page.post('setup', null);
		const switches = new URL(import.meta.url).searchParams;
		const limit = Number(switches.get('materials') ?? 10);
		const random = randomNumbers(7);

		const pixels = (tone: number, spread: number) => {
			const data = new Uint8Array(SIZE * SIZE * 4);
			for (let i = 0; i < data.length; i += 4) {
				const value = tone + (random() - 0.5) * spread;
				data.set([value, value, value, 255], i);
			}
			return data;
		};
		const texture = (tone: number, spread: number, colorSpace: 'srgb' | 'linear') =>
			textures.fromData({
				width: SIZE,
				height: SIZE,
				data: pixels(tone, spread),
				colorSpace,
				wrap: 'repeat',
				mipmaps: true,
			});
		/** Paints a large texture in bands, and lets the thread do other work between them. */
		const paint = async () => {
			const data = new Uint8Array(PAINTED * PAINTED * 4);
			for (let y = 0; y < PAINTED; y++) {
				for (let x = 0; x < PAINTED; x++) {
					let value = 0;
					for (let octave = 1; octave <= 32; octave *= 2)
						value += Math.sin(x * 0.02 * octave + Math.cos(y * 0.03 * octave) * 2) / octave;
					const tone = 170 + value * 30;
					data.set([tone, tone, tone, 255], (y * PAINTED + x) * 4);
				}
				if (y % 32 === 31) await new Promise((done) => setTimeout(done, 0));
			}
			return textures.fromData({
				width: PAINTED,
				height: PAINTED,
				data,
				colorSpace: 'srgb',
				wrap: 'repeat',
				mipmaps: true,
			});
		};
		const order = switches.get('order');
		const painted = order === 'none' || order === 'last' ? await paint() : undefined;
		if (painted) page.post('painted', null);
		const plaster = painted ?? texture(200, 60, 'srgb');
		const grain = texture(128, 160, 'linear');
		page.post('textures', null);

		const plain = materials.standard({ color: '#c8b89a', map: plaster, roughness: 0.8 });
		const bumped = materials.standard({
			color: '#8d8a84',
			bumpMap: grain,
			bumpScale: 1,
			roughness: 0.7,
		});
		const metal = materials.standard({ color: '#b0b6bd', metalness: 0.9, roughness: 0.35 });
		const glass = materials.standard({
			color: '#9fd0e8',
			opacity: 0.35,
			alphaMode: 'blend',
			roughness: 0.05,
		});
		const makers: (() => Material)[] = [
			() =>
				materials.shader({
					wgsl: ground,
					uniforms: { grass: [0.18, 0.32, 0.08], soil: [0.3, 0.2, 0.12], scale: 30 },
				}),
			() => materials.shader({ wgsl: leaves, uniforms: { tint: [0.2, 0.45, 0.12], sway: 0.15 } }),
			() => materials.shader({ wgsl: bark }),
			() => materials.shader({ wgsl: rock, uniforms: { moss: 0.8 } }),
			() => materials.shader({ wgsl: wall, uniforms: { night: 1.5 } }),
			() => materials.shader({ wgsl: roof }),
			() =>
				materials.shader({
					wgsl: water,
					uniforms: { deep: [0.02, 0.1, 0.16], shallow: [0.1, 0.35, 0.4] },
				}),
			() => materials.shader({ wgsl: path }),
			() => materials.shader({ wgsl: lamp, uniforms: { glow: [1, 0.7, 0.3] } }),
			() =>
				materials.shader({
					wgsl: flag,
					uniforms: { first: [0.8, 0.1, 0.1], second: [0.9, 0.9, 0.85] },
				}),
		];
		const made = makers.map((make, k) => (k < limit ? make() : plain));
		const look = (k: number) => made[k] as Material;
		page.post('materials', null);

		const camera = scene.createPerspectiveCamera({ fov: 55, far: 600, position: [0, 6, 22] });
		camera.lookAt(0, 2, 0);
		scene.setActiveCamera(camera);
		scene.setBackground('#9fc4e6');
		scene.setFog({ curve: 'linear', color: '#9fc4e6', near: 60, far: 300 });
		scene.createDirectionalLight({ direction: [-1, -2, -1], color: '#fff4e0', intensity: 3 });
		scene.createHemisphereLight({ skyColor: '#bcd8f5', groundColor: '#5a4a35', intensity: 0.8 });
		scene.createPointLight({ position: [3, 3, 6], color: '#ffb060', intensity: 20, range: 12 });

		const add = (mesh: MeshGeometry, material: Material, position: [number, number, number]) =>
			scene.createMesh({ mesh, material, position });
		const flat = geometry.plane({ width: 200, height: 200, widthSegments: 40, heightSegments: 40 });
		const lie: [number, number, number, number] = [-Math.SQRT1_2, 0, 0, Math.SQRT1_2];
		scene.createMesh({ mesh: flat, material: look(0), rotation: lie });
		scene.createMesh({
			mesh: geometry.plane({ width: 3, height: 40 }),
			material: look(7),
			rotation: lie,
			position: [0, 0.02, 4],
		});
		scene.createMesh({
			mesh: geometry.plane({ width: 24, height: 14 }),
			material: look(6),
			rotation: lie,
			position: [-16, 0.05, 2],
		});
		const house = geometry.box({ width: 4, height: 4, depth: 4 });
		const top = geometry.cone({ radius: 3.6, height: 2.4, radialSegments: 4 });
		for (let k = 0; k < 6; k++) {
			const x = -12 + k * 5;
			add(house, look(4), [x, 2, -8]);
			add(top, look(5), [x, 5.2, -8]);
		}
		add(geometry.box({ width: 3, height: 2, depth: 0.5 }), plain, [7, 1, 4]);
		add(geometry.box({ width: 3, height: 2, depth: 0.5 }), bumped, [11, 1, 4]);
		add(geometry.sphere({ radius: 1 }), metal, [-5, 1, 8]);
		add(geometry.box({ width: 2.4, height: 2.4, depth: 0.1 }), glass, [5, 1.4, 9]);
		add(
			geometry.plane({ width: 3, height: 1.8, widthSegments: 16, heightSegments: 4 }),
			look(9),
			[2, 7, 0],
		);
		page.post('objects', null);

		/** Scatters rows of a batch over a ring of the ground. */
		const scatter = (
			mesh: MeshGeometry,
			count: number,
			material: Material,
			near: number,
			far: number,
			lift: number,
			values = false,
		) => {
			const batch = values
				? scene.createInstances(mesh, count, { material, values: true })
				: scene.createInstances(mesh, count, { material });
			for (let k = 0; k < count; k++) {
				const angle = random() * Math.PI * 2;
				const radius = near + random() * (far - near);
				const size = 0.6 + random() * 0.8;
				batch.positions.set(
					[Math.cos(angle) * radius, lift * size, Math.sin(angle) * radius],
					k * 3,
				);
				batch.scales.set([size, size, size], k * 3);
				if (batch.values) batch.values.set([random(), 0, 0, 0], k * 4);
			}
			batch.markDirty();
			return batch;
		};
		scatter(
			geometry.cone({ radius: 1.2, height: 3.6, radialSegments: 10, heightSegments: 4 }),
			300,
			look(1),
			14,
			70,
			3,
			true,
		);
		scatter(
			geometry.cylinder({ radiusTop: 0.15, radiusBottom: 0.22, height: 2 }),
			300,
			look(2),
			14,
			70,
			0.8,
		);
		scatter(
			geometry.sphere({ radius: 0.7, widthSegments: 12, heightSegments: 8 }),
			200,
			look(3),
			8,
			60,
			0.2,
		);
		scatter(geometry.sphere({ radius: 0.18 }), 24, look(8), 5, 20, 3);
		const motes = await scene.createSprites({
			count: 64,
			map: plaster,
			color: '#ffe9b0',
			opacity: 0.6,
			alphaMode: 'blend',
			dynamic: true,
		});
		for (let k = 0; k < 64; k++) {
			motes.positions.set([(random() - 0.5) * 24, 1 + random() * 5, (random() - 0.5) * 16], k * 3);
			motes.sizes.set([0.08, 0.08], k * 2);
		}
		motes.markDirty();
		page.post('instances', null);

		/** The distance, which the first frame does not show. */
		const buildDistance = async () => {
			page.post('distance', null);
			const hills = geometry.sphere({ radius: 30, widthSegments: 32, heightSegments: 16 });
			for (let k = 0; k < 8; k++)
				scene.createMesh({
					mesh: hills,
					material: k % 2 ? look(0) : look(3),
					position: [-140 + k * 40, -18, -130],
				});
			scatter(geometry.cone({ radius: 1.4, height: 4 }), 400, look(1), 70, 140, 3, true);
			page.post('distance built', null);
		};
		engine.settleAfter(engine.firstFrame.then(buildDistance));
		if (order === 'first') {
			const warm = scene.warmUp();
			// The setup awaits this promise only after the painting, so a failure before then waits too.
			warm.catch(() => undefined);
			plain.setMaps({ map: await paint() });
			page.post('painted', null);
			await warm;
			page.post('warm', null);
		}
		if (switches.has('warm') || order === 'last' || order === 'first') await scene.warmUp();
		page.post('setup done', null);
		return {
			onUpdate() {
				camera.setPosition(Math.sin(time.now * 0.1) * 2, 6, 22);
				camera.lookAt(0, 2, 0);
			},
		};
	},
);
