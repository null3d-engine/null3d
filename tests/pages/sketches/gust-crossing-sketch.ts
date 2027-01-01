// The gust that a page sends, as a reader of the steady field sees it: a line of samples across the
// ground, read before the gust, one second after it and two seconds after it. The pass evaluates the
// same steady field that the grass, the leaves and the water read, so a peak that moves along the
// heading is the sent gust crossing the ground. The page keeps no grid, which is Creek's WebGL2
// path, so every sample is the steady field's own arithmetic.
import { defineFeature, defineSketch, type RenderPass, type SketchContext } from '@null3d/engine';
import { createWind } from '@null3d/wind';

/** The samples across the ground, in texels. */
const LINE = 64;
/** The first sample's place along x, in meters, and the distance between samples. */
const FROM = -20;
const STEP = 1;
/** The strength of the gust that the page sends, and the line's height over the ground. */
const STRENGTH = 10;
const HEIGHT = 1.5;
/** The second that the page sends its gust, and the two seconds that it reads the line. */
const SENT_AT = 0.6;
const FIRST_READ = 1.6;
const SECOND_READ = 2.6;

/** The compute form: one sample of the steady field at each texel of the line. */
const COMPUTE = /* wgsl */ `
#import null3d::air::{wind_reading, wind_steady}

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
@group(0) @binding(1) var output: texture_storage_2d<rgba16float, write>;

@compute @workgroup_size(64, 1)
fn main(@builtin(global_invocation_id) id: vec3u) {
    if (id.x >= u32(block.size.x)) {
        return;
    }
    let air = wind_reading(block.u0, block.u1, block.u2, block.u3, vec4f(0.0), block.clock.x);
    let along = block.u4;
    let x = along.x + (f32(id.x) - along.z) * along.y;
    let p = vec3f(x, along.w, 0.0);
    let withSent = wind_steady(air, p);
    // The same place with no gust sent, so the two differ by the sent gust alone: the base wind and
    // the swirl cancel, and no drift of the swirl hides where the gust stands.
    var plain = air;
    plain.sentStrength = 0.0;
    let without = wind_steady(plain, p);
    textureStore(output, vec2i(id.xy), vec4f(withSent.x - without.x, withSent.z - without.z, 0.0, 0.0));
}
`;

/** The form that WebGL2 runs in place of the compute pass. */
const FALLBACK = /* wgsl */ `
#import null3d::air::{wind_reading, wind_steady}

struct Uniforms {
    u0: vec4f,
    u1: vec4f,
    u2: vec4f,
    u3: vec4f,
    u4: vec4f,
}

fn effect(input: EffectInput) -> vec4f {
    let air = wind_reading(uniforms.u0, uniforms.u1, uniforms.u2, uniforms.u3, vec4f(0.0), input.time);
    let along = uniforms.u4;
    let x = along.x + (input.pixel.x - along.z) * along.y;
    let p = vec3f(x, along.w, 0.0);
    let withSent = wind_steady(air, p);
    // The same place with no gust sent, so the two differ by the sent gust alone.
    var plain = air;
    plain.sentStrength = 0.0;
    let without = wind_steady(plain, p);
    return vec4f(withSent.x - without.x, withSent.z - without.z, 0.0, 0.0);
}
`;

export default defineSketch((ctx: SketchContext) => {
	const { scene, render } = ctx;
	// A fixed camera over the line, so the field's box and its clock stand still.
	const camera = scene.createPerspectiveCamera({
		position: [0, 8, 24],
		target: [0, 0, 0],
		fov: 45,
	});
	scene.setActiveCamera(camera);
	const wind = createWind(ctx, { camera, box: 128, grid: 0 });
	// The pass's values: the four reading vectors, then the line's first place, its step, the sample
	// that stands at the gust's place, and the line's height.
	const values = new Array<number>(20).fill(0);
	const put = (): void => {
		for (let i = 0; i < 4; i++) {
			values[i] = wind.field.air.base[i] as number;
			values[4 + i] = wind.field.air.gust[i] as number;
			values[8 + i] = wind.field.air.swirl[i] as number;
			values[12 + i] = wind.field.air.sent[i] as number;
		}
		values[16] = FROM;
		values[17] = STEP;
		values[18] = -FROM / STEP;
		values[19] = HEIGHT;
	};
	put();
	const pass: RenderPass = render.addPass({
		kind: 'compute',
		description: defineFeature({
			name: 'gust-crossing',
			frame: 'background',
			kind: 'compute',
			outputs: { line: { default: 'black' } },
		}),
		wgsl: COMPUTE,
		fallback: { wgsl: FALLBACK },
		format: 'rgba16float',
		size: [LINE, 1],
		values,
	});

	// The graph drops a pass that nothing reads, so one effect at the end of the frame samples the
	// line and keeps it alive. It adds a share too small to see.
	const consume = /* wgsl */ `
var lineTex: texture_2d_array<f32>;

fn effect(input: EffectInput) -> vec4f {
    let speed = textureSampleLevel(lineTex, lineTexSampler, vec2f(input.uv.x, 0.5), 0, 0.0).a;
    return input.color + vec4f(speed) * 0.0001;
}
`;
	ctx.post.addEffect({ wgsl: consume, textures: { lineTex: ctx.textures.fromPass(pass) } });

	const reads: { at: number; step: string; speeds: number[] }[] = [];
	/** The reads started so far: a read waits a frame or more for its answer, so the count of them is
	 * not the count of the reads that have started. */
	let started = 0;
	let sent = false;
	const read = (now: number, step: string): void => {
		put();
		render.setPassUniforms(pass, values);
		render.readPass(pass, { x: 0, y: 0, width: LINE, height: 1 }).then(
			(result) => {
				const speeds: number[] = [];
				for (let i = 0; i < LINE; i++) speeds.push(result.data[i * 4 + 1] as number);
				reads.push({ at: now, step, speeds });
				if (reads.length === 2)
					ctx.page.post('gust', {
						reads,
						sent: [...wind.field.air.sent],
						base: [...wind.field.air.base],
						gust: [...wind.field.air.gust],
					});
			},
			(error: unknown) => ctx.page.post('gust', { error: String(error) }),
		);
	};
	return {
		onUpdate() {
			const now = ctx.time.now;
			wind.update();
			if (now >= SENT_AT && !sent) {
				sent = true;
				wind.gust([0, 0], STRENGTH);
			}
			if (now >= FIRST_READ && started === 0) {
				read(now, 'one');
				started = 1;
			}
			if (now >= SECOND_READ && started === 1) {
				read(now, 'two');
				started = 2;
			}
		},
	};
});
