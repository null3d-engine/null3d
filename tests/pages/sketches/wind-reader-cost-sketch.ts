// A reader of the wind field, for the cost of one more texture read for each vertex: a flag that
// ripples from its pole, or a lake whose surface lifts under the air. ?reader= picks the reader and
// ?read=off draws it with the field's read left out, so the page's two runs differ by that read
// alone. The scene holds still in every other way: a fixed camera, one sun, and no other lit work
// that changes between the runs.
import { defineSketch, type SketchContext } from '@null3d/engine';
import { createWater, type Water } from '@null3d/water';
import { createWind } from '@null3d/wind';

const params = new URL(import.meta.url).searchParams;
/** The reader that the page draws: a flag or a water surface. */
const READER = params.get('reader') === 'water' ? 'water' : 'flag';
/** True to read the field; ?read=off draws the reader without it. */
const READS = params.get('read') !== 'off';

/** The flag's material: a cloth that ripples from its pole and leans downwind. */
const flagShader = /* wgsl */ `
#import null3d::air::{WIND_FULL_HEIGHT, WindAir, wind_reading, wind_steady, wind_surge}

var wind: texture_2d_array<f32>;
var airSettings: texture_2d<f32>;

struct Uniforms {
    amount: f32,
    speed: f32,
    windOrigin: vec2f,
    windBox: f32,
    windStrength: f32,
    windLayer: f32,
}

// <wind-sample>
/// The air at a world place: the wind across the ground in red and blue, the wind's rise in green,
/// and its speed in alpha, at the height the field's texture holds it. Inside the box the grid's
/// state gives it, with one read, and the long gusts, which the grid does not hold, add to it.
/// Outside the box, and on a device that keeps no grid, the steady field gives it, so the air
/// carries on past the box instead of holding the box's edge.
fn wind_sample(world: vec3f, origin: vec2f, size: f32, layer: i32, air: WindAir) -> vec4f {
    if (size > 0.0) {
        let uv = (vec2f(world.x, world.z) - origin) / size;
        if (uv.x >= 0.0 && uv.x <= 1.0 && uv.y >= 0.0 && uv.y <= 1.0) {
            // The grid keeps the air across the ground in red and green, the pressure in blue and
            // the step of its cycle in alpha.
            let state = textureSampleLevel(wind, windSampler, uv, layer, 0.0);
            let across = state.rg + wind_surge(air);
            return vec4f(across.x, 0.0, across.y, length(across));
        }
    }
    let v = wind_steady(air, vec3f(world.x, WIND_FULL_HEIGHT, world.z));
    return vec4f(v, length(v));
}
// </wind-sample>

fn vertexOffset(input: VertexInput) -> vec3f {
    let reach = input.uv.x;
    let t = frame.time * material.speed;
    let ripple = sin(t - reach * 7.0) + 0.35 * sin(t * 1.9 - reach * 13.0 + input.uv.y * 3.0);
    var offset = vec3f(0.0, -0.18 * reach * reach, ripple * material.amount * reach);
    if (material.windStrength > 0.0) {
        let place = (object.worldMatrix * vec4f(input.position, 1.0)).xyz + camera.position;
        let reading = wind_reading(
            textureLoad(airSettings, vec2i(0, 0), 0),
            textureLoad(airSettings, vec2i(1, 0), 0),
            textureLoad(airSettings, vec2i(2, 0), 0),
            textureLoad(airSettings, vec2i(3, 0), 0),
            textureLoad(airSettings, vec2i(4, 0), 0),
            frame.time,
        );
        let air = wind_sample(
            place,
            material.windOrigin,
            material.windBox,
            i32(material.windLayer),
            reading,
        );
        offset += vec3f(air.x, 0.0, air.z) * (reach * reach * 0.06);
    }
    return offset;
}
`;

export default defineSketch((ctx: SketchContext) => {
	const { scene, geometry, materials, page } = ctx;
	scene.setBackground({ sky: { sunPosition: [0.4, 0.5, -0.6], cloudCoverage: 0.2 } });
	const camera = scene.createPerspectiveCamera({
		fov: 42,
		near: 0.5,
		far: 400,
		position: [6, 4.5, 12],
		target: [0, 2.5, 0],
	});
	scene.setActiveCamera(camera);
	scene.createDirectionalLight({ direction: [-0.5, -1, -0.3], intensity: 3, castShadows: true });
	scene.createAmbientLight({ intensity: 0.45 });
	const wind = createWind(ctx, { camera, box: 64, grid: 64 });

	const ground = scene.createMesh({
		mesh: geometry.plane({ width: 200, height: 200 }),
		material: materials.standard({ color: '#5f6b4a', roughness: 1 }),
		rotation: [-Math.SQRT1_2, 0, 0, Math.SQRT1_2],
		receiveShadows: true,
	});
	void ground;

	/** What the page switches and steps: the flag's strength, or the water's own update. */
	let setRead = (_on: boolean): void => {};
	let update = (): void => {};

	if (READER === 'flag') {
		const pole = scene.createMesh({
			mesh: geometry.cylinder({ radiusTop: 0.05, radiusBottom: 0.07, height: 7 }),
			material: materials.standard({ color: '#8a8078', roughness: 0.6, metalness: 0.3 }),
			position: [0, 3.5, 0],
			castShadows: true,
		});
		void pole;
		const airSettings = readingTexture(ctx, wind.field.air);
		const material = materials.shader({
			wgsl: flagShader,
			color: '#7d1f1a',
			roughness: 0.9,
			doubleSided: true,
			textures: { wind: wind.field.texture, airSettings },
			uniforms: {
				amount: 0.28,
				speed: 4.2,
				windOrigin: wind.field.origin,
				windBox: wind.field.size,
				windStrength: READS ? 1 : 0,
				windLayer: 0,
			},
		});
		const cloth = scene.createMesh({
			mesh: geometry.plane({ width: 2.6, height: 1.6, widthSegments: 24, heightSegments: 10 }),
			material,
			position: [1.3, 5.25, 0],
			castShadows: true,
			receiveShadows: true,
		});
		// The cloth swings out of its mesh's own sphere.
		cloth.setBounds([1.3, 0.8, 0], 2.4);
		setRead = (on) => material.setUniform('windStrength', on ? 1 : 0);
		update = () => {
			wind.update();
			material.setUniform('windLayer', wind.field.texture.layer);
			material.setUniform('windOrigin', wind.field.origin);
		};
	} else {
		let water: Water | undefined;
		water = createWater(ctx, {
			shapes: {
				kind: 'lake',
				shore: [
					[-30, -20],
					[30, -22],
					[34, 16],
					[-28, 20],
				],
				depth: 4,
			},
			bed: 'shape',
			wind: READS ? wind.field : undefined,
		});
		setRead = () => {};
		update = () => {
			wind.update();
			water?.update();
		};
	}

	page.onMessage((name, data) => {
		if (name !== 'read') return;
		const on = (data as { on?: boolean } | undefined)?.on !== false;
		setRead(on);
		page.post('read', { on });
	});

	return {
		onUpdate() {
			update();
		},
	};
});

/** The texture that holds the field's steady settings, five texels of four numbers each. */
function readingTexture(
	ctx: SketchContext,
	air: {
		readonly base: readonly number[];
		readonly gust: readonly number[];
		readonly swirl: readonly number[];
		readonly sent: readonly number[];
		readonly surge: readonly number[];
	},
) {
	const data = new Float32Array(20);
	data.set(air.base.slice(0, 4), 0);
	data.set(air.gust.slice(0, 4), 4);
	data.set(air.swirl.slice(0, 4), 8);
	data.set(air.sent.slice(0, 4), 12);
	data.set(air.surge.slice(0, 4), 16);
	return ctx.textures.fromData({ width: 5, height: 1, format: 'rgba16float', data });
}
