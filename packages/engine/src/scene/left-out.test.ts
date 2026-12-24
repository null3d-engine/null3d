import { describe, expect, it } from 'bun:test';
import type { CoreGlue } from '../shared/core';
import { LEFT_OUT_PARTS, type LeftOutPart } from '../shared/left-out';
import { CoreMemory } from './memory';
import { Post } from './post';
import { Materials } from './resources';
import { Scene } from './scene';

/** What each call that turns a kind of lighting on does on an engine that left `parts` out. */
function calls(parts: readonly LeftOutPart[]) {
	const core = new CoreMemory({} as CoreGlue, new WebAssembly.Memory({ initial: 1 }));
	core.leftOut = parts;
	const on = <T>(prototype: T) => Object.assign(Object.create(prototype as object), { core }) as T;
	const scene = on(Scene.prototype);
	const post = on(Post.prototype) as unknown as Record<string, (...args: unknown[]) => void>;
	const values = new Float32Array(256);
	return {
		area_lights: [
			() => scene.createRectAreaLight({ range: 5 } as never),
			() => scene.createTubeLight({ range: 5 } as never),
		],
		environment: [
			() => scene.setEnvironment({} as never),
			() => scene.createReflectionProbe({} as never),
			() => scene.setLightProbeGrid({} as never),
		],
		screen_light: [() => post.setAo?.({}, values), () => post.setSsr?.({}, values)],
		shadow_catcher: [() => on(Materials.prototype).shadowCatcher()],
	} satisfies Record<LeftOutPart, (() => unknown)[]>;
}

/** The code of the error that `call` throws, or undefined. */
function codeOf(call: () => unknown): unknown {
	try {
		call();
	} catch (error) {
		return (error as { code?: unknown }).code;
	}
	return undefined;
}

describe('lighting that the page left out', () => {
	for (const part of LEFT_OUT_PARTS)
		it(`stops each call that turns ${part} on, and no call of the other kinds`, () => {
			for (const [kind, list] of Object.entries(calls([part])))
				for (const call of list)
					if (kind === part) expect(codeOf(call)).toBe('E1449');
					else expect(codeOf(call)).not.toBe('E1449');
		});
});
