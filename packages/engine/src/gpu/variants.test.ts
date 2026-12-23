import { afterEach, describe, expect, it } from 'bun:test';
import {
	holdsVariant,
	listedWord,
	MissingShaderError,
	MissingVariantError,
	missingShader,
	missingShaderError,
	missingVariant,
	receiveMissingVariants,
	receiveUnavailableShaders,
	recordPermutations,
	reportMissingVariant,
	reportPermutations,
	reportUnavailableShader,
	stopRecordingPermutations,
	variantFor,
} from './variants';

/** A shader's variants: the word without bits, a device-fixed bit, and the vertex color bit. */
const variants = {
	plain: { permutation: 0, wgsl: { source: 'plain' }, glsl: null },
	tone_map: { permutation: 2, wgsl: { source: 'tone map' }, glsl: null },
	vertex_color: { permutation: 4, wgsl: { source: 'vertex color' }, glsl: null },
} as unknown as Parameters<typeof variantFor>[0];

afterEach(() => {
	// A recording that a test leaves running collects the words of later tests' lookups.
	stopRecordingPermutations();
	receiveMissingVariants();
	receiveUnavailableShaders();
});

describe('the live recording sink', () => {
	it('hears each new word as the drawing thread finds it, once', () => {
		const heard: number[] = [];
		recordPermutations((word) => heard.push(word));
		variantFor(variants, 4, 'wgsl');
		variantFor(variants, 4, 'wgsl');
		variantFor(variants, 2, 'wgsl');
		expect(heard).toEqual([4, 0]);
	});
});

describe('listedWord', () => {
	it('leaves out the bits that a device fixes', () => {
		expect(listedWord(4)).toBe(4);
		// The tone mapping bit belongs to the device, so it leaves the word.
		expect(listedWord(2)).toBe(0);
	});
});

describe('a missing variant', () => {
	it('carries the word as a list writes it', () => {
		const error = new MissingVariantError(0x124, 'the list lacks a word');
		expect(error).toBeInstanceOf(Error);
		expect(error.word).toBe(0x124);
	});

	it('reaches the sink that the drawing thread sets', () => {
		const heard: [string, number][] = [];
		receiveMissingVariants((pipeline, word) => heard.push([pipeline, word]));
		reportMissingVariant('engine template 7', 0x124);
		expect(heard).toEqual([['engine template 7', 0x124]]);
	});
});

describe('a shader file that did not load', () => {
	it('reaches the sink that the drawing thread sets, with the pipeline and the reason', () => {
		const heard: [string, string][] = [];
		receiveUnavailableShaders((pipeline, reason) => heard.push([pipeline, reason]));
		reportUnavailableShader('engine template 7', 'the download failed');
		expect(heard).toEqual([['engine template 7', 'the download failed']]);
	});
});

describe('variantFor', () => {
	it('records each word that a pipeline asks for, once, in order', () => {
		recordPermutations();
		variantFor(variants, 4, 'wgsl');
		variantFor(variants, 2, 'wgsl');
		variantFor(variants, 4, 'wgsl');
		// The tone mapping bit is fixed by the device, so it leaves the recorded word.
		expect(stopRecordingPermutations()).toEqual([0, 4]);
	});

	it('records nothing when no recording runs', () => {
		variantFor(variants, 0, 'wgsl');
		expect(stopRecordingPermutations()).toEqual([]);
	});

	it('reports each word that a pipeline finds once, as a recording lists it', () => {
		const reported: number[] = [];
		reportPermutations((word) => reported.push(word));
		variantFor(variants, 4, 'wgsl');
		variantFor(variants, 2, 'wgsl');
		variantFor(variants, 4, 'wgsl');
		// A word that no variant holds reaches the caller's error, not the report.
		variantFor(variants, 8, 'wgsl');
		expect(reported).toEqual([4, 0]);
		// A new start reports every word again, for the page that it serves.
		reportPermutations((word) => reported.push(word));
		variantFor(variants, 4, 'wgsl');
		expect(reported).toEqual([4, 0, 4]);
		reportPermutations(() => {});
	});

	it('records the word that the pipeline asked for, where a backend draws it with another variant', () => {
		recordPermutations();
		expect(variantFor(variants, 4, 'wgsl', 0)?.permutation).toBe(4);
		expect(stopRecordingPermutations()).toEqual([0]);
	});

	it('finds whether a loaded module holds a variant, and records nothing', () => {
		recordPermutations();
		expect(holdsVariant(variants, 4, 'wgsl')).toBe(true);
		expect(holdsVariant(variants, 8, 'wgsl')).toBe(false);
		expect(holdsVariant(variants, 4, 'glsl')).toBe(false);
		expect(stopRecordingPermutations()).toEqual([]);
	});

	it('leaves a miss to the caller that waited for every module', () => {
		// A build that loads on first use is absent until its module arrives, so the lookup reports
		// the miss rather than throwing while another module may still hold the build.
		expect(variantFor(variants, 8, 'wgsl')).toBeUndefined();
	});
});

describe('missingVariant', () => {
	it('names the word that a full set has no build for', () => {
		expect(missingVariant(8, false)).toContain('0x8');
		expect(missingVariant(8, false)).toContain('has no variant');
	});

	it('names the word to add to a list, as the list writes it, without the bits a device fixes', () => {
		const message = missingVariant(0x10 | 2 | 8192, true);
		expect(message).toContain('asks for 0x00000010, which the list lacks');
		expect(message).toContain('bunx @null3d/cli shaders record');
	});
});

describe('missingShader', () => {
	it('names the engine pass whose shader a full set lacks', () => {
		expect(missingShader('culling', 0, false)).toBe(
			"the device's shader modules have no culling shader",
		);
	});

	it('names the word that a list lacks for an engine pass', () => {
		const message = missingShader('culling', 0, true);
		expect(message).toStartWith('the culling shader is missing');
		expect(message).toContain('asks for 0x00000000, which the list lacks');
	});

	it('makes an error that carries the shader name and the word that a list writes', () => {
		const error = missingShaderError('skinning', 2 | 16, true);
		expect(error).toBeInstanceOf(MissingShaderError);
		expect(error.shader).toBe('skinning');
		// The tone mapping bit belongs to the device, so it leaves the word.
		expect(error.word).toBe(16);
		expect(error.message).toContain('the skinning shader is missing');
	});

	it('makes an error with the word itself when no list narrows the set', () => {
		const error = missingShaderError('culling', 16, false);
		expect(error.word).toBe(16);
		expect(error.message).toBe("the device's shader modules have no culling shader");
	});
});
