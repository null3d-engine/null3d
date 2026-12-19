import { expect, test } from 'bun:test';
import { stageVariables } from './stage-variables.ts';

const SHADER = `
struct Vertex { @location(0) at: vec3<f32>, @location(9) color: vec4<f32>, }
struct Between {
    @builtin(position) clip: vec4<f32>,
    @location(0) color: vec4<f32>,
    @location(4) @interpolate(flat) row: u32,
}
@vertex
fn vs(v: Vertex, @builtin(vertex_index) index: u32) -> Between { return Between(); }
@fragment
fn fs(in: Between, @builtin(front_facing) front: bool) -> @location(7) vec4<f32> { return in.color; }
@fragment
fn depth_only() { }
@compute @workgroup_size(1)
fn cs() { }
`;

test('counts by the highest place, and adds the built-ins of the fragment stage', () => {
	expect(stageVariables(SHADER)).toEqual([
		{ entry: 'vs', places: 5 },
		{ entry: 'fs', places: 6 },
		{ entry: 'depth_only', places: 0 },
	]);
});

test('counts variables that share no structure, and clip distances', () => {
	const source = `
@vertex
fn vs() -> @location(13) f32 { return 0.0; }
struct Clipped { @builtin(position) at: vec4<f32>, @builtin(clip_distances) clip: array<f32, 8>, @location(0) a: f32, }
@vertex
fn clipped() -> Clipped { return Clipped(); }`;
	expect(stageVariables(source).map((one) => one.places)).toEqual([14, 3]);
});
