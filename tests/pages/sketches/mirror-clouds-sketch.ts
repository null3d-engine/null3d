// A reflection pass under volumetric clouds. A dark tower and a thin post stand on a plane at
// height 0 that mirrors the sky without a ripple, so the plane shows the mirror's clouds as they
// are, and the edge between the clouds and what stands before them. ?water ripples the plane and
// gives it water's color and reflectance. ?clouds=flat draws the flat keys' clouds in place of the
// layered ones, and ?clouds=sky the analytic sky's. ?high looks down at the plane from a hill, and
// ?drift sets the clouds adrift in a wind, and ?turn also turns the camera at that many degrees a
// second. The step count comes from the page's ?cloudSteps= switch.
import { defineSketch, timeOfDay } from '@null3d/engine';

const params = new URL(import.meta.url).searchParams;
const kind = params.get('clouds') ?? 'layers';
const turn = Number(params.get('turn') ?? 0);
const drifts = turn > 0 || params.has('drift');

const mirrorWgsl = /* wgsl */ `
#import null3d::reflection::{reflection_uv}

var mirror: texture_2d<f32>;

struct Uniforms { ripple: f32 }

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let p = input.worldPosition.xz;
    let slope = vec2f(
        cos(dot(p, vec2f(0.8, 0.6)) * 3.1) * 0.08 + cos(dot(p, vec2f(0.95, -0.3)) * 7.3) * 0.04,
        cos(dot(p, vec2f(-0.5, 0.86)) * 4.7) * 0.08,
    ) * material.ripple;
    s.normal = normalize(vec3f(-slope.x, 1.0, -slope.y));
    let clip = camera.viewProjection * vec4f(input.relativePosition, 1.0);
    let uv = reflection_uv(clip, s.normal.xz * 0.06);
    s.reflection = vec4f(textureSampleLevel(mirror, mirrorSampler, uv, 0.0).rgb, 1.0);
    return s;
}
`;

/** The flat keys' clouds, for the physical sky and the analytic one. */
const FLAT_KEYS = {
	cloudCoverage: 0.5,
	cloudDensity: 0.5,
	cloudElevation: 0.45,
	cloudScale: 0.0002,
	cloudSpeed: 0,
	time: 12,
};

export default defineSketch(({ scene, geometry, materials, post, render, textures, time }) => {
	const high = params.has('high');
	const camera = scene.createPerspectiveCamera({
		fov: 60,
		near: 0.1,
		far: 2000,
		position: [0, high ? 40 : 2, 20],
	});
	const look = (angle: number): void =>
		camera.lookAt(Math.sin(angle) * 100, high ? 0 : -8, 20 - Math.cos(angle) * 100);
	look(0);
	scene.setActiveCamera(camera);
	const day = timeOfDay('goldenHour', { heading: 2.2 });
	const layers = {
		layers: [
			{ kind: 'cumulus', base: 1000, thickness: 500, coverage: 0.45, towers: 0.5, top: 2600 },
			{ kind: 'cirrus', coverage: 0.5 },
		],
		wind: drifts ? 12 : 0,
		boil: 0,
		growth: 0,
		seed: 2,
	} as const;
	const atmosphere = {
		...day.atmosphere,
		...(kind === 'flat' ? FLAT_KEYS : { clouds: layers, time: 1200 }),
	};
	scene.setBackground(
		kind === 'sky' ? { sky: { ...FLAT_KEYS, sunPosition: [0.35, 0.22, -0.9] } } : { atmosphere },
	);
	if (kind !== 'sky') post.set({ exposure: day.exposure });
	scene.createDirectionalLight({
		direction: day.light.direction,
		color: day.light.color,
		intensity: kind === 'sky' ? 2 : day.light.intensity,
	});

	const dark = materials.standard({ color: '#20140c', roughness: 0.9 });
	for (const [width, height, x, z] of [
		[6, 30, -18, -40],
		[0.4, 22, 14, -30],
	] as const)
		scene.createMesh({
			mesh: geometry.box({ width, height, depth: width }),
			material: dark,
			position: [x, height / 2, z],
		});

	const mirror = textures.fromPass(
		render.addPass({ kind: 'reflection', writes: 'mirror', plane: { point: [0, 0, 0] } }),
	);
	const water = params.has('water');
	const floor = scene.createMesh({
		mesh: geometry.plane({ width: 3000, height: 3000 }),
		material: materials.shader({
			wgsl: mirrorWgsl,
			color: water ? '#0b2a33' : '#ffffff',
			roughness: water ? 0.05 : 0,
			metalness: water ? 0 : 1,
			uniforms: { ripple: water ? 1 : 0 },
			textures: { mirror },
		}),
	});
	floor.setRotationEuler(-Math.PI / 2, 0, 0);

	if (!drifts) return {};
	return {
		onUpdate() {
			look((time.now * turn * Math.PI) / 180);
			if (kind !== 'layers') return;
			atmosphere.time = 1200 + time.now;
			scene.setBackground({ atmosphere });
		},
	};
});
