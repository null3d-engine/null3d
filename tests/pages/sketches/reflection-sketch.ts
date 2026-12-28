// A reflection pass under the sky: a red box at the left and a green box at the right stand on a
// plane at height 0, with a blue ball behind them and a yellow post that stands half below the
// plane. A magenta box lies wholly below the plane, under the part of it that the camera sees. The
// plane's custom material reads the pass's texture where it shows on the screen, and lights it as
// its surface's reflection. With the default, the plane is a smooth metal mirror, so each box's
// reflection hangs below it on its own side and the sky fills the rest. ?water ripples the plane
// with a few waves and gives it water's color and reflectance; ?ripples=frames advances the
// ripples a fixed step each drawn frame.
// ?quarter draws the reflection at a quarter of the render size, and ?every=3 draws it in one
// frame of three. ?lamps sets a dark
// background in place of the sky, dims the sun and lights the boxes with a warm point light in
// front of the red box and a blue spot light on the green box, which the reflection draws as the
// camera's view does. ?half draws the frame at a render scale of 0.5. ?batches builds each box from
// an instance batch of four smaller boxes: the red batch with a custom material, the green one with
// a standard material, both made after the plane's material, so the pass must draw both kinds of
// batch after the plane's draws, which it leaves out. The magenta box must never show: the pass
// clips everything below the plane, and the reflection spec checks it.
import { defineSketch } from '@null3d/engine';

const params = new URL(import.meta.url).searchParams;

const redWgsl = /* wgsl */ `
fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    s.baseColor = vec3f(0.75, 0.04, 0.04);
    return s;
}
`;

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

const waterWgsl = /* wgsl */ `
#import null3d::reflection::{rippled_reflection}

var mirror: texture_2d<f32>;

struct Uniforms { reach: f32, rippleTime: f32, rippleFrames: f32 }

/// The water's normal at a point of its surface: the slopes of a few sine waves that cross it.
fn ripples(p: vec2f, time: f32) -> vec3f {
    let waves = array<vec4f, 3>(
        vec4f(0.8, 0.6, 3.1, 1.3),
        vec4f(-0.5, 0.9, 4.7, 1.9),
        vec4f(0.95, -0.3, 7.3, 2.6),
    );
    var slope = vec2f(0.0);
    for (var k = 0u; k < 3u; k++) {
        let w = waves[k];
        let along = normalize(w.xy);
        slope += along * cos(dot(along, p) * w.z + time * w.w) * (0.25 / w.z);
    }
    return normalize(vec3f(-slope.x, 1.0, -slope.y));
}

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let time = frame.time * material.rippleTime + f32(frame.index) * material.rippleFrames;
    s.normal = ripples(input.worldPosition.xz, time);
    let place = rippled_reflection(
        camera.viewProjection,
        input.relativePosition,
        s.normal,
        vec3f(0.0, 1.0, 0.0),
        material.reach,
    );
    s.reflection = vec4f(textureSampleLevel(mirror, mirrorSampler, place.xy, 0.0).rgb, place.z);
    return s;
}
`;

const selfWgsl = /* wgsl */ `
#import null3d::reflection::{reflection_uv}

var mirror: texture_2d<f32>;

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    s.baseColor = vec3f(0.0, 0.85, 0.95);
    s.roughness = 0.4;
    let clip = camera.viewProjection * vec4f(input.relativePosition, 1.0);
    let uv = reflection_uv(clip, vec2f(0.0));
    s.reflection = vec4f(textureSampleLevel(mirror, mirrorSampler, uv, 0.0).rgb, 0.5);
    return s;
}
`;

export default defineSketch(({ scene, materials, geometry, textures, render, quality }) => {
	if (params.has('half'))
		quality.set({ minRenderScale: 0.5, maxRenderScale: 0.5, governor: false });
	// The self-sample pair compares two loads, so both draw at one scale with the governor off:
	// otherwise the panel's extra draw can settle the scale a little differently.
	if (params.has('self')) quality.set({ minRenderScale: 1, maxRenderScale: 1, governor: false });
	const lamps = params.has('lamps');
	scene.setBackground(
		lamps ? '#0a0c14' : { sky: { sunPosition: [0.4, 0.35, -0.85], cloudCoverage: 0 } },
	);
	const camera = scene.createPerspectiveCamera({
		fov: 50,
		position: [0, 2.6, 9],
		target: [0, 0.6, 0],
	});
	scene.setActiveCamera(camera);
	scene.createDirectionalLight({ direction: [-0.4, -1, -0.5], intensity: lamps ? 0.2 : 2.5 });
	scene.createAmbientLight({ intensity: lamps ? 0.1 : 0.5 });
	if (lamps) {
		scene.createPointLight({ position: [-1.6, 0.8, 2], color: '#ffb060', intensity: 30, range: 6 });
		scene.createSpotLight({
			position: [3.4, 3.2, 2.6],
			target: [2.4, 0.8, 0.5],
			color: '#60c8ff',
			intensity: 200,
			range: 8,
			angle: 0.5,
			penumbra: 0.2,
		});
	}

	const box = geometry.box({ width: 1.2, height: 1.6, depth: 1.2 });
	const solid = (color: string) => materials.standard({ color, roughness: 0.6 });
	const batches = params.has('batches');
	if (!batches) {
		scene.createMesh({ mesh: box, material: solid('#e03030'), position: [-2.4, 0.8, 0.5] });
		scene.createMesh({ mesh: box, material: solid('#30c040'), position: [2.4, 0.8, 0.5] });
	}
	scene.createMesh({
		mesh: geometry.sphere({ radius: 0.9 }),
		material: solid('#3050e0'),
		position: [0, 0.9, -2.5],
	});
	scene.createMesh({
		mesh: geometry.box({ width: 0.3, height: 3, depth: 0.3 }),
		material: solid('#e0c020'),
		position: [0.4, 0, 2],
	});
	scene.createMesh({
		mesh: geometry.box({ width: 3, height: 1, depth: 3 }),
		material: materials.unlit({ color: '#ff00ff' }),
		position: [0, -1.2, 3],
	});

	const quarter = params.has('quarter');
	const every = Number(params.get('every') ?? 1);
	const pass = render.addPass({
		kind: 'reflection',
		writes: 'mirror',
		plane: { point: [0, 0, 0] },
		...(quarter ? { scale: 0.25 } : {}),
		...(every > 1 ? { every } : {}),
	});
	const mirror = textures.fromPass(pass);
	const water = params.has('water');
	const frameRipples = params.get('ripples') === 'frames';
	const plane = water
		? materials.shader({
				wgsl: waterWgsl,
				color: '#0b2a33',
				roughness: 0.05,
				metalness: 0,
				uniforms: {
					reach: 1,
					rippleTime: frameRipples ? 0 : 1,
					rippleFrames: frameRipples ? 0.02 : 0,
				},
				textures: { mirror },
			})
		: materials.shader({
				wgsl: mirrorWgsl,
				color: '#ffffff',
				roughness: 0,
				metalness: 1,
				textures: { mirror },
			});
	const floor = scene.createMesh({
		mesh: geometry.plane({ width: 30, height: 30 }),
		material: plane,
	});
	floor.setRotationEuler(-Math.PI / 2, 0, 0);

	// ?self stands a panel in the sky that reads the reflection's texture itself, so a test can
	// prove that the reflection view leaves it out: a panel drawn there would sample the texture
	// that the view is drawing. ?panel=0 leaves the panel out, so a test compares the two frames.
	if (params.has('self') && params.get('panel') !== '0') {
		const panel = materials.shader({
			wgsl: selfWgsl,
			color: '#00d8f0',
			roughness: 0.4,
			textures: { mirror },
		});
		scene.createMesh({
			mesh: geometry.plane({ width: 1.2, height: 0.9 }),
			material: panel,
			position: [-1.0, 3.6, 2.0],
			castShadows: false,
		});
	}

	// The batches' materials come after the floor's, so the pass draws them after the floor's
	// draws, which it leaves out.
	if (batches) {
		const red = materials.shader({ wgsl: redWgsl, roughness: 0.6 });
		const column = geometry.box({ width: 0.55, height: 1.6, depth: 0.55 });
		for (const [x, material] of [
			[-2.4, red],
			[2.4, solid('#30c040')],
		] as const) {
			const batch = scene.createInstances(column, 4, { material });
			for (let k = 0; k < 4; k++)
				batch.positions.set(
					[x + (k % 2) * 0.6 - 0.3, 0.8, 0.5 + Math.floor(k / 2) * 0.6 - 0.3],
					k * 3,
				);
			batch.markDirty();
		}
	}
	// ?jump moves the camera to a second place and back once every 30 frames it draws, so a test can
	// see whether the reflection changes in the same frame as what it mirrors. ?jump=<frames> moves
	// it sooner, which a control needs: a capture of forty frames holds one such move at thirty
	// frames, and a move that lands just after a reflection's own draw lags in no frame at all.
	if (!params.has('jump')) return {};
	const period = Math.max(2, Number(params.get('jump')) || 30);
	let frames = 0;
	return {
		onUpdate() {
			frames++;
			const away = Math.floor(frames / period) % 2 === 1;
			camera.setPosition(away ? 0.6 : 0, away ? 3.1 : 2.6, 9);
			camera.lookAt(0, 0.6, 0);
		},
	};
});
