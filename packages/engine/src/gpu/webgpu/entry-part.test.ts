import { describe, expect, it } from 'bun:test';
import { entryPart } from './entry-part';

/** A module as naga writes it, whose vertex entry point holds `more` between its first lines. */
const written = (more = '', numbers = [1, 2]) => `struct VertexOut {
    @builtin(position) clip: vec4<f32>,
    @location(0) uv: vec2<f32>,
}

struct Row {
    offset: vec4<f32>,
}

@id(1000) override position_scale: f32 = 1f;
const UNUSED: u32 = 4u;
const BRIGHT: f32 = 0.5f;

@group(0) @binding(0)
var<uniform> row: Row;
@group(1) @binding(0)
var map: texture_2d<f32>;
@group(1) @binding(1)
var map_sampler: sampler;
var<private> tint: vec4<f32>;

fn place(at_${numbers[0]}: vec2<f32>) -> vec4<f32> {
    return vec4<f32>(at_${numbers[0]} * position_scale, 0f, 1f) + row.offset;
}

fn shade(uv_${numbers[1]}: vec2<f32>) -> vec4<f32> {
    let _e3 = textureSample(map, map_sampler, uv_${numbers[1]});
    return _e3 * BRIGHT * tint;
}

@vertex
fn vs(@location(0) at: vec2<f32>) -> VertexOut {
${more}    let _e2 = place(at);
    return VertexOut(_e2, at);
}

@fragment
fn fs(in: VertexOut) -> @location(0) vec4<f32> {
    tint = vec4(1f);
    let _e4 = shade(in.uv);
    return _e4;
}

@fragment
fn fs_mask(in_1: VertexOut) -> @location(0) vec4<f32> {
    return vec4(BRIGHT);
}
`;

/** The names that `text` declares at the margin, with their attributes' lines left out. */
const names = (text: string) =>
	Array.from(
		text.matchAll(/^(?:@id\(\d+\) )?(?:fn|struct|const|override|var(?:<[^>]*>)?) (\w+)/gm),
		(found) => found[1],
	);

describe('the part of a module that an entry point uses', () => {
	it('holds what the entry point names at any depth, with attributes, and nothing else', () => {
		expect(names(entryPart(written(), 'vs'))).toEqual([
			'VertexOut',
			'Row',
			'position_scale',
			'row',
			'place',
			'vs',
		]);
		const pixel = entryPart(written(), 'fs');
		expect(names(pixel)).toEqual([
			'VertexOut',
			'BRIGHT',
			'map',
			'map_sampler',
			'tint',
			'shade',
			'fs',
		]);
		expect(pixel).toContain('@group(1) @binding(1)\nvar map_sampler: sampler;');
		expect(pixel).toContain('@fragment\nfn fs(');
		expect(names(entryPart(written(), 'fs_mask'))).toEqual(['VertexOut', 'BRIGHT', 'fs_mask']);
	});

	it('stays the same, byte for byte, when a line joins the code of another entry point', () => {
		const more = '    var at_1: vec2<f32> = at;\n    at_1.x = 0.25f;\n';
		for (const entry of ['fs', 'fs_mask'])
			expect(entryPart(written(more, [2, 3]), entry)).toBe(entryPart(written(), entry));
		expect(entryPart(written(more, [2, 3]), 'vs')).not.toBe(entryPart(written(), 'vs'));
	});

	it('numbers repeated names again without joining two of them', () => {
		const source = `fn mix_7(a_9: f32, a_12: f32) -> f32 {
    return a_9 - a_12;
}

@fragment
fn fs() -> @location(0) vec4<f32> {
    let _e1 = mix_7(1f, 2f);
    return vec4(_e1);
}
`;
		const part = entryPart(source, 'fs');
		expect(part).toContain('fn mix_0(a_1: f32, a_2: f32) -> f32 {\n    return a_1 - a_2;');
		expect(part).toContain('let _e1 = mix_0(1f, 2f);');
	});

	it('keeps directives', () => {
		const source = `enable f16;\n\n${written()}`;
		expect(entryPart(source, 'fs').startsWith('enable f16;\n')).toBe(true);
	});

	it('gives a module back whole that it cannot read for sure', () => {
		const whole = written();
		const sources = [
			// A line at the margin that names nothing, and a name that comes twice.
			`${whole}\n// A note.\n`,
			`${whole}\nconst_assert BRIGHT < 1f;\n`,
			`${whole}\nconst BRIGHT: f32 = 1f;\n`,
			// An item that another starts within, and a line of a function at the margin.
			`${whole}\nconst LONG: f32 =\nconst SHORT: f32 = 1f;\n`,
			whole.replace('    tint = vec4(1f);', 'tint = vec4(1f);'),
			`${whole}\n@fragment\n`,
		];
		for (const source of sources) expect(entryPart(source, 'fs')).toBe(source);
		expect(entryPart(whole, 'main')).toBe(whole);
		expect(entryPart(whole, 'fs')).not.toBe(whole);
	});
});
