// Opaque custom shaders whose fragment stage shapes what their triangles cover, each before a solid
// box: a surface function with holes, a full shader with holes, and a full shader that writes its own
// depth, which sets half of its panel behind the box. A fourth panel shares the first one's WGSL and
// says that it reaches no discard. The backdrop is bright, so a black pixel is a fault.
import { defineSketch } from '@null3d/engine';

const holedSurface = /* wgsl */ `
struct Uniforms { holes: f32 }

fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    let cell = fract(input.uv * 4.0) - 0.5;
    if material.holes > 0.5 && dot(cell, cell) < 0.09 {
        discard;
    }
    return s;
}
`;

const holedShader = /* wgsl */ `
#import null3d::mesh::{InstanceIn, clip_position, find_instance, finish}

struct Varyings {
    @builtin(position) clip: vec4f,
    @location(0) place: vec2f,
}

@vertex
fn vs(@location(0) position: vec3f, i: InstanceIn) -> Varyings {
    return Varyings(clip_position(find_instance(i), position), position.xy);
}

@fragment
fn fs(in: Varyings) -> @location(0) vec4f {
    if fract(in.place.x * 3.0 + in.place.y * 2.0) < 0.5 {
        discard;
    }
    return finish(vec3f(0.9, 0.5, 0.1), in.clip.xy);
}
`;

const deepShader = /* wgsl */ `
#import null3d::mesh::{InstanceIn, clip_position, find_instance, finish}

struct Varyings {
    @builtin(position) clip: vec4f,
    @location(0) place: vec2f,
}

struct Shaded {
    @location(0) color: vec4f,
    @builtin(frag_depth) depth: f32,
}

@vertex
fn vs(@location(0) position: vec3f, i: InstanceIn) -> Varyings {
    return Varyings(clip_position(find_instance(i), position), position.xy);
}

@fragment
fn fs(in: Varyings) -> Shaded {
    let share = select(1.0, 0.6, in.place.x > 0.0);
    return Shaded(finish(vec3f(0.2, 0.8, 0.9), in.clip.xy), in.clip.z * share);
}
`;

export default defineSketch(({ scene, geometry, materials }) => {
	scene.setBackground('#c8d4e0');
	scene.setActiveCamera(
		scene.createPerspectiveCamera({ fov: 40, position: [0, 0.6, 9], target: [0, 0, 0] }),
	);
	scene.createDirectionalLight({ direction: [-0.3, -0.6, -1], intensity: 2 });
	scene.createAmbientLight({ intensity: 1 });

	const box = geometry.box({ width: 1, height: 1, depth: 1 });
	const panel = geometry.plane({ width: 1.5, height: 1.5 });
	const solid = materials.standard({ color: '#d04060', roughness: 0.7 });
	const holed = { wgsl: holedSurface, color: '#60a040' } as const;
	const panels = [
		materials.shader({ ...holed, uniforms: { holes: 1 } }),
		materials.shader({ wgsl: holedShader }),
		materials.shader({ wgsl: deepShader }),
		materials.shader({ ...holed, uniforms: { holes: 0 }, discards: false }),
	];
	for (const [k, material] of panels.entries()) {
		const x = 1.8 * k - 2.7;
		scene.createMesh({ mesh: box, material: solid, position: [x, 0, -1] });
		scene.createMesh({ mesh: panel, material, position: [x, 0, 0.4] });
	}
	return {};
});
