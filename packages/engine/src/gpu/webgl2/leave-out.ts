// The lighting that a page leaves out of its materials' shaders (`createEngine`'s `leaveOut`), in
// GLSL. Each function that computes a left-out kind's light gets a body that gives what it gives
// while the frame has none of that kind, before the program compiles. The shader compiler writes a
// function that returns a structure as one that fills an `inout` parameter for each member, so such
// a function's new body sets each of those parameters.

import { blockEnd, type LeftOutPart, leftOutFunctions } from '../../shared/left-out';

/** The first `inout` parameter's answer where it is not the zero value of its type. */
const ANSWERS: Readonly<Record<string, string>> = { screen_read: 'NO_SCREEN_VALUES' };

/** The zero value of a GLSL type, or undefined for a type that has none here. */
function zero(type: string): string | undefined {
	if (type === 'bool') return 'false';
	if (type === 'float') return '0.0';
	if (type === 'int') return '0';
	if (type === 'uint') return '0u';
	const vector = /^([iub]?)vec([234])$/.exec(type);
	if (!vector) return undefined;
	const one = { '': '0.0', i: '0', u: '0u', b: 'false' }[vector[1] as '' | 'i' | 'u' | 'b'];
	return `${type}(${one})`;
}

/** The new body of the function whose head is `type name(params)`, or undefined. */
function answerOf(type: string, name: string, params: string): string | undefined {
	if (type !== 'void') {
		const value = zero(type);
		return value && `return ${value};`;
	}
	const lines: string[] = [];
	for (const param of params.split(',')) {
		const words = param.trim().split(/\s+/);
		if (words[0] !== 'inout' && words[0] !== 'out') continue;
		const value = lines.length === 0 && ANSWERS[name] ? ANSWERS[name] : zero(words.at(-2) ?? '');
		if (value === undefined) return undefined;
		lines.push(`${words.at(-1)} = ${value};`);
	}
	return lines.join('\n    ');
}

/** `source` without the code of `parts`. A shader that lacks a part's functions stays as it is. */
export function leaveOutGlsl(source: string, parts: readonly LeftOutPart[]): string {
	let text = source;
	for (const name of leftOutFunctions(parts)) {
		const head = new RegExp(
			`^(?:highp |mediump |lowp )?(\\w+) ${name}\\(([^)]*)\\) \\{$`,
			'm',
		).exec(text);
		if (!head) continue;
		const body = answerOf(head[1] as string, name, head[2] as string);
		if (body === undefined) continue;
		const open = head.index + head[0].length - 1;
		text = `${text.slice(0, open)}{\n    ${body}\n}${text.slice(blockEnd(text, open))}`;
	}
	return text;
}
