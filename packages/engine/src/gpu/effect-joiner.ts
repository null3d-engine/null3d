// Joins custom effects' pieces into a host's builds, for one GPU path, as text. The thread that
// draws loads this module the first time a group of effects or a fold needs its shader
// (`effect-join.ts`), so pages without joined effects never download it.
//
// A join puts every member's items before the host's `effect_chain`, each item that two members
// share once, and writes in the chain's place a chain that calls each member's run function with
// the color that the member before it returned and the member's slot, the place of its uniform
// block. A tone curve's items that no member holds, and a call to it, take the place of the final
// pass's `tone_curve_hook`, which follows the chain. Only text moves, so a join takes about as long
// as copying the shader.

import { PERMUTATION_DEPTH_MULTISAMPLED } from '../generated/gpu';
import type { ShaderVariant, ShaderVariants } from '../generated/shaders';
import type { GlslPiece, JoinMember, PieceBuilds, ShaderPiece, WgslPiece } from './effect-join';

/** The name of a build's DEPTH_MULTISAMPLED twin, as the shader build names builds. */
const MULTISAMPLED_SUFFIX = '_depth_multisampled';

/**
 * The colour that a host's `EffectInput` holds, which the chain threads from member to member.
 */
const GLSL_COLOR = 'chain_color';

/**
 * The members of a host's `EffectInput` after the colour, in the order both hosts declare them,
 * with the names the chain's GLSL gives them. The WebGL2 build turns every structure parameter
 * into one parameter for each member (`flatten.rs`, which the Adreno 619's driver needs), so that
 * build has no `EffectInput` at all and the chain carries the members themselves. A GLSL call is
 * positional, so the chain's own names serve, and a piece's run takes the same members in the same
 * order, followed by the slot.
 * The members follow the structure: a member added there, moved or given another type must be
 * added, moved or retyped here too. The shader crate's join tests (`tests/pieces.rs`) run this
 * joiner on the built hosts, and fail when a chain's call does not fit the run function it calls.
 */
const GLSL_INPUT: readonly (readonly [type: string, name: string])[] = [
	['vec4', GLSL_COLOR],
	['vec2', 'chain_uv'],
	['vec2', 'chain_pixel'],
	['vec2', 'chain_size'],
	['float', 'chain_time'],
	['uint', 'chain_layer'],
];

/**
 * The builds of a host joined with `members`, in order, and with `curve` where the host has the
 * tone curve's hook, for `target`. Each of the host's builds for the target gives one build, and
 * on WebGPU a DEPTH_MULTISAMPLED twin when a member reads depth.
 */
export function joinShaders(
	host: ShaderVariants,
	members: readonly JoinMember[],
	curve: PieceBuilds | undefined,
	target: 'wgsl' | 'glsl',
): ShaderVariants {
	const joined: Record<string, ShaderVariant> = {};
	for (const [name, build] of Object.entries(host)) {
		if (build.permutation !== 0 || !build[target]) continue;
		const multisampled =
			target === 'wgsl' && members.some((m) => m.pieces[name + MULTISAMPLED_SUFFIX]);
		for (const twin of multisampled ? [false, true] : [false]) {
			const pieceOf = (pieces: PieceBuilds): ShaderPiece => {
				const piece = (twin && pieces[name + MULTISAMPLED_SUFFIX]) || pieces[name];
				if (!piece) throw new Error(`an effect has no piece for the host's build ${name}`);
				return piece;
			};
			const pieces = members.map((member) => ({
				piece: pieceOf(member.pieces),
				slot: member.slot,
			}));
			const curvePiece = curve ? pieceOf(curve) : undefined;
			const permutation = twin ? PERMUTATION_DEPTH_MULTISAMPLED : 0;
			joined[twin ? name + MULTISAMPLED_SUFFIX : name] =
				target === 'wgsl'
					? joinWgsl(build, pieces, curvePiece, permutation)
					: joinGlsl(build, pieces, curvePiece, permutation);
		}
	}
	return joined;
}

/** A member's piece of one build, and its slot. */
interface Placed {
	readonly piece: ShaderPiece;
	readonly slot: number;
}

function joinWgsl(
	build: ShaderVariant,
	members: readonly Placed[],
	curve: ShaderPiece | undefined,
	permutation: number,
): ShaderVariant {
	const wgsl = build.wgsl as NonNullable<ShaderVariant['wgsl']>;
	const pieces = members.map(({ piece, slot }) => ({ piece: piece.wgsl as WgslPiece, slot }));
	let chain = 'fn effect_chain(start: EffectInput) -> vec4<f32> {\n    var link = start;\n';
	for (const { piece, slot } of pieces) chain += `    link.color = ${piece.run}(link, ${slot}u);\n`;
	chain += '    return link.color;\n}\n';
	const hook = (run: string) =>
		`fn tone_curve_hook(color: vec3<f32>) -> vec3<f32> {\n    return saturate(${run}(color));\n}\n`;
	const items = pieces.flatMap(({ piece }) => piece.items);
	const source = withPieces(wgsl.source, items, chain, curve?.wgsl, hook);
	return { permutation, wgsl: { source, pipelines: wgsl.pipelines }, glsl: null };
}

function joinGlsl(
	build: ShaderVariant,
	members: readonly Placed[],
	curve: ShaderPiece | undefined,
	permutation: number,
): ShaderVariant {
	const programs = build.glsl as NonNullable<ShaderVariant['glsl']>;
	const program = programs.main;
	if (!program) throw new Error("a host's GLSL build has no main program");
	const pieces = members.map(({ piece, slot }) => ({ piece: piece.glsl as GlslPiece, slot }));
	const added: GlslPiece[] = pieces.map(({ piece }) => piece);
	if (curve?.glsl) added.push(curve.glsl);
	// The chain carries the input's members, not the structure: the WebGL2 build flattens the
	// structure away, so a chain that named `EffectInput` would not build there.
	const parameters = GLSL_INPUT.map(([type, name]) => `${type} ${name}`).join(', ');
	const unchanged = GLSL_INPUT.slice(1)
		.map(([, name]) => name)
		.join(', ');
	let chain = `vec4 effect_chain(${parameters}) {\n    vec4 link = ${GLSL_COLOR};\n`;
	for (const { piece, slot } of pieces)
		chain += `    link = ${piece.run}(link, ${unchanged}, ${slot}u);\n`;
	chain += '    return link;\n}\n';
	const hook = (run: string) =>
		`vec3 tone_curve_hook(vec3 color) {\n    return clamp(${run}(color), vec3(0.0), vec3(1.0));\n}\n`;
	const items = pieces.flatMap(({ piece }) => piece.items);
	const source = withPieces(program.fragment.source, items, chain, curve?.glsl, hook);
	const fragment = {
		source,
		uniformBlocks: merged(program.fragment.uniformBlocks, added, (p) => p.uniformBlocks),
		textures: merged(program.fragment.textures, added, (p) => p.textures),
	};
	return { permutation, wgsl: null, glsl: { main: { vertex: program.vertex, fragment } } };
}

/**
 * A host's `source` with the members' `items` and `chain` in place of its `effect_chain`, and with
 * the curve's items and the `hook` that calls its run function in place of its `tone_curve_hook`.
 * Each item is written once: the final pass defines the chain before the hook, so an item that the
 * curve shares with a member stays before the chain only, where the curve's own items after it can
 * call it. The shader crate's join tests (`tests/pieces.rs`) run this joiner on the built final
 * pass, and fail when the GLSL defines a function twice or calls it before its definition.
 */
function withPieces(
	source: string,
	items: readonly string[],
	chain: string,
	curve: WgslPiece | null | undefined,
	hook: (run: string) => string,
): string {
	const chained = replaceFunction(source, 'effect_chain', items, chain);
	if (!curve) return chained;
	const written = new Set(items);
	const own = curve.items.filter((item) => !written.has(item));
	return replaceFunction(chained, 'tone_curve_hook', own, hook(curve.run));
}

/**
 * A host's blocks or textures with those that pieces add, by name: a piece's entry takes the place
 * of the host's entry of the same name, as for a texture that the piece samples with a sampler.
 */
function merged<T extends { readonly name: string }>(
	own: readonly T[],
	pieces: readonly GlslPiece[],
	of: (piece: GlslPiece) => readonly T[],
): T[] {
	const byName = new Map(own.map((entry) => [entry.name, entry]));
	for (const piece of pieces) for (const entry of of(piece)) byName.set(entry.name, entry);
	return [...byName.values()];
}

/**
 * `source` with its top-level function `name` replaced by `items`, each once and in order, and
 * then `replacement`. naga starts a top-level function's line at its first column, and indents
 * every call, so the definition is the one line that starts unindented and names `name(`.
 */
export function replaceFunction(
	source: string,
	name: string,
	items: readonly string[],
	replacement: string,
): string {
	const call = ` ${name}(`;
	let start = 0;
	for (;;) {
		const at = source.indexOf(call, start);
		if (at < 0) throw new Error(`the host's shader has no function ${name}`);
		const line = source.lastIndexOf('\n', at) + 1;
		const first = source.charCodeAt(line);
		// A space, a tab or a closing brace starts an indented or a nested line.
		if (first !== 32 && first !== 9 && first !== 125) {
			const open = source.indexOf('{', at);
			let depth = 0;
			for (let k = open; k < source.length; k++) {
				const c = source.charCodeAt(k);
				if (c === 123) depth++;
				else if (c === 125 && --depth === 0) {
					const end = source.indexOf('\n', k);
					const after = end < 0 ? source.length : end + 1;
					return (
						source.slice(0, line) +
						unique(items).join('\n') +
						'\n' +
						replacement +
						source.slice(after)
					);
				}
			}
			throw new Error(`the host's function ${name} does not close`);
		}
		start = at + call.length;
	}
}

/** The items, each once, in the order of their first place. */
function unique(items: readonly string[]): string[] {
	return [...new Set(items)];
}
