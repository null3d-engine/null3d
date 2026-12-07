import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { join } from 'node:path';
import { DebugChannel, type DebugChannelHost } from '../debug/channel';
import type { EngineError } from '../errors/engine-error';
import { setErrorFixes } from '../errors/engine-error';
import { ERROR_FIXES } from '../errors/fixes';
import type { LightingReportMesh } from './lighting';
import { type LightingRun, lightingRun, lightingScene, lightMapAddress } from './lighting-scenario';
import type { Texture } from './textures';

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

/** The codes of the report's warnings, each with the first words of its message. */
const codes = (report: { warnings: readonly { code: string; message: string }[] }) =>
	report.warnings.map((w) => w.code);

describe('the lighting report', () => {
	test('lists a light-mapped dielectric with its map, and the map in its material', () => {
		const { scene, materials, mesh, lightMap } = lightingScene();
		const plaster = materials.standard({ color: '#ffffff', lightMap: lightMap('room') });
		plaster.name = 'Plaster';
		scene.createMesh({ name: 'Wall', mesh: mesh(true), material: plaster });
		const report = scene.lightingReport();
		expect(report.environment).toEqual({ on: false, intensity: 0 });
		expect(report.probeGrid).toEqual({ on: false, intensity: 0 });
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

	test('gives a metal under a light map no path until an environment or a probe reaches it', () => {
		const { scene, materials, mesh, lightMap, environment } = lightingScene();
		const brass = materials.standard({
			color: '#c8a050',
			metalness: 1,
			lightMap: lightMap('room'),
		});
		brass.name = 'Brass';
		scene.createMesh({ name: 'Lamp', mesh: mesh(true), material: brass });
		let report = scene.lightingReport();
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
		report = scene.lightingReport();
		expect(report.environment.on).toBe(true);
		expect(report.environment.intensity).toBeCloseTo(0.8, 6);
		expect(meshOf(report.meshes, 'Lamp').paths).toEqual(['environment']);
		expect(report.warnings).toEqual([]);

		scene.setEnvironment(null);
		scene.createReflectionProbe({ box: { min: [-2, 0, -2], max: [2, 3, 2] } });
		report = scene.lightingReport();
		expect(report.environment.on).toBe(false);
		expect(report.reflectionProbes).toBe(1);
		expect(meshOf(report.meshes, 'Lamp').paths).toEqual(['reflectionProbe']);

		// A material that turns the probes' light off takes nothing from them.
		brass.set({ probeReflections: false });
		report = scene.lightingReport();
		expect(report.materials[0]?.probeReflections).toBe(false);
		expect(meshOf(report.meshes, 'Lamp').paths).toEqual([]);
		expect(codes(report)).toEqual(['W1446']);
	});

	test('lets a metalness map give a metal factor its diffuse color under a light map', () => {
		const { scene, materials, mesh, lightMap } = lightingScene();
		const metalRough = { handle: 90, uvSet: 0 } as unknown as Texture;
		const painted = materials.standard({
			metalness: 1,
			metalnessRoughnessMap: metalRough,
			lightMap: lightMap('room'),
		});
		scene.createMesh({ name: 'Crate', mesh: mesh(true), material: painted });
		const report = scene.lightingReport();
		expect(meshOf(report.meshes, 'Crate').paths).toEqual(['lightMap']);
		expect(report.warnings).toEqual([]);
	});

	test('gives a probe grid and fill lights to a dielectric and not to a metal', () => {
		const { scene, materials, mesh, probeGrid } = lightingScene();
		const steel = materials.standard({ metalness: 1 });
		const paint = materials.standard({ color: '#3060a0' });
		scene.createMesh({ name: 'Rail', mesh: mesh(false), material: steel });
		scene.createMesh({ name: 'Door', mesh: mesh(false), material: paint });
		scene.setLightProbeGrid(probeGrid());
		scene.createAmbientLight({ name: 'Fill' });
		const report = scene.lightingReport();
		expect(report.probeGrid).toEqual({ on: true, intensity: 1 });
		expect(meshOf(report.meshes, 'Door').paths).toEqual(['probeGrid', 'directLights']);
		expect(meshOf(report.meshes, 'Door').lights).toEqual(['Fill']);
		expect(meshOf(report.meshes, 'Rail').paths).toEqual([]);
		expect(meshOf(report.meshes, 'Rail').lights).toEqual([]);
		expect(codes(report)).toEqual(['W1446']);
		expect(report.warnings[0]?.message).toContain('"Rail"');
	});

	test('gives no probe grid path to a material that drops the diffuse light of the sky', () => {
		const { scene, materials, mesh, probeGrid, lightMap, environment } = lightingScene();
		const plaster = materials.standard({ environmentDiffuse: false });
		scene.createMesh({ name: 'Wall', mesh: mesh(true), material: plaster });
		scene.setLightProbeGrid(probeGrid());
		let report = scene.lightingReport();
		expect(report.materials[0]?.environmentDiffuse).toBe(false);
		expect(meshOf(report.meshes, 'Wall').paths).toEqual([]);
		expect(codes(report)).toEqual(['W1446']);
		expect(report.warnings[0]?.message).toContain('environmentDiffuse is false');

		// The light map gives the diffuse light, and the environment keeps its reflection.
		const baked = materials.standard({ environmentDiffuse: false, lightMap: lightMap('room') });
		scene.createMesh({ name: 'Floor', mesh: mesh(true), material: baked });
		scene.setEnvironment(environment());
		report = scene.lightingReport();
		expect(meshOf(report.meshes, 'Floor').paths).toEqual(['lightMap', 'environment']);
		expect(meshOf(report.meshes, 'Wall').paths).toEqual(['environment']);
		expect(report.warnings).toEqual([]);
	});

	test('names the envIntensity of 0 that leaves a dielectric black under an environment', () => {
		const { scene, materials, mesh, environment } = lightingScene();
		const matte = materials.standard({ envIntensity: 0 });
		scene.createMesh({ name: 'Crate', mesh: mesh(false), material: matte });
		scene.setEnvironment(environment());
		const report = scene.lightingReport();
		expect(report.materials[0]?.envIntensity).toBe(0);
		expect(meshOf(report.meshes, 'Crate').paths).toEqual([]);
		expect(report.warnings[0]?.message).toContain('envIntensity is 0');
		// A material without a name takes its place in the table.
		expect(report.warnings[0]?.message).toContain(`"material ${matte.place}"`);
	});

	test('gives an emissive mesh, an unlit mesh and a shadow catcher no warning', () => {
		const { scene, materials, mesh } = lightingScene();
		const glow = materials.standard({
			color: '#000000',
			emissive: '#ff8000',
			emissiveIntensity: 2,
		});
		const label = materials.unlit({ color: '#ffffff' });
		const catcher = materials.shadowCatcher();
		scene.createMesh({ name: 'Sign', mesh: mesh(false), material: glow });
		scene.createMesh({ name: 'Label', mesh: mesh(false), material: label });
		scene.createMesh({ name: 'Ground', mesh: mesh(false), material: catcher });
		const report = scene.lightingReport();
		expect(meshOf(report.meshes, 'Sign').paths).toEqual(['emissive']);
		expect(meshOf(report.meshes, 'Label').paths).toEqual(['unlit']);
		expect(meshOf(report.meshes, 'Ground').paths).toEqual([]);
		expect(report.materials.map((m) => m.kind)).toEqual(['standard', 'unlit', 'shadowCatcher']);
		expect(report.materials[0]?.emissiveStrength).toBeCloseTo(2, 6);
		expect(report.warnings).toEqual([]);
	});

	test('gives W1443 to a mesh that lacks the set of coordinates its light map reads', () => {
		const { scene, materials, mesh, lightMap } = lightingScene();
		const plaster = materials.standard({ lightMap: lightMap('room') });
		plaster.name = 'Plaster';
		scene.createMesh({ name: 'Floor', mesh: mesh(false), material: plaster });
		let report = scene.lightingReport();
		expect(meshOf(report.meshes, 'Floor').paths).toEqual([]);
		expect(codes(report)).toEqual(['W1443', 'W1446']);
		expect(report.warnings[0]?.message).toContain('"Floor"');
		expect(report.warnings[0]?.message).toContain('"Plaster"');
		expect(report.warnings[0]?.message).toContain('second set of texture coordinates');
		// A scene light gives the mesh a path; the mesh still reads its map in the wrong place.
		scene.createDirectionalLight({ name: 'Sun' });
		report = scene.lightingReport();
		expect(meshOf(report.meshes, 'Floor').paths).toEqual(['directLights']);
		expect(meshOf(report.meshes, 'Floor').lights).toEqual(['Sun']);
		expect(codes(report)).toEqual(['W1443']);
		// A map that reads the first set needs none.
		plaster.setMaps({ lightMap: lightMap('floor', 0) });
		report = scene.lightingReport();
		expect(codes(report)).toEqual([]);
		expect(meshOf(report.meshes, 'Floor').paths).toEqual(['lightMap', 'directLights']);
	});

	test('lists a hidden mesh as not visible, with no warning', () => {
		const { scene, materials, mesh } = lightingScene();
		const paint = materials.standard();
		const group = scene.createGroup({ name: 'Props' });
		const box = scene.createMesh({ name: 'Box', mesh: mesh(false), material: paint });
		const chair = scene.createMesh({ name: 'Chair', mesh: mesh(false), material: paint });
		chair.setParent(group);
		box.setVisible(false);
		group.setVisible(false);
		let report = scene.lightingReport();
		expect(report.meshes.map((m) => [m.name, m.visible])).toEqual([
			['Box', false],
			['Chair', false],
		]);
		expect(report.warnings).toEqual([]);
		// A mesh on no layer that a camera draws is not visible either.
		group.setVisible(true);
		chair.setLayers(1 << 3);
		report = scene.lightingReport();
		expect(meshOf(report.meshes, 'Chair').visible).toBe(false);
		expect(report.warnings).toEqual([]);
	});

	test('lights a mesh only from lights whose layers share a camera with it', () => {
		const { scene, camera, materials, mesh } = lightingScene();
		const paint = materials.standard();
		camera.setLayers(0b011);
		const prop = scene.createMesh({ name: 'Prop', mesh: mesh(false), material: paint });
		prop.setLayers(0b010);
		const lamp = scene.createPointLight({ name: 'Lamp', range: 10, layers: 0b100 });
		let report = scene.lightingReport();
		expect(meshOf(report.meshes, 'Prop').paths).toEqual([]);
		expect(codes(report)).toEqual(['W1446']);
		// A second view that draws layer 2 lets the lamp light that view, which does not draw the prop.
		const view = scene.createPerspectiveCamera({ name: 'Inset', layers: 0b100 });
		scene.createView({ camera: view, rect: [0, 0, 0.25, 0.25] });
		report = scene.lightingReport();
		expect(meshOf(report.meshes, 'Prop').paths).toEqual([]);
		// A lamp on a layer that the main camera draws lights the prop.
		lamp.setLayers(0b001);
		report = scene.lightingReport();
		expect(meshOf(report.meshes, 'Prop').paths).toEqual(['directLights']);
		expect(meshOf(report.meshes, 'Prop').lights).toEqual(['Lamp']);
		// So does a hidden lamp not.
		lamp.setVisible(false);
		expect(meshOf(scene.lightingReport().meshes, 'Prop').paths).toEqual([]);
	});

	test('lists each part of an instance batch, and the override material over every mesh', () => {
		const { scene, materials, mesh, lightMap } = lightingScene();
		const paint = materials.standard({ lightMap: lightMap('yard') });
		paint.name = 'Paint';
		scene.createInstances(mesh(true), 4, { material: paint });
		let report = scene.lightingReport();
		expect(report.meshes).toHaveLength(1);
		expect(report.meshes[0]?.slot).toBeNull();
		expect(report.meshes[0]?.paths).toEqual(['lightMap']);
		expect(report.meshes[0]?.name).toContain('instance batch');
		scene.createMesh({ name: 'Sign', mesh: mesh(true), material: paint });
		const flat = materials.unlit();
		flat.name = 'Flat';
		scene.overrideMaterial = flat;
		report = scene.lightingReport();
		expect(
			report.meshes.map((entry) => [entry.slot === null, entry.material, entry.paths]),
		).toEqual([
			[false, 'Flat', ['unlit']],
			[true, 'Flat', ['unlit']],
		]);
	});

	test('reads the light map intensity, its bake scale and the transparency', () => {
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
		scene.createMesh({ name: 'Pane', mesh: mesh(true), material: glass });
		scene.createMesh({ name: 'Leaf', mesh: mesh(false), material: leaf });
		const report = scene.lightingReport();
		expect(report.materials[0]?.lightMap).toMatchObject({ intensity: 0.5, scale: 4 });
		expect(report.materials[0]?.transparency).toEqual({
			blend: true,
			alphaTest: false,
			transmission: 0,
		});
		expect(report.materials[1]?.transparency.alphaTest).toBe(true);
		// A light map at intensity 0 gives no light.
		glass.set({ lightMapIntensity: 0 });
		expect(meshOf(scene.lightingReport().meshes, 'Pane').paths).toEqual([]);
	});

	test('gives JSON that survives a round trip', () => {
		const { scene, materials, mesh, lightMap } = lightingScene();
		scene.createMesh({
			name: 'Wall',
			mesh: mesh(false),
			material: materials.standard({ lightMap: lightMap('room') }),
		});
		const report = scene.lightingReport();
		expect(JSON.parse(JSON.stringify(report))).toEqual(report);
	});
});

describe('the lighting check', () => {
	test("warns once for each mesh and cause with 'warn'", () => {
		const { scene, materials, mesh, lightMap } = lightingScene();
		scene.setLightingCheck('warn');
		const plaster = materials.standard({ lightMap: lightMap('room') });
		plaster.name = 'Plaster';
		const floor = scene.createMesh({ name: 'Floor', mesh: mesh(false), material: plaster });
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
		scene.createMesh({ name: 'Step', mesh: mesh(true), material: materials.standard() });
		scene.checkLighting();
		expect(warned).toHaveLength(3);
		expect(warned[2]).toStartWith('null3D W1446: the mesh "Step"');
	});

	test("gives E1439 with 'error', naming the mesh, the material and the cause", () => {
		const { scene, materials, mesh, lightMap } = lightingScene();
		scene.setLightingCheck('error');
		const brass = materials.standard({ metalness: 1, lightMap: lightMap('room') });
		brass.name = 'Brass';
		scene.createMesh({ name: 'Lamp', mesh: mesh(true), material: brass });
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

	test("checks nothing with 'off'", () => {
		const { scene, materials, mesh } = lightingScene();
		scene.setLightingCheck('off');
		scene.createMesh({ name: 'Box', mesh: mesh(false), material: materials.standard() });
		expect(scene.checkLighting()).toBeUndefined();
		expect(warned).toEqual([]);
		// The report still finds the black mesh.
		expect(codes(scene.lightingReport())).toEqual(['W1446']);
	});

	test('refuses a mode that is not a check with E1214', () => {
		const { scene } = lightingScene();
		expect(() => scene.setLightingCheck('loud' as never)).toThrow('E1214');
	});

	test('reads the scene again only after a change that can move a light path', () => {
		const { scene, camera, materials, mesh, environment } = lightingScene();
		scene.setLightingCheck('warn');
		const paint = materials.standard();
		const box = scene.createMesh({ name: 'Box', mesh: mesh(false), material: paint });
		scene.createDirectionalLight({ name: 'Sun' });
		const walks = spyOn(scene, 'lightingCameras');
		scene.checkLighting();
		expect(walks).toHaveBeenCalledTimes(1);
		// Frames with no change, and changes that move no path, read nothing.
		for (let frame = 0; frame < 5; frame++) {
			box.setPosition(frame, 0, 0);
			box.setVisible(true);
			box.setLayers(1);
			paint.set({ roughness: frame / 5 });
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
		const changes = [
			() => box.setVisible(false),
			() => box.setVisible(true),
			() => box.setLayers(2),
			() => camera.setLayers(3),
			() => paint.set({ metalness: 1 }),
			() => box.setMaterial(materials.unlit()),
			() => box.setMesh(mesh(true)),
			() => scene.setEnvironment(environment()),
			() => scene.createPointLight({ name: 'Bulb', range: 5 }),
			() => box.destroy(),
		];
		for (const change of changes) {
			const before = walks.mock.calls.length;
			change();
			scene.checkLighting();
			expect(walks.mock.calls.length).toBe(before + 1);
		}
		walks.mockRestore();
	});

	test('watches no material while the check is off', () => {
		const { scene, materials } = lightingScene();
		scene.setLightingCheck('off');
		const paint = materials.standard();
		paint.set({ roughness: 0.5 });
		expect(materials.lightingStale).toEqual([]);
	});

	test('lets a mesh of a destroyed material draw nothing and warn for nothing', () => {
		const { scene, materials, mesh } = lightingScene();
		scene.setLightingCheck('warn');
		const paint = materials.standard();
		scene.createMesh({ name: 'Box', mesh: mesh(false), material: paint });
		const crate = scene.createMesh({ name: 'Crate', mesh: mesh(false), material: paint });
		crate.setMaterial(materials.unlit());
		paint.destroy();
		scene.checkLighting();
		expect(warned).toEqual([]);
		const report = scene.lightingReport();
		expect(report.meshes.map((entry) => entry.name)).toEqual(['Crate']);
		expect(report.materials).toHaveLength(1);
	});
});

describe('the inspection channel', () => {
	test("answers the 'lighting' call with the scene's report", async () => {
		const { scene, materials, mesh } = lightingScene();
		scene.createMesh({ name: 'Box', mesh: mesh(false), material: materials.standard() });
		const channel = new DebugChannel({ scene } as unknown as DebugChannelHost);
		const answer = await channel.inspect('lighting', undefined);
		expect(answer).toEqual(scene.lightingReport());
		expect(codes(answer as { warnings: { code: string; message: string }[] })).toEqual(['W1446']);
		await expect(channel.inspect('lights', undefined)).rejects.toThrow('info and lighting');
	});
});

/** Runs the scenario with the development checks on or off, and returns what it found. */
function runIn(development: boolean): LightingRun {
	const scenario = join(import.meta.dirname, 'lighting-scenario.ts');
	const code = `const { lightingRun } = await import(${JSON.stringify(scenario)});
console.log(JSON.stringify(lightingRun()));`;
	const run = Bun.spawnSync([
		process.execPath,
		'--define',
		`__NULL3D_DEV__=${development}`,
		'-e',
		code,
	]);
	if (run.exitCode !== 0) throw new Error(run.stderr.toString());
	return JSON.parse(run.stdout.toString()) as LightingRun;
}

describe('a release build', () => {
	test("gives the whole report, checks with 'error', and warns for nothing with 'warn'", () => {
		const release = runIn(false);
		const development = runIn(true);
		expect(release.report).toEqual(development.report);
		expect(release.report.meshes.map((m) => [m.name, m.paths])).toEqual([
			['Wall', ['lightMap']],
			['Lamp', []],
			['Floor', []],
		]);
		expect(release.report.warnings.map((w) => w.code)).toEqual(['W1446', 'W1443', 'W1446']);
		expect(release.errors).toEqual({ warn: null, error: 'E1439', off: null });
		expect(release.warned).toEqual({ warn: [], error: [], off: [] });
		expect(development.errors).toEqual({ warn: null, error: 'E1439', off: null });
		expect(development.warned.warn).toHaveLength(3);
		expect(development.warned.off).toEqual([]);
	});

	test('runs the scenario in this process the same way', () => {
		expect(lightingRun().report.meshes).toHaveLength(3);
	});
});
