import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { join } from 'node:path';
import { DebugChannel, type DebugChannelHost } from '../debug/channel';
import type { EngineError } from '../errors/engine-error';
import { setErrorFixes } from '../errors/engine-error';
import { ERROR_FIXES } from '../errors/fixes';
import { PAIR_LIGHT_DRAWN, PAIR_LIGHT_GRID } from '../generated/core';
import { VERTEX_UV0, VERTEX_UV1 } from '../generated/gpu';
import { mapCoordinates } from '../gpu/vertex-format';
import type { LightingCheck, LightingReportMesh } from './lighting';
import { type LightingRun, lightingRun, lightingScene, lightMapAddress } from './lighting-scenario';
import type { Scene } from './scene';
import { Texture } from './textures';

beforeEach(() => setErrorFixes(ERROR_FIXES));

/** The printed warnings, which each test reads and clears. */
let warned: string[] = [];
let warnSpy: ReturnType<typeof spyOn> | undefined;
beforeEach(() => {
	warned = [];
	warnSpy = spyOn(console, 'warn').mockImplementation((text: string) => {
		warned.push(text);
	});
});
afterEach(() => warnSpy?.mockRestore());

/** The report's entry of the mesh named `name`. */
function meshOf(meshes: readonly LightingReportMesh[], name: string): LightingReportMesh {
	const mesh = meshes.find((entry) => entry.name === name);
	if (!mesh) throw new Error(`the report lists no mesh named ${name}`);
	return mesh;
}

/** The codes of the report's warnings. */
const codes = (report: { warnings: readonly { code: string; message: string }[] }) =>
	report.warnings.map((w) => w.code);

/** The paths of the mesh named `name` in a fresh report. */
async function pathsOf(scene: Scene, name: string): Promise<readonly string[]> {
	return meshOf((await scene.lightingReport()).meshes, name).paths;
}

/** Sets what the check does, and waits for its rules, as the sketch runner does. */
async function checking(scene: Scene, mode: LightingCheck): Promise<void> {
	scene.setLightingCheck(mode);
	await scene.prepareLighting();
}

describe('the lighting report', () => {
	test('lists a light-mapped dielectric with its map, and the map in its material', async () => {
		const { scene, materials, mesh, lightMap } = lightingScene();
		const plaster = materials.standard({
			name: 'Plaster',
			color: '#ffffff',
			lightMap: lightMap('room'),
		});
		expect(plaster.name).toBe('Plaster');
		scene.createMesh({ name: 'Wall', mesh: mesh(2), material: plaster });
		const report = await scene.lightingReport();
		expect(report.environment).toEqual({ on: false, intensity: 0 });
		expect(report.probeGrid).toEqual({ on: false, intensity: 0, environmentWeight: 0 });
		expect(report.reflectionProbes).toBe(0);
		expect(report.meshes).toEqual([
			{
				name: 'Wall',
				slot: expect.any(Number),
				material: 'Plaster',
				visible: true,
				paths: ['lightMap'],
				lightMap: lightMapAddress('room'),
				lights: [],
			},
		]);
		expect(report.materials).toEqual([
			{
				name: 'Plaster',
				kind: 'standard',
				meshes: ['Wall'],
				lightMap: {
					address: lightMapAddress('room'),
					uvSet: 1,
					intensity: 1,
					minRadiance: 0,
					scale: 1,
					directional: false,
				},
				envIntensity: 1,
				environmentDiffuse: true,
				probeReflections: true,
				metalness: 0,
				roughness: 1,
				emissiveStrength: 0,
				transparency: { blend: false, alphaTest: false, transmission: 0 },
			},
		]);
		expect(report.warnings).toEqual([]);
	});

	test("reports a material's least radiance under its light map", async () => {
		const { scene, materials, mesh, lightMap } = lightingScene();
		const plaster = materials.standard({
			name: 'Plaster',
			color: '#ffffff',
			lightMap: lightMap('room'),
			lightMapMinRadiance: 0.25,
		});
		scene.createMesh({ name: 'Wall', mesh: mesh(2), material: plaster });
		const report = await scene.lightingReport();
		expect(report.materials[0]?.lightMap?.minRadiance).toBe(0.25);
	});

	test('gives a metal under a light map no path until an environment or a probe reaches it', async () => {
		const { scene, materials, mesh, lightMap, environment, reach } = lightingScene();
		const brass = materials.standard({
			name: 'Brass',
			color: '#c8a050',
			metalness: 1,
			lightMap: lightMap('room'),
		});
		scene.createMesh({ name: 'Lamp', mesh: mesh(2), material: brass });
		let report = await scene.lightingReport();
		expect(meshOf(report.meshes, 'Lamp').paths).toEqual([]);
		expect(meshOf(report.meshes, 'Lamp').lightMap).toBeNull();
		expect(codes(report)).toEqual(['W1446']);
		expect(report.warnings[0]?.message).toContain('"Lamp"');
		expect(report.warnings[0]?.message).toContain('"Brass"');
		expect(report.warnings[0]?.message).toContain('metal');
		// The material's metalness and light map are in its entry, for a test to read.
		expect(report.materials[0]?.metalness).toBe(1);
		expect(report.materials[0]?.lightMap?.uvSet).toBe(1);

		scene.setEnvironment(environment(), { intensity: 0.8 });
		report = await scene.lightingReport();
		expect(report.environment.on).toBe(true);
		expect(report.environment.intensity).toBeCloseTo(0.8, 6);
		expect(meshOf(report.meshes, 'Lamp').paths).toEqual(['environment']);
		expect(report.warnings).toEqual([]);

		scene.setEnvironment(null);
		scene.createReflectionProbe({ box: { min: [-2, 0, -2], max: [2, 3, 2] } });
		report = await scene.lightingReport();
		expect(report.environment.on).toBe(false);
		expect(report.reflectionProbes).toBe(1);
		expect(meshOf(report.meshes, 'Lamp').paths).toEqual(['reflectionProbe']);

		// A mesh that no probe's box reaches takes nothing from the probes.
		reach.probes = () => false;
		expect(await pathsOf(scene, 'Lamp')).toEqual([]);
		reach.probes = () => true;

		// A material that turns the probes' light off takes nothing from them.
		brass.set({ probeReflections: false });
		report = await scene.lightingReport();
		expect(report.materials[0]?.probeReflections).toBe(false);
		expect(meshOf(report.meshes, 'Lamp').paths).toEqual([]);
		expect(codes(report)).toEqual(['W1446']);
	});

	test('lets a metalness map give a metal factor its diffuse color under a light map', async () => {
		const { scene, materials, mesh, lightMap } = lightingScene();
		const metalRough = { handle: 90, uvSet: 0, live: true } as unknown as Texture;
		const painted = materials.standard({
			metalness: 1,
			metalnessRoughnessMap: metalRough,
			lightMap: lightMap('room'),
		});
		scene.createMesh({ name: 'Crate', mesh: mesh(2), material: painted });
		const report = await scene.lightingReport();
		expect(meshOf(report.meshes, 'Crate').paths).toEqual(['lightMap']);
		expect(report.warnings).toEqual([]);
	});

	test('gives a probe grid and fill lights to a dielectric and not to a metal', async () => {
		const { scene, materials, mesh, probeGrid } = lightingScene();
		const steel = materials.standard({ metalness: 1 });
		const paint = materials.standard({ color: '#3060a0' });
		scene.createMesh({ name: 'Rail', mesh: mesh(1), material: steel });
		scene.createMesh({ name: 'Door', mesh: mesh(1), material: paint });
		scene.setLightProbeGrid(probeGrid());
		scene.createAmbientLight({ name: 'Fill' });
		const report = await scene.lightingReport();
		expect(report.probeGrid).toEqual({ on: true, intensity: 1, environmentWeight: 1 });
		expect(meshOf(report.meshes, 'Door').paths).toEqual(['probeGrid', 'directLights']);
		expect(meshOf(report.meshes, 'Door').lights).toEqual(['Fill']);
		expect(meshOf(report.meshes, 'Rail').paths).toEqual([]);
		expect(meshOf(report.meshes, 'Rail').lights).toEqual([]);
		expect(codes(report)).toEqual(['W1446']);
		expect(report.warnings[0]?.message).toContain('"Rail"');
	});

	test('gives W1446 to a dielectric whose environmentDiffuse is false, naming the option', async () => {
		const { scene, materials, mesh, probeGrid, lightMap, environment } = lightingScene();
		// A white wall under an environment: its reflection carries no color, so nothing lights it.
		const plaster = materials.standard({ color: '#ffffff', environmentDiffuse: false });
		scene.createMesh({ name: 'Wall', mesh: mesh(2), material: plaster });
		scene.setEnvironment(environment());
		let report = await scene.lightingReport();
		expect(report.materials[0]?.environmentDiffuse).toBe(false);
		expect(meshOf(report.meshes, 'Wall').paths).toEqual([]);
		expect(codes(report)).toEqual(['W1446']);
		expect(report.warnings[0]?.message).toContain("material's environmentDiffuse is false");
		// The option drops the probe grid's light as well.
		scene.setLightProbeGrid(probeGrid());
		report = await scene.lightingReport();
		expect(meshOf(report.meshes, 'Wall').paths).toEqual([]);
		expect(codes(report)).toEqual(['W1446']);

		// A light map gives the diffuse light, and a metal keeps its colored reflection.
		const baked = materials.standard({ environmentDiffuse: false, lightMap: lightMap('room') });
		const chrome = materials.standard({ metalness: 1, environmentDiffuse: false });
		scene.createMesh({ name: 'Floor', mesh: mesh(2), material: baked });
		scene.createMesh({ name: 'Rail', mesh: mesh(2), material: chrome });
		report = await scene.lightingReport();
		expect(meshOf(report.meshes, 'Floor').paths).toEqual(['lightMap']);
		expect(meshOf(report.meshes, 'Rail').paths).toEqual(['environment']);
		expect(codes(report)).toEqual(['W1446']);
	});

	test("gives a dielectric at an envIntensity of 0 the probe grid's light", async () => {
		const { scene, materials, mesh, probeGrid, environment } = lightingScene();
		const matte = materials.standard({ envIntensity: 0 });
		scene.createMesh({ name: 'Crate', mesh: mesh(1), material: matte });
		scene.setLightProbeGrid(probeGrid());
		scene.setEnvironment(environment());
		const report = await scene.lightingReport();
		expect(meshOf(report.meshes, 'Crate').paths).toEqual(['probeGrid']);
		expect(report.warnings).toEqual([]);
	});

	test('names the envIntensity of 0 that leaves a dielectric black under an environment', async () => {
		const { scene, materials, mesh, environment } = lightingScene();
		const matte = materials.standard({ envIntensity: 0 });
		scene.createMesh({ name: 'Crate', mesh: mesh(1), material: matte });
		scene.setEnvironment(environment());
		const report = await scene.lightingReport();
		expect(report.materials[0]?.envIntensity).toBe(0);
		expect(meshOf(report.meshes, 'Crate').paths).toEqual([]);
		expect(report.warnings[0]?.message).toContain('envIntensity is 0');
		// A material without a name takes its place among the engine's materials.
		expect(matte.name).toBe(`material ${matte.place}`);
		expect(report.warnings[0]?.message).toContain(`"material ${matte.place}"`);
	});

	test('gives the probe grid and the environment by the share of the light that the grid takes', async () => {
		const { scene, materials, mesh, probeGrid, environment } = lightingScene();
		scene.createMesh({ name: 'Door', mesh: mesh(1), material: materials.standard() });
		scene.setEnvironment(environment());
		scene.setLightProbeGrid({ ...probeGrid(), environmentWeight: 0.5 });
		expect(await pathsOf(scene, 'Door')).toEqual(['environment', 'probeGrid']);
		// A grid that takes the whole of the environment's diffuse light leaves the grid alone.
		scene.setLightProbeGrid({ ...probeGrid(), environmentWeight: 1 });
		expect(await pathsOf(scene, 'Door')).toEqual(['probeGrid']);
		// A grid at intensity 0 that takes it all leaves the surface black.
		scene.setLightProbeGrid({ ...probeGrid(), intensity: 0 });
		const report = await scene.lightingReport();
		expect(report.probeGrid).toEqual({ on: true, intensity: 0, environmentWeight: 1 });
		expect(meshOf(report.meshes, 'Door').paths).toEqual([]);
		expect(codes(report)).toEqual(['W1446']);
		// A grid that takes none of it gives nothing of its own.
		scene.setLightProbeGrid({ ...probeGrid(), environmentWeight: 0 });
		expect(await pathsOf(scene, 'Door')).toEqual(['environment']);
	});

	test('gives no probe grid path to a build that reads no grid, and keeps it beside an area light', async () => {
		const { scene, materials, mesh, probeGrid, pairs } = lightingScene();
		const paint = materials.standard();
		const coated = materials.standard();
		scene.createMesh({ name: 'Door', mesh: mesh(1), material: paint });
		scene.createMesh({ name: 'Car', mesh: mesh(1), material: coated });
		scene.setLightProbeGrid(probeGrid());
		// The engine core draws the Car with a build that reads no probe grid.
		pairs.set(coated.id, PAIR_LIGHT_DRAWN);
		let report = await scene.lightingReport();
		expect(meshOf(report.meshes, 'Door').paths).toEqual(['probeGrid']);
		expect(meshOf(report.meshes, 'Car').paths).toEqual([]);
		expect(report.warnings[0]?.message).toContain('build that reads no probe grid');
		// A rectangle light in the scene does not take the grid from a build that reads it.
		const panel = scene.createRectAreaLight({ name: 'Panel', range: 4 });
		panel.setVisible(false);
		report = await scene.lightingReport();
		expect(meshOf(report.meshes, 'Door').paths).toEqual(['probeGrid']);
		expect(
			report.warnings.map((w) => w.message.includes('build that reads no probe grid')),
		).toEqual([true]);
		// A mesh that its material does not draw is not visible, and raises nothing.
		pairs.set(coated.id, 0);
		report = await scene.lightingReport();
		expect(meshOf(report.meshes, 'Car').visible).toBe(false);
		expect(report.warnings).toEqual([]);
	});

	test('gives an emissive mesh, an unlit mesh and a shadow catcher no warning', async () => {
		const { scene, materials, mesh } = lightingScene();
		const glow = materials.standard({
			color: '#000000',
			emissive: '#ff8000',
			emissiveIntensity: 2,
		});
		const label = materials.unlit({ color: '#ffffff' });
		// A shadow catcher with a shadow color draws only the shadows that fall on it.
		const catcher = materials.shadowCatcher({ color: '#203040' });
		scene.createMesh({ name: 'Sign', mesh: mesh(1), material: glow });
		scene.createMesh({ name: 'Label', mesh: mesh(1), material: label });
		scene.createMesh({ name: 'Ground', mesh: mesh(1), material: catcher });
		const report = await scene.lightingReport();
		expect(meshOf(report.meshes, 'Sign').paths).toEqual(['emissive']);
		expect(meshOf(report.meshes, 'Label').paths).toEqual(['unlit']);
		expect(meshOf(report.meshes, 'Ground').paths).toEqual([]);
		expect(report.materials.map((m) => m.kind)).toEqual(['standard', 'unlit', 'shadowCatcher']);
		expect(report.materials[0]?.emissiveStrength).toBeCloseTo(2, 6);
		expect(report.warnings).toEqual([]);
	});

	test('counts a custom material as custom, also one whose WGSL reads object ids', async () => {
		const { scene, materials, mesh } = lightingScene();
		const compiled = {
			kind: 'material',
			functions: ['surface'],
			variants: {},
			uniforms: [],
			textures: [],
			locations: [0, 1, 2],
			attributes: VERTEX_UV0,
			baseColor: true,
			sceneDepth: false,
		} as const;
		const plain = materials.shader({ wgsl: compiled });
		// The flag of object ids is the shading code's highest bit, which makes the code negative.
		const ids = materials.shader({ wgsl: { ...compiled, objectIds: true } });
		expect(ids.shading).toBeLessThan(0);
		scene.createMesh({ name: 'Water', mesh: mesh(1), material: plain });
		scene.createMesh({ name: 'Picked', mesh: mesh(1), material: ids });
		const report = await scene.lightingReport();
		expect(report.materials.map((m) => m.kind)).toEqual(['custom', 'custom']);
		expect(meshOf(report.meshes, 'Picked').paths).toEqual(meshOf(report.meshes, 'Water').paths);
	});

	test('gives a material with a black color no path and no warning', async () => {
		const { scene, materials, mesh, lightMap, environment } = lightingScene();
		const black = materials.standard({ color: '#000000' });
		const sooty = materials.standard({ color: '#000000', lightMap: lightMap('room') });
		scene.createMesh({ name: 'Tyre', mesh: mesh(2), material: black });
		scene.createMesh({ name: 'Grate', mesh: mesh(2), material: sooty });
		scene.setEnvironment(environment());
		const report = await scene.lightingReport();
		expect(meshOf(report.meshes, 'Tyre').paths).toEqual([]);
		expect(meshOf(report.meshes, 'Grate').paths).toEqual([]);
		expect(report.warnings).toEqual([]);
	});

	test('counts the light through a transmissive material as a path', async () => {
		const { scene, materials, mesh } = lightingScene();
		const glass = materials.standard({ name: 'Glass', transmission: 1 });
		scene.createMesh({ name: 'Pane', mesh: mesh(1), material: glass });
		const report = await scene.lightingReport();
		expect(meshOf(report.meshes, 'Pane').paths).toEqual(['transmission']);
		expect(report.materials[0]?.transparency.transmission).toBe(1);
		expect(report.warnings).toEqual([]);
	});

	test('gives W1443 alone to a mesh that reads its light map at its first set', async () => {
		const { scene, materials, mesh, lightMap } = lightingScene();
		const plaster = materials.standard({ name: 'Plaster', lightMap: lightMap('room') });
		scene.createMesh({ name: 'Floor', mesh: mesh(1), material: plaster });
		let report = await scene.lightingReport();
		expect(meshOf(report.meshes, 'Floor').paths).toEqual(['lightMap']);
		expect(codes(report)).toEqual(['W1443']);
		expect(report.warnings[0]?.message).toContain('"Floor"');
		expect(report.warnings[0]?.message).toContain('"Plaster"');
		expect(report.warnings[0]?.message).toContain('second set of texture coordinates');
		// A map that reads the first set needs none.
		plaster.setMaps({ lightMap: lightMap('floor', 0) });
		report = await scene.lightingReport();
		expect(codes(report)).toEqual([]);
		expect(meshOf(report.meshes, 'Floor').paths).toEqual(['lightMap']);
	});

	test('gives no W1443 to a metal, which takes nothing from its light map', async () => {
		const { scene, materials, mesh, lightMap, environment } = lightingScene();
		const steel = materials.standard({ name: 'Steel', metalness: 1, lightMap: lightMap('room') });
		scene.createMesh({ name: 'Rail', mesh: mesh(1), material: steel });
		scene.createMesh({ name: 'Post', mesh: mesh(0), material: steel });
		scene.setEnvironment(environment());
		const report = await scene.lightingReport();
		expect(meshOf(report.meshes, 'Rail').paths).toEqual(['environment']);
		expect(meshOf(report.meshes, 'Post').paths).toEqual(['environment']);
		expect(report.warnings).toEqual([]);
	});

	test('gives W1443 for no coordinates, and W1446 while nothing else lights the mesh', async () => {
		const { scene, materials, mesh, lightMap } = lightingScene();
		const plaster = materials.standard({ name: 'Plaster', lightMap: lightMap('room', 0) });
		scene.createMesh({ name: 'Floor', mesh: mesh(0), material: plaster });
		let report = await scene.lightingReport();
		expect(meshOf(report.meshes, 'Floor').paths).toEqual([]);
		expect(meshOf(report.meshes, 'Floor').lightMap).toBeNull();
		expect(codes(report)).toEqual(['W1443', 'W1446']);
		expect(report.warnings[0]?.message).toContain('the mesh has no texture coordinates');
		expect(report.warnings[1]?.message).toContain('Its mesh has no texture coordinates');
		// A scene light gives the mesh a path; its light map still does not draw.
		scene.createDirectionalLight({ name: 'Sun' });
		report = await scene.lightingReport();
		expect(meshOf(report.meshes, 'Floor').paths).toEqual(['directLights']);
		expect(meshOf(report.meshes, 'Floor').lights).toEqual(['Sun']);
		expect(codes(report)).toEqual(['W1443']);
	});

	test("reads a light map's coordinates as the vertex layout does, for every format and set", async () => {
		const { scene, materials, mesh, lightMap } = lightingScene();
		for (const format of [0, VERTEX_UV0, VERTEX_UV1, VERTEX_UV0 | VERTEX_UV1])
			for (const uvSet of [0, 1] as const) {
				const name = `Floor ${format} ${uvSet}`;
				const plaster = materials.standard({ name, lightMap: lightMap('room', uvSet) });
				scene.createMesh({ name, mesh: mesh(0, format), material: plaster });
			}
		const report = await scene.lightingReport();
		for (const format of [0, VERTEX_UV0, VERTEX_UV1, VERTEX_UV0 | VERTEX_UV1])
			for (const uvSet of [0, 1] as const) {
				const name = `Floor ${format} ${uvSet}`;
				const lit = meshOf(report.meshes, name).paths.includes('lightMap');
				const named = report.warnings.some(
					({ code, message }) => code === 'W1443' && message.includes(`"${name}"`),
				);
				// A map that draws from the mesh's own set lights it with no warning, one that draws
				// from the first set in place of the second lights it with W1443, and none draws without
				// a first set.
				const read = lit ? (named ? 'first' : 'own') : 'none';
				expect([name, read]).toEqual([name, mapCoordinates(format, uvSet)]);
				expect([name, named]).toEqual([name, read !== 'own']);
			}
	});

	test('lists a hidden mesh as not visible, with no warning', async () => {
		const { scene, materials, mesh } = lightingScene();
		const paint = materials.standard();
		const group = scene.createGroup({ name: 'Props' });
		const box = scene.createMesh({ name: 'Box', mesh: mesh(1), material: paint });
		const chair = scene.createMesh({ name: 'Chair', mesh: mesh(1), material: paint });
		chair.setParent(group);
		box.setVisible(false);
		group.setVisible(false);
		let report = await scene.lightingReport();
		expect(report.meshes.map((m) => [m.name, m.visible])).toEqual([
			['Box', false],
			['Chair', false],
		]);
		expect(report.warnings).toEqual([]);
		// A mesh on no layer that a camera draws is not visible either.
		group.setVisible(true);
		chair.setLayers(1 << 3);
		report = await scene.lightingReport();
		expect(meshOf(report.meshes, 'Chair').visible).toBe(false);
		expect(report.warnings).toEqual([]);
	});

	test('lights a mesh only from lights whose layers share a camera with it', async () => {
		const { scene, camera, materials, mesh } = lightingScene();
		const paint = materials.standard();
		camera.setLayers(0b011);
		const prop = scene.createMesh({ name: 'Prop', mesh: mesh(1), material: paint });
		prop.setLayers(0b010);
		const lamp = scene.createPointLight({ name: 'Lamp', range: 10, layers: 0b100 });
		let report = await scene.lightingReport();
		expect(meshOf(report.meshes, 'Prop').paths).toEqual([]);
		expect(codes(report)).toEqual(['W1446']);
		// A second view that draws layer 2 lets the lamp light that view, which does not draw the prop.
		const view = scene.createPerspectiveCamera({ name: 'Inset', layers: 0b100 });
		scene.createView({ camera: view, rect: [0, 0, 0.25, 0.25] });
		report = await scene.lightingReport();
		expect(meshOf(report.meshes, 'Prop').paths).toEqual([]);
		// A lamp on a layer that the main camera draws lights the prop.
		lamp.setLayers(0b001);
		report = await scene.lightingReport();
		expect(meshOf(report.meshes, 'Prop').paths).toEqual(['directLights']);
		expect(meshOf(report.meshes, 'Prop').lights).toEqual(['Lamp']);
		// So does a hidden lamp not.
		lamp.setVisible(false);
		expect(await pathsOf(scene, 'Prop')).toEqual([]);
	});

	test("lights a mesh from a point light only where the light's range reaches it", async () => {
		const { scene, materials, mesh, reach } = lightingScene();
		const paint = materials.standard({ name: 'Paint' });
		scene.createMesh({ name: 'Near', mesh: mesh(1), material: paint });
		const far = scene.createMesh({ name: 'Far', mesh: mesh(1), material: paint });
		scene.createInstances(mesh(1), 4, { material: paint });
		const bulb = scene.createPointLight({ name: 'Bulb', range: 1 });
		// The engine core tests the range against each object's bounds.
		const asked: [number, number][] = [];
		reach.light = (light, object) => {
			asked.push([light, object]);
			return object !== far.handle;
		};
		const report = await scene.lightingReport();
		expect(meshOf(report.meshes, 'Near').paths).toEqual(['directLights']);
		expect(meshOf(report.meshes, 'Near').lights).toEqual(['Bulb']);
		expect(meshOf(report.meshes, 'Far').paths).toEqual([]);
		// Every row of an instance batch counts as reached.
		expect(report.meshes[2]?.paths).toEqual(['directLights']);
		expect(asked).toContainEqual([bulb.id, far.handle]);
		expect(codes(report)).toEqual(['W1446']);
		expect(report.warnings[0]?.message).toContain('"Far"');
	});

	test('lights a mesh from the first four directional lights that its view keeps', async () => {
		const { scene, materials, mesh } = lightingScene();
		scene.createMesh({ name: 'Box', mesh: mesh(1), material: materials.standard() });
		const suns = [1, 2, 3, 4, 5].map((n) => scene.createDirectionalLight({ name: `Sun ${n}` }));
		let report = await scene.lightingReport();
		expect(meshOf(report.meshes, 'Box').lights).toEqual(['Sun 1', 'Sun 2', 'Sun 3', 'Sun 4']);
		// Dark lights still take their places among the four, so the fifth gives nothing.
		for (const sun of suns.slice(0, 4)) sun.setIntensity(0);
		report = await scene.lightingReport();
		expect(meshOf(report.meshes, 'Box').paths).toEqual([]);
		expect(codes(report)).toEqual(['W1446']);
		// A hidden light takes no place.
		suns[0]?.setVisible(false);
		expect(await pathsOf(scene, 'Box')).toEqual(['directLights']);
	});

	test('gives no path from a light at an intensity of 0 or with a black color', async () => {
		const { scene, materials, mesh } = lightingScene();
		scene.createMesh({ name: 'Box', mesh: mesh(1), material: materials.standard() });
		const bulb = scene.createPointLight({ name: 'Bulb', range: 5, intensity: 0 });
		expect(await pathsOf(scene, 'Box')).toEqual([]);
		bulb.setIntensity(2);
		expect(await pathsOf(scene, 'Box')).toEqual(['directLights']);
		bulb.setColor('#000000');
		expect(await pathsOf(scene, 'Box')).toEqual([]);
		bulb.setColor('#ffffff');
		bulb.setVisible(false);
		const sky = scene.createHemisphereLight({
			name: 'Sky',
			skyColor: '#000000',
			groundColor: '#000000',
		});
		expect(await pathsOf(scene, 'Box')).toEqual([]);
		// A hemisphere light gives light while either of its colors does.
		sky.setGroundColor('#202020');
		expect(await pathsOf(scene, 'Box')).toEqual(['directLights']);
	});

	test('lists each part of an instance batch, and the override material over every mesh', async () => {
		const { scene, materials, mesh, lightMap } = lightingScene();
		const paint = materials.standard({ name: 'Paint', lightMap: lightMap('yard') });
		scene.createInstances(mesh(2), 4, { material: paint });
		let report = await scene.lightingReport();
		expect(report.meshes).toHaveLength(1);
		expect(report.meshes[0]?.slot).toBeNull();
		expect(report.meshes[0]?.paths).toEqual(['lightMap']);
		expect(report.meshes[0]?.name).toContain('instance batch');
		scene.createMesh({ name: 'Sign', mesh: mesh(2), material: paint });
		scene.overrideMaterial = materials.unlit({ name: 'Flat' });
		report = await scene.lightingReport();
		expect(
			report.meshes.map((entry) => [entry.slot === null, entry.material, entry.paths]),
		).toEqual([
			[false, 'Flat', ['unlit']],
			[true, 'Flat', ['unlit']],
		]);
	});

	test('reads a decal as a material that takes no reflection probes', async () => {
		const { scene, materials, mesh, environment } = lightingScene();
		const decal = materials.decal({ name: 'Rust', color: '#a05020', metalness: 1 });
		scene.createMesh({ name: 'Stain', mesh: mesh(1), material: decal });
		scene.createReflectionProbe({ box: { min: [-2, 0, -2], max: [2, 3, 2] } });
		let report = await scene.lightingReport();
		expect(meshOf(report.meshes, 'Stain').paths).toEqual([]);
		expect(codes(report)).toEqual(['W1446']);
		scene.setEnvironment(environment());
		report = await scene.lightingReport();
		expect(meshOf(report.meshes, 'Stain').paths).toEqual(['environment']);
	});

	test('drops a light map whose texture was destroyed', async () => {
		const { scene, materials, mesh, lightMap } = lightingScene();
		await checking(scene, 'warn');
		const map = lightMap('room');
		const plaster = materials.standard({ name: 'Plaster', lightMap: map });
		scene.createMesh({ name: 'Wall', mesh: mesh(2), material: plaster });
		expect(scene.checkLighting()).toBeUndefined();
		expect(warned).toEqual([]);
		// The fake texture goes as `texture.destroy` takes a real one.
		(map as { live: boolean }).live = false;
		Texture.destroys++;
		expect(scene.checkLighting()).toBeUndefined();
		expect(warned).toHaveLength(1);
		expect(warned[0]).toStartWith('null3D W1446: the mesh "Wall"');
		const report = await scene.lightingReport();
		expect(report.materials[0]?.lightMap).toBeNull();
		expect(meshOf(report.meshes, 'Wall').paths).toEqual([]);
	});

	test('reads the light map intensity, its bake scale and the transparency', async () => {
		const { scene, materials, mesh, lightMap } = lightingScene();
		const map = lightMap('room');
		(map as { bakeScale: number }).bakeScale = 4;
		const glass = materials.standard({
			lightMap: map,
			lightMapIntensity: 0.5,
			alphaMode: 'blend',
			opacity: 0.4,
		});
		const leaf = materials.standard({ alphaMode: 'mask' });
		scene.createMesh({ name: 'Pane', mesh: mesh(2), material: glass });
		scene.createMesh({ name: 'Leaf', mesh: mesh(1), material: leaf });
		const report = await scene.lightingReport();
		expect(report.materials[0]?.lightMap).toMatchObject({ intensity: 0.5, scale: 4 });
		expect(report.materials[0]?.transparency).toEqual({
			blend: true,
			alphaTest: false,
			transmission: 0,
		});
		expect(report.materials[1]?.transparency.alphaTest).toBe(true);
		// A light map at intensity 0 gives no light.
		glass.set({ lightMapIntensity: 0 });
		expect(await pathsOf(scene, 'Pane')).toEqual([]);
	});

	test('gives JSON that survives a round trip', async () => {
		const { scene, materials, mesh, lightMap } = lightingScene();
		scene.createMesh({
			name: 'Wall',
			mesh: mesh(1),
			material: materials.standard({ lightMap: lightMap('room') }),
		});
		const report = await scene.lightingReport();
		expect(JSON.parse(JSON.stringify(report))).toEqual(report);
	});

	test('refuses a material name that is not a string with E1213', () => {
		const { materials } = lightingScene();
		expect(() => materials.standard({ name: 7 as unknown as string })).toThrow(
			'E1213: materials.standard() got the name 7: give a string.',
		);
	});
});

describe('the lighting check', () => {
	test("warns once for each mesh and cause with 'warn'", async () => {
		const { scene, materials, mesh, lightMap } = lightingScene();
		await checking(scene, 'warn');
		const plaster = materials.standard({ name: 'Plaster', lightMap: lightMap('room') });
		const floor = scene.createMesh({ name: 'Floor', mesh: mesh(0), material: plaster });
		expect(scene.checkLighting()).toBeUndefined();
		expect(warned).toHaveLength(2);
		expect(warned[0]).toStartWith('null3D W1443: the mesh "Floor"');
		expect(warned[1]).toStartWith('null3D W1446: the mesh "Floor"');
		expect(warned[1]).toContain('with the material "Plaster"');
		// A change runs the check again, and the same mesh and causes warn no more.
		floor.setVisible(false);
		floor.setVisible(true);
		scene.checkLighting();
		expect(warned).toHaveLength(2);
		// Another mesh warns for itself.
		scene.createMesh({ name: 'Step', mesh: mesh(2), material: materials.standard() });
		scene.checkLighting();
		expect(warned).toHaveLength(3);
		expect(warned[2]).toStartWith('null3D W1446: the mesh "Step"');
	});

	test('warns for a metal that only an ambient light reaches, as the report does', async () => {
		const { scene, materials, mesh } = lightingScene();
		await checking(scene, 'warn');
		scene.createAmbientLight({ name: 'Fill' });
		scene.createMesh({
			name: 'Rail',
			mesh: mesh(1),
			material: materials.standard({ metalness: 1 }),
		});
		scene.createMesh({ name: 'Door', mesh: mesh(1), material: materials.standard() });
		expect(scene.checkLighting()).toBeUndefined();
		expect(warned).toHaveLength(1);
		expect(warned[0]).toStartWith('null3D W1446: the mesh "Rail"');
		expect(codes(await scene.lightingReport())).toEqual(['W1446']);
	});

	test('warns for no mesh that its material does not draw, with a probe grid or without', async () => {
		const { scene, materials, mesh, probeGrid, pairs } = lightingScene();
		await checking(scene, 'warn');
		const paint = materials.standard({ name: 'Paint' });
		const plain = materials.standard({ name: 'Plain' });
		scene.createMesh({ name: 'Box', mesh: mesh(1), material: paint });
		scene.createMesh({ name: 'Crate', mesh: mesh(1), material: plain });
		// The engine core draws the box with nothing: its mesh lacks what the material reads.
		pairs.set(paint.id, 0);
		expect(scene.checkLighting()).toBeUndefined();
		expect(warned).toHaveLength(1);
		expect(warned[0]).toStartWith('null3D W1446: the mesh "Crate"');
		// A grid that takes the environment's place, at intensity 0, leaves both black.
		scene.setLightProbeGrid({ ...probeGrid(), intensity: 0 });
		scene.createMesh({ name: 'Step', mesh: mesh(1), material: paint });
		scene.createMesh({ name: 'Shelf', mesh: mesh(1), material: plain });
		scene.checkLighting();
		expect(warned).toHaveLength(2);
		expect(warned[1]).toStartWith('null3D W1446: the mesh "Shelf"');
	});

	test("gives E1439 with 'error', naming the mesh, the material and the cause", async () => {
		const { scene, materials, mesh, lightMap } = lightingScene();
		await checking(scene, 'error');
		const brass = materials.standard({ name: 'Brass', metalness: 1, lightMap: lightMap('room') });
		scene.createMesh({ name: 'Lamp', mesh: mesh(2), material: brass });
		const error = scene.checkLighting() as EngineError;
		expect(error.code).toBe('E1439');
		expect(error.message).toContain('W1446');
		expect(error.message).toContain('"Lamp"');
		expect(error.message).toContain('"Brass"');
		expect(error.message).toContain('metal');
		expect(warned).toEqual([]);
		// The error comes once for each change: the next check finds no change.
		expect(scene.checkLighting()).toBeUndefined();
		brass.set({ metalness: 0 });
		expect(scene.checkLighting()).toBeUndefined();
	});

	test("checks nothing with 'off'", async () => {
		const { scene, materials, mesh } = lightingScene();
		await checking(scene, 'off');
		scene.createMesh({ name: 'Box', mesh: mesh(1), material: materials.standard() });
		expect(scene.checkLighting()).toBeUndefined();
		expect(warned).toEqual([]);
		// The report still finds the black mesh.
		expect(codes(await scene.lightingReport())).toEqual(['W1446']);
	});

	test('gives W1447 for a shadow-casting light close to a large receiving mesh, once per light', async () => {
		const { scene, materials, mesh, gaps } = lightingScene();
		await checking(scene, 'warn');
		const lamp = scene.createSpotLight({
			name: 'Lamp',
			position: [0, 2, 0],
			target: [0, 0, 0],
			range: 10,
			intensity: 1,
			angle: 0.5,
			castShadows: true,
		});
		scene.createAmbientLight({ intensity: 1 });
		scene.createMesh({
			name: 'Wall',
			mesh: mesh(2),
			material: materials.standard({ color: '#ffffff' }),
			receiveShadows: true,
		});
		// A second receiving mesh: the light warns for it no more than once.
		scene.createMesh({
			name: 'Step',
			mesh: mesh(2),
			material: materials.standard({ color: '#ffffff' }),
			receiveShadows: true,
		});
		// The fake core gives the gap that the test sets, measured from the light to the mesh's
		// bounds.
		gaps.set(lamp.id, 0.4);
		expect(scene.checkLighting()).toBeUndefined();
		expect(warned).toHaveLength(1);
		expect(warned[0]).toStartWith('null3D W1447: the shadow-casting light "Lamp"');
		expect(warned[0]).toContain('stands 0.40 world units from the mesh "Wall"');
		// The report names it once too, and a later check adds no second warning.
		expect(codes(await scene.lightingReport()).filter((code) => code === 'W1447')).toHaveLength(1);
		scene.createMesh({ name: 'Rail', mesh: mesh(2), material: materials.standard() });
		scene.checkLighting();
		expect(warned.filter((text) => text.includes('W1447'))).toHaveLength(1);
	});

	test('shows the measured gap below a hundredth of a world unit as less than 0.01 world units', async () => {
		const { scene, materials, mesh, gaps } = lightingScene();
		await checking(scene, 'warn');
		const lamp = scene.createSpotLight({
			name: 'Lamp',
			position: [0, 2, 0],
			target: [0, 0, 0],
			range: 10,
			intensity: 1,
			angle: 0.5,
			castShadows: true,
		});
		scene.createAmbientLight({ intensity: 1 });
		scene.createMesh({
			name: 'Wall',
			mesh: mesh(2),
			material: materials.standard({ color: '#ffffff' }),
			receiveShadows: true,
		});
		// A measured gap below the shown precision says so; the message never shows a zero that the
		// rule read as "inside the bounds".
		gaps.set(lamp.id, 0.004);
		expect(scene.checkLighting()).toBeUndefined();
		expect(warned).toHaveLength(1);
		expect(warned[0]).toContain('stands less than 0.01 world units from the mesh "Wall"');
	});

	test('gives no W1447 beyond the stated distance, for a light that casts no shadows, or for a mesh that receives none', async () => {
		const { scene, materials, mesh, gaps } = lightingScene();
		await checking(scene, 'warn');
		const lamp = scene.createSpotLight({
			name: 'Lamp',
			position: [0, 2, 0],
			target: [0, 0, 0],
			range: 10,
			intensity: 1,
			angle: 0.5,
			castShadows: true,
		});
		scene.createAmbientLight({ intensity: 1 });
		scene.createMesh({
			name: 'Wall',
			mesh: mesh(2),
			material: materials.standard({ color: '#ffffff' }),
			receiveShadows: true,
		});
		// Past the stated distance the light is far enough for the warning.
		gaps.set(lamp.id, 2);
		expect(scene.checkLighting()).toBeUndefined();
		expect(warned).toEqual([]);
		// A light that casts no shadows raises nothing, however close it stands.
		gaps.set(lamp.id, 0.2);
		lamp.setCastShadows(false);
		expect(scene.checkLighting()).toBeUndefined();
		expect(warned).toEqual([]);
	});

	test('gives no W1447 for a mesh that receives no shadows', async () => {
		const { scene, materials, mesh, gaps } = lightingScene();
		await checking(scene, 'warn');
		const lamp = scene.createSpotLight({
			name: 'Lamp',
			position: [0, 2, 0],
			target: [0, 0, 0],
			range: 10,
			intensity: 1,
			angle: 0.5,
			castShadows: true,
		});
		scene.createAmbientLight({ intensity: 1 });
		scene.createMesh({
			name: 'Wall',
			mesh: mesh(2),
			material: materials.standard({ color: '#ffffff' }),
			receiveShadows: false,
		});
		gaps.set(lamp.id, 0.4);
		expect(scene.checkLighting()).toBeUndefined();
		expect(warned).toEqual([]);
	});

	test('gives no W1447 for a material that cannot show a shadow', async () => {
		const { scene, materials, mesh, gaps } = lightingScene();
		await checking(scene, 'warn');
		const lamp = scene.createSpotLight({
			name: 'Lamp',
			position: [0, 2, 0],
			target: [0, 0, 0],
			range: 10,
			intensity: 1,
			angle: 0.5,
			castShadows: true,
		});
		scene.createAmbientLight({ intensity: 1 });
		// An unlit material draws no lighting, so it cannot show a shadow of its own.
		scene.createMesh({
			name: 'Panel',
			mesh: mesh(2),
			material: materials.unlit({ color: '#ffffff' }),
			receiveShadows: true,
		});
		gaps.set(lamp.id, 0.4);
		expect(scene.checkLighting()).toBeUndefined();
		expect(warned).toEqual([]);
	});

	test('gives no W1447 for a black standard material that cannot show a shadow', async () => {
		const { scene, materials, mesh, gaps } = lightingScene();
		await checking(scene, 'warn');
		const lamp = scene.createSpotLight({
			name: 'Lamp',
			position: [0, 2, 0],
			target: [0, 0, 0],
			range: 10,
			intensity: 1,
			angle: 0.5,
			castShadows: true,
		});
		scene.createAmbientLight({ intensity: 1 });
		// A black standard material has no part that carries a color, so a shadow cannot show on it.
		scene.createMesh({
			name: 'Plinth',
			mesh: mesh(2),
			material: materials.standard({ color: '#000000' }),
			receiveShadows: true,
		});
		gaps.set(lamp.id, 0.4);
		expect(scene.checkLighting()).toBeUndefined();
		expect(warned).toEqual([]);
	});

	test("gives no W1447 for a lamp inside a large floor's bounds", async () => {
		const { scene, materials, mesh, gaps, radii } = lightingScene();
		await checking(scene, 'warn');
		const lamp = scene.createSpotLight({
			name: 'Lamp',
			position: [0, 7, 0],
			target: [0, 0, 0],
			range: 20,
			intensity: 1,
			angle: 0.5,
			castShadows: true,
		});
		scene.createAmbientLight({ intensity: 1 });
		const floor = scene.createMesh({
			name: 'Floor',
			mesh: mesh(2),
			material: materials.standard({ color: '#ffffff' }),
			receiveShadows: true,
		});
		// The floor's world bounds, about 28 m in radius, hold the lamp that stands 7 m above its
		// surface: the core reports no gap, and the rule has no measured distance to name.
		gaps.set(lamp.id, 0);
		radii.set(floor.handle, 28);
		expect(scene.checkLighting()).toBeUndefined();
		expect(warned).toEqual([]);
		expect(codes(await scene.lightingReport())).not.toContain('W1447');
	});

	test('gives no W1447 when the mesh is smaller than the gap', async () => {
		const { scene, materials, mesh, gaps, radii } = lightingScene();
		await checking(scene, 'warn');
		const lamp = scene.createSpotLight({
			name: 'Lamp',
			position: [0, 2, 0],
			target: [0, 0, 0],
			range: 10,
			intensity: 1,
			angle: 0.5,
			castShadows: true,
		});
		scene.createAmbientLight({ intensity: 1 });
		const wall = scene.createMesh({
			name: 'Wall',
			mesh: mesh(2),
			material: materials.standard({ color: '#ffffff' }),
			receiveShadows: true,
		});
		// The light stands 0.4 m from a surface whose bounds reach 0.2 m: it is not a large one.
		gaps.set(lamp.id, 0.4);
		radii.set(wall.handle, 0.2);
		expect(scene.checkLighting()).toBeUndefined();
		expect(warned).toEqual([]);
	});

	test('gives no W1447 where no camera that draws the mesh shares a layer with the light', async () => {
		const { scene, materials, mesh, gaps, camera } = lightingScene();
		await checking(scene, 'warn');
		const lamp = scene.createSpotLight({
			name: 'Lamp',
			position: [0, 2, 0],
			target: [0, 0, 0],
			range: 10,
			intensity: 1,
			angle: 0.5,
			castShadows: true,
		});
		scene.createAmbientLight({ intensity: 1 });
		const wall = scene.createMesh({
			name: 'Wall',
			mesh: mesh(2),
			material: materials.standard({ color: '#ffffff' }),
			receiveShadows: true,
		});
		// The active camera draws layer 1; a view draws layer 2. The light is on layer 2, so the
		// view keeps it alive, but no camera that draws the wall shares a layer with it.
		camera.setLayers(1);
		wall.setLayers(1);
		lamp.setLayers(2);
		const view = scene.createPerspectiveCamera({ layers: 2 });
		scene.createView({ camera: view, rect: [0, 0, 0.5, 0.5] });
		gaps.set(lamp.id, 0.4);
		expect(scene.checkLighting()).toBeUndefined();
		expect(warned).toEqual([]);
	});

	test("gives E1439 with W1447 for a close shadow-casting light with 'error'", async () => {
		const { scene, materials, mesh, gaps } = lightingScene();
		await checking(scene, 'error');
		const lamp = scene.createSpotLight({
			name: 'Lamp',
			position: [0, 2, 0],
			target: [0, 0, 0],
			range: 10,
			intensity: 1,
			angle: 0.5,
			castShadows: true,
		});
		scene.createAmbientLight({ intensity: 1 });
		scene.createMesh({
			name: 'Wall',
			mesh: mesh(2),
			material: materials.standard({ color: '#ffffff' }),
			receiveShadows: true,
		});
		gaps.set(lamp.id, 0.4);
		const error = scene.checkLighting() as EngineError;
		expect(error.code).toBe('E1439');
		expect(error.message).toContain('W1447');
		expect(error.message).toContain('"Lamp"');
		expect(warned).toEqual([]);
	});

	test('refuses a mode that is not a check with E1214', () => {
		const { scene } = lightingScene();
		expect(() => scene.setLightingCheck('loud' as never)).toThrow(
			`E1214: defineSketch() got the lightingCheck "loud": give 'warn', 'error' or 'off'.`,
		);
	});

	test('reads the scene again only after a change that can move a light path', async () => {
		const { scene, camera, materials, mesh, lightMap, environment } = lightingScene();
		await checking(scene, 'warn');
		const paint = materials.standard();
		const box = scene.createMesh({ name: 'Box', mesh: mesh(1), material: paint });
		const sun = scene.createDirectionalLight({ name: 'Sun' });
		const bulb = scene.createPointLight({ name: 'Bulb', range: 5 });
		const batch = scene.createInstances(mesh(1), 4, { material: paint });
		const walks = spyOn(scene, 'lightingCameras');
		scene.checkLighting();
		expect(walks).toHaveBeenCalledTimes(1);
		// Frames with no change, and changes that move no path, read nothing.
		for (let frame = 0; frame < 5; frame++) {
			box.setPosition(frame, 0, 0);
			sun.setPosition(0, frame, 0);
			box.setVisible(true);
			box.setLayers(1);
			paint.set({ roughness: frame / 5 });
			sun.setIntensity(1 + frame);
			sun.setColor(frame % 2 === 0 ? '#ffffff' : '#ffe0c0');
			batch.setActiveCount(4 - (frame % 3));
			scene.setEnvironment(null);
			expect(scene.checkLighting()).toBeUndefined();
		}
		expect(walks).toHaveBeenCalledTimes(1);
		// A material change rereads that material's row once, however often the sketch sets it.
		const stale = materials.lightingStale;
		paint.set({ roughness: 0.2 });
		paint.set({ roughness: 0.3 });
		expect(stale).toEqual([paint]);
		scene.checkLighting();
		expect(stale).toEqual([]);
		// Each change that can move a path reads the scene again.
		const map = lightMap('room');
		const changes = [
			() => box.setVisible(false),
			() => box.setVisible(true),
			() => box.setLayers(2),
			() => camera.setLayers(3),
			() => paint.set({ metalness: 1 }),
			() => box.setMaterial(materials.standard({ lightMap: map })),
			() => box.setMesh(mesh(2)),
			() => scene.setEnvironment(environment()),
			() => scene.createPointLight({ name: 'Lamp', range: 5 }),
			() => bulb.setCastShadows(true),
			() => bulb.setCastShadows(false),
			() => box.setCastShadows(true),
			() => box.setReceiveShadows(true),
			() => box.setBounds([0, 0, 0], 2),
			() => sun.setIntensity(0),
			() => sun.setIntensity(1),
			() => sun.setColor('#000000'),
			() => sun.setColor('#ffffff'),
			() => batch.setActiveCount(0),
			() => batch.setActiveCount(2),
			() => {
				(map as { live: boolean }).live = false;
				Texture.destroys++;
			},
			() => box.destroy(),
		];
		for (const [k, change] of changes.entries()) {
			const before = walks.mock.calls.length;
			change();
			scene.checkLighting();
			expect([k, walks.mock.calls.length]).toEqual([k, before + 1]);
		}
		walks.mockRestore();
	});

	test('watches no material while the check is off', async () => {
		const { scene, materials } = lightingScene();
		await checking(scene, 'off');
		const paint = materials.standard();
		paint.set({ roughness: 0.5 });
		expect(materials.lightingStale).toEqual([]);
	});

	test('lets a mesh of a destroyed material draw nothing and warn for nothing', async () => {
		const { scene, materials, mesh } = lightingScene();
		await checking(scene, 'warn');
		const paint = materials.standard();
		scene.createMesh({ name: 'Box', mesh: mesh(1), material: paint });
		const crate = scene.createMesh({ name: 'Crate', mesh: mesh(1), material: paint });
		crate.setMaterial(materials.unlit());
		paint.destroy();
		scene.checkLighting();
		expect(warned).toEqual([]);
		const report = await scene.lightingReport();
		expect(report.meshes.map((entry) => entry.name)).toEqual(['Crate']);
		expect(report.materials).toHaveLength(1);
	});
});

describe('the inspection channel', () => {
	test("answers the 'lighting' call with the scene's report", async () => {
		const { scene, materials, mesh } = lightingScene();
		scene.createMesh({ name: 'Box', mesh: mesh(1), material: materials.standard() });
		const channel = new DebugChannel({ scene } as unknown as DebugChannelHost);
		const answer = await channel.inspect('lighting', undefined);
		expect(answer).toEqual(await scene.lightingReport());
		expect(codes(answer as { warnings: { code: string; message: string }[] })).toEqual(['W1446']);
		await expect(channel.inspect('lights', undefined)).rejects.toThrow('info and lighting');
	});
});

/**
 * Runs `code` in a new process with the development checks on or off, after `prelude`, and gives
 * what it printed. The code reads the scenario module as `scenario`.
 */
function runIn(development: boolean, code: string, prelude = ''): string {
	const scenario = join(import.meta.dirname, 'lighting-scenario.ts');
	const run = Bun.spawnSync([
		process.execPath,
		'--define',
		`__NULL3D_DEV__=${development}`,
		'-e',
		`${prelude}\nconst scenario = await import(${JSON.stringify(scenario)});\n${code}`,
	]);
	if (run.exitCode !== 0) throw new Error(run.stderr.toString());
	return run.stdout.toString();
}

/** Runs the scenario with the development checks on or off, and gives what it found. */
const runScenario = (development: boolean) =>
	JSON.parse(
		runIn(development, 'console.log(JSON.stringify(await scenario.lightingRun()));'),
	) as LightingRun;

describe('a release build', () => {
	test("gives the whole report, checks with 'error', and warns for nothing with 'warn'", () => {
		const release = runScenario(false);
		const development = runScenario(true);
		expect(release.report).toEqual(development.report);
		expect(release.report.meshes.map((m) => [m.name, m.paths])).toEqual([
			['Wall', ['lightMap']],
			['Lamp', []],
			['Floor', ['lightMap']],
		]);
		expect(release.report.warnings.map((w) => w.code)).toEqual(['W1446', 'W1443']);
		expect(release.errors).toEqual({ warn: null, error: 'E1439', off: null });
		expect(release.warned).toEqual({ warn: [], error: [], off: [] });
		expect(development.errors).toEqual({ warn: null, error: 'E1439', off: null });
		expect(development.warned.warn).toHaveLength(2);
		expect(development.warned.off).toEqual([]);
	});

	test('runs the scenario in this process the same way', async () => {
		expect((await lightingRun()).report.meshes).toHaveLength(3);
	});
});

describe('the rules that load on first use', () => {
	test("give E1406 for a report and an 'error' check whose rules do not download, warn once and skip a 'warn' check, and load for nothing else", () => {
		// A plugin of the bundler fails every load of the rules' module.
		const prelude = `Bun.plugin({
	name: 'offline',
	setup(build) {
		build.onLoad({ filter: /scene[\\\\/]lighting\\.ts$/ }, () => {
			throw new Error('the network is down');
		});
	},
});`;
		const code = `const { scene } = scenario.lightingScene();
const failure = (error) => error.message;
const warned = [];
console.warn = (line) => warned.push(line);
const report = await scene.lightingReport().then(() => 'loaded', failure);
scene.setLightingCheck('error');
const check = await scene.prepareLighting().then(() => 'loaded', failure);
scene.setLightingCheck('warn');
const warn = await scene.prepareLighting().then(() => 'started', failure);
const after = scene.lightingMode;
scene.setLightingCheck('off');
const off = await scene.prepareLighting().then(() => 'started', failure);
console.log(JSON.stringify({ report, check, warn, after, off, warned }));`;
		type Outcome = Record<'report' | 'check' | 'warn' | 'after' | 'off', string> & {
			warned: string[];
		};
		const found = JSON.parse(runIn(true, code, prelude)) as Outcome;
		const release = JSON.parse(runIn(false, code, prelude)) as Outcome;
		expect(found.report).toStartWith(
			'E1406: the lighting rules did not download for scene.lightingReport(): ',
		);
		expect(found.report).toContain('the network is down');
		expect(found.check).toStartWith(
			'E1406: the lighting rules did not download for the lighting check: ',
		);
		expect(found.off).toBe('started');
		// A development build checks with 'warn': the start goes on, with one warning that gives the
		// cause, and the check is off. A release build does not check with 'warn', so it loads nothing.
		expect(found.warn).toBe('started');
		expect(found.after).toBe('off');
		expect(found.warned).toHaveLength(1);
		expect(found.warned[0]).toStartWith(
			"null3D: the scene's lighting check is skipped. E1406: the lighting rules did not download for the lighting check: ",
		);
		expect(found.warned[0]).toContain('the network is down');
		expect(release).toEqual({ ...found, after: 'warn', warned: [] });
	});
});
