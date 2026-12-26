// A scene that gets a compute pass and an object of a new pipeline during play, both when the page
// sends `late`. ?fills=buffers: the pass writes the rows and the count of an instance draw, which
// shows nothing before. ?fills=texture: it writes a texture that a plane shows, and WebGL2 runs its
// fragment form. With `once`, the sketch switches the pass off after one frame. Each
// frame starts from the sketch's own count, so the sketch then gives the count of the rows that the
// pass wrote.
import { defineFeature, defineSketch, type RenderPass } from '@null3d/engine';

const TEXTURE = new URL(import.meta.url).searchParams.get('fills') === 'texture';

/** The most instances that the draw holds, and how many of them the shader writes and counts. */
const CAPACITY = 64;
const FILLED = 42;

/** The compute shader: one quad per invocation, then the count. */
const FILL = /* wgsl */ `
@group(0) @binding(1) var<storage, read_write> counts: atomic<u32>;
@group(0) @binding(2) var<storage, read_write> instances: array<vec4f>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u) {
    let k = id.x;
    if (k >= 42u) {
        return;
    }
    let columns = 7u;
    let column = f32(k % columns);
    let row = f32(k / columns);
    let x = (column - 3.0) * 0.9;
    let y = (row - 2.0) * 0.9;
    let size = 0.14 + 0.02 * f32(k % 5u);
    let at = k * 4u;
    instances[at] = vec4f(size, 0.0, 0.0, x);
    instances[at + 1u] = vec4f(0.0, size, 0.0, y);
    instances[at + 2u] = vec4f(0.0, 0.0, size, 0.0);
    instances[at + 3u] = vec4f(0.0);
    if (k == 0u) {
        atomicStore(&counts, 42u);
    }
}
`;

/** The draw shader: a disc with a rim in the quad that each instance places. */
const QUADS = /* wgsl */ `
#import null3d::mesh::{InstanceIn, clip_position, finish, find_instance}
#import null3d::vertex::mesh_position

struct Varyings {
    @builtin(position) clip: vec4f,
    @location(0) local: vec3f,
}

@vertex
fn vs(@location(0) position: vec3f, i: InstanceIn) -> Varyings {
    let found = find_instance(i);
    let p = mesh_position(position);
    var out: Varyings;
    out.clip = clip_position(found, p);
    out.local = p;
    return out;
}

@fragment
fn fs(in: Varyings) -> @location(0) vec4f {
    let away = length(in.local.xy);
    if (away > 1.0) {
        discard;
    }
    let rim = smoothstep(0.72, 0.95, away);
    let tint = vec3f(0.35, 0.72, 0.95);
    let color = mix(tint * 0.45, tint * 1.6, rim);
    return finish(color, in.clip.xy);
}
`;

/**
 * The compute shader: one color for each quadrant of the target. Its block is the one that the
 * engine writes for a compute pass: the render size, the clock, the inverse of the camera's
 * projection, the pass's eight vectors of values, the target's size and two spares.
 */
const QUADRANTS = /* wgsl */ `
struct ComputeBlock {
    size: vec4f,
    clock: vec4f,
    inverseProjection: mat4x4f,
    u0: vec4f,
    u1: vec4f,
    u2: vec4f,
    u3: vec4f,
    u4: vec4f,
    u5: vec4f,
    u6: vec4f,
    u7: vec4f,
    drawn: vec4f,
    bloom: vec4f,
}

@group(0) @binding(0) var<uniform> block: ComputeBlock;
@group(0) @binding(1) var field: texture_storage_2d_array<rgba16float, write>;

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
    let size = vec2u(block.drawn.xy);
    if (id.x >= size.x || id.y >= size.y) { return; }
    // The target's first row is the bottom of the image, which a material samples at v = 0.
    let left = f32(id.x) < f32(size.x) * 0.5;
    let bottom = f32(id.y) < f32(size.y) * 0.5;
    var color = vec4f(0.85, 0.2, 0.15, 1.0);
    if (left && bottom) { color = vec4f(0.15, 0.65, 0.3, 1.0); }
    if (!left && bottom) { color = vec4f(0.15, 0.35, 0.8, 1.0); }
    if (!left && !bottom) { color = vec4f(0.9, 0.75, 0.1, 1.0); }
    textureStore(field, vec2i(id.xy), 0, color);
}
`;

/** The fragment form: the same quadrants for each pixel of a full-screen pass's texture. */
const QUADRANTS_FRAGMENTS = /* wgsl */ `
fn effect(input: EffectInput) -> vec4f {
    // The pass texture holds its first row at the bottom, and input.uv counts from the top left.
    let left = input.uv.x < 0.5;
    let bottom = 1.0 - input.uv.y < 0.5;
    var color = vec4f(0.85, 0.2, 0.15, 1.0);
    if (left && bottom) { color = vec4f(0.15, 0.65, 0.3, 1.0); }
    if (!left && bottom) { color = vec4f(0.15, 0.35, 0.8, 1.0); }
    if (!left && !bottom) { color = vec4f(0.9, 0.75, 0.1, 1.0); }
    return color;
}
`;

export default defineSketch(
	async ({ scene, materials, geometry, textures, render, post, page }) => {
		post.set({ toneMapping: 'none' });
		scene.setBackground('#0b0e14');
		scene.setActiveCamera(
			scene.createPerspectiveCamera({
				fov: 40,
				near: 0.1,
				far: 50,
				position: [0, 0, 9],
				target: [0, 0, 0],
			}),
		);
		const box = geometry.box({ width: 0.5, height: 0.5, depth: 0.5 });
		const turning = scene.createMesh({
			mesh: box,
			material: materials.unlit({ color: '#c08040' }),
		});
		turning.setPosition(-4.5, 0, 0);
		const draw = TEXTURE
			? undefined
			: await scene.addComputeInstances(
					defineFeature({
						name: 'quad-field',
						frame: 'opaque',
						kind: 'draw',
						band: 'normal',
						views: ['main'],
					}),
					{
						shader: QUADS,
						vertices: {
							positions: new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]),
							indices: new Uint16Array([0, 1, 2, 0, 2, 3]),
							computeNormals: true,
						},
						capacity: CAPACITY,
						count: 0,
					},
				);

		/** Adds the pass, and the plane that shows its texture where it has one. */
		const addPass = (): RenderPass => {
			if (draw)
				return render.addPass({
					kind: 'compute',
					description: defineFeature({
						name: 'quad-fill',
						frame: 'opaque',
						kind: 'compute',
						band: 'before',
					}),
					wgsl: FILL,
					buffers: [draw.counts, draw.instances],
					dispatch: [1, 1, 1],
				});
			const field = render.addPass({
				kind: 'compute',
				description: defineFeature({
					name: 'quadrants',
					frame: 'background',
					kind: 'compute',
					outputs: { quadrants: { default: 'black' } },
				}),
				wgsl: QUADRANTS,
				fallback: { wgsl: QUADRANTS_FRAGMENTS },
			});
			scene.createMesh({
				mesh: geometry.plane({ width: 6, height: 4 }),
				material: materials.unlit({ map: textures.fromPass(field) }),
			});
			return field;
		};

		let late: { once: boolean } | undefined;
		let pass: RenderPass | undefined;
		page.onMessage((name, data) => {
			if (name === 'late') late = data as { once: boolean };
		});
		return {
			onUpdate() {
				if (!late) return;
				if (pass) {
					if (late.once) {
						render.setPassEnabled(pass, false);
						draw?.setCount(FILLED);
					}
					late = undefined;
					return;
				}
				pass = addPass();
				// A box that shows its inner faces takes a pipeline of its own.
				scene
					.createMesh({
						mesh: box,
						material: materials.unlit({ color: '#40c080', doubleSided: true }),
					})
					.setPosition(4.5, 0, 0);
			},
		};
	},
);
