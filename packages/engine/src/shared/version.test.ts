import { beforeEach, describe, expect, it } from 'bun:test';
import { otherVersion } from '../../../../tests/lib/other-version.ts';
import { EngineError, setErrorFixes } from '../errors/engine-error';
import { ERROR_FIXES } from '../errors/fixes';
import {
	checkAddonVersion,
	checkEngineVersion,
	checkPluginInterface,
	checkWorkerVersions,
	claimEngineBuild,
	hearAddonsEarly,
	PLUGIN_INTERFACE_VERSION,
	VERSION,
} from './version';

// The fix text is part of the message only when the thread holds the table, as a page that raised
// its first error does.
beforeEach(() => setErrorFixes(ERROR_FIXES));

describe('checkAddonVersion', () => {
	it('accepts an add-on of this engine version', () => {
		expect(() => checkAddonVersion('@null3d/demo', VERSION)).not.toThrow();
	});

	it('throws E1432, which names the add-on and both versions, and gives the fix', () => {
		const other = otherVersion(VERSION);
		let error: unknown;
		try {
			checkAddonVersion('@null3d/controls', other);
		} catch (caught) {
			error = caught;
		}
		expect(error).toBeInstanceOf(EngineError);
		const { code, message } = error as EngineError;
		expect(code).toBe('E1432');
		expect(message).toStartWith(
			`E1432: @null3d/controls ${other} was built for null3D ${other}, and this page runs null3D ${VERSION}. `,
		);
		expect(message).toContain(ERROR_FIXES.E1432);
		expect(message).toContain('/docs/errors/E1432.md');
	});
});

/** The error that an add-on's declaration throws, or undefined when it throws none. */
function thrownBy(
	range: { min: number; max: number },
	name = '@acme/splats',
): EngineError | undefined {
	try {
		checkPluginInterface(name, range);
	} catch (error) {
		return error as EngineError;
	}
	return undefined;
}

describe('checkPluginInterface', () => {
	it('starts the plugin interface at a whole version', () => {
		expect(Number.isInteger(PLUGIN_INTERFACE_VERSION)).toBe(true);
		expect(PLUGIN_INTERFACE_VERSION).toBeGreaterThanOrEqual(1);
	});

	it('accepts a test add-on built for the interface alone', () => {
		expect(
			thrownBy({ min: PLUGIN_INTERFACE_VERSION, max: PLUGIN_INTERFACE_VERSION }),
		).toBeUndefined();
	});

	it('accepts a test add-on whose range holds the interface', () => {
		const first = Math.max(1, PLUGIN_INTERFACE_VERSION - 2);
		expect(thrownBy({ min: first, max: PLUGIN_INTERFACE_VERSION })).toBeUndefined();
		expect(
			thrownBy({ min: PLUGIN_INTERFACE_VERSION, max: PLUGIN_INTERFACE_VERSION + 2 }),
		).toBeUndefined();
	});

	it('refuses a test add-on built for an interface above this engine, and names both', () => {
		const error = thrownBy({
			min: PLUGIN_INTERFACE_VERSION + 1,
			max: PLUGIN_INTERFACE_VERSION + 3,
		});
		expect(error).toBeInstanceOf(EngineError);
		const { code, message } = error as EngineError;
		expect(code).toBe('E1433');
		expect(message).toStartWith(
			`E1433: @acme/splats was built for plugin interface ${PLUGIN_INTERFACE_VERSION + 1} to ${PLUGIN_INTERFACE_VERSION + 3}, and this page has plugin interface ${PLUGIN_INTERFACE_VERSION} (null3D ${VERSION}). `,
		);
		expect(message).toContain(ERROR_FIXES.E1433);
		expect(message).toContain('/docs/errors/E1433.md');
	});

	it('names a range of one version once', () => {
		const error = thrownBy({
			min: PLUGIN_INTERFACE_VERSION + 1,
			max: PLUGIN_INTERFACE_VERSION + 1,
		});
		expect(error?.message).toStartWith(
			`E1433: @acme/splats was built for plugin interface ${PLUGIN_INTERFACE_VERSION + 1}, and this page has plugin interface ${PLUGIN_INTERFACE_VERSION} (null3D ${VERSION}). `,
		);
	});

	it('refuses a declaration that is no range of whole versions', () => {
		for (const range of [
			{ min: 2, max: 1 },
			{ min: 0, max: 2 },
			{ min: 1.5, max: 2 },
			{ min: Number.NaN, max: 2 },
		]) {
			const error = thrownBy(range);
			expect(error).toBeInstanceOf(EngineError);
			expect(error?.code).toBe('E1433');
			expect(error?.message).toStartWith('E1433: @acme/splats declares plugin interface versions');
		}
	});
});

describe('claimEngineBuild', () => {
	it('claims the thread for this build as the module loads', () => {
		const claimed = (globalThis as Record<symbol, string>)[Symbol.for('null3d.engineBuild')];
		expect(claimed).toBe(VERSION);
	});

	it('allows a second copy of the same version in one thread', () => {
		expect(() => claimEngineBuild(VERSION)).not.toThrow();
	});

	it('refuses another build in the thread, naming both versions and both caches', () => {
		const other = otherVersion(VERSION);
		let error: unknown;
		try {
			claimEngineBuild(other);
		} catch (caught) {
			error = caught;
		}
		expect(error).toBeInstanceOf(EngineError);
		const { code, message } = error as EngineError;
		expect(code).toBe('E1438');
		expect(message).toStartWith(
			`E1438: another engine build of null3D ${other} loaded in a thread that runs null3D ${VERSION}. `,
		);
		expect(message).toContain('node_modules/.vite');
		expect(message).toContain('node_modules/.cache/null3d-shaders');
		expect(message).toContain(ERROR_FIXES.E1438);
		expect(message).toContain('/docs/errors/E1438.md');
		// A refused build changes nothing, so the thread still runs the version it claimed.
		expect(() => claimEngineBuild(VERSION)).not.toThrow();
	});
});

describe('checkEngineVersion', () => {
	it('accepts a worker of this engine version', () => {
		expect(() => checkEngineVersion('the render worker', VERSION)).not.toThrow();
	});

	it('refuses a worker of another version, naming both versions and both caches', () => {
		const other = otherVersion(VERSION);
		let error: unknown;
		try {
			checkEngineVersion('the render worker', other);
		} catch (caught) {
			error = caught;
		}
		expect(error).toBeInstanceOf(EngineError);
		const { code, message } = error as EngineError;
		expect(code).toBe('E1438');
		expect(message).toStartWith(
			`E1438: the render worker runs null3D ${other}, and this page runs null3D ${VERSION}. `,
		);
		expect(message).toContain('node_modules/.vite');
		expect(message).toContain('node_modules/.cache/null3d-shaders');
		expect(message).toContain(ERROR_FIXES.E1438);
	});

	it('refuses a worker that reports no version, as an older parked worker does', () => {
		let error: unknown;
		try {
			checkEngineVersion('the render worker', undefined);
		} catch (caught) {
			error = caught;
		}
		expect(error).toBeInstanceOf(EngineError);
		const { code, message } = error as EngineError;
		expect(code).toBe('E1438');
		expect(message).toStartWith(
			'E1438: the render worker runs an older engine build that reports no version',
		);
	});
});

/** The error that `checkWorkerVersions` throws, or undefined when it throws none. */
function workerThrownBy(
	scriptVersion: string | undefined,
	coreVersion: string | undefined,
): EngineError | undefined {
	try {
		checkWorkerVersions('the sketch worker', scriptVersion, coreVersion);
	} catch (error) {
		return error as EngineError;
	}
	return undefined;
}

describe('checkWorkerVersions', () => {
	it('accepts a worker script and a core of this version', () => {
		expect(workerThrownBy(VERSION, VERSION)).toBeUndefined();
	});

	it('accepts a worker of this version that runs no core, as the render worker does', () => {
		expect(workerThrownBy(VERSION, undefined)).toBeUndefined();
	});

	it('refuses a worker script of another version even when its core matches', () => {
		// A stale script beside the page's new core is the case the core version alone misses.
		const other = otherVersion(VERSION);
		const error = workerThrownBy(other, VERSION);
		expect(error).toBeInstanceOf(EngineError);
		expect(error?.code).toBe('E1438');
		expect(error?.message).toStartWith(
			`E1438: the sketch worker runs null3D ${other}, and this page runs null3D ${VERSION}. `,
		);
		expect(error?.message).toContain('node_modules/.vite');
		expect(error?.message).toContain('node_modules/.cache/null3d-shaders');
	});

	it('refuses a core of another version even when the worker script matches', () => {
		const other = otherVersion(VERSION);
		const error = workerThrownBy(VERSION, other);
		expect(error).toBeInstanceOf(EngineError);
		expect(error?.code).toBe('E1438');
		expect(error?.message).toStartWith(
			`E1438: the sketch worker's core runs null3D ${other}, and this page runs null3D ${VERSION}. `,
		);
	});

	it('refuses a worker that reports no script version, as an older worker does', () => {
		const error = workerThrownBy(undefined, VERSION);
		expect(error).toBeInstanceOf(EngineError);
		expect(error?.code).toBe('E1438');
		expect(error?.message).toStartWith(
			'E1438: the sketch worker runs an older engine build that reports no version',
		);
	});
});

describe('hearAddonsEarly', () => {
	it('hands a runner the add-ons that loaded before it, then each later one, and none after it stops', () => {
		const early = hearAddonsEarly();
		checkAddonVersion('@null3d/controls', VERSION);
		const heard: string[] = [];
		const stop = early.hand((name) => heard.push(name));
		checkAddonVersion('@null3d/water', VERSION);
		stop();
		checkAddonVersion('@null3d/wind', VERSION);
		expect(heard).toEqual(['@null3d/controls', '@null3d/water']);
	});

	it('hears nothing more once it stops, for a runner that never asks', () => {
		const early = hearAddonsEarly();
		early.stop();
		checkAddonVersion('@null3d/controls', VERSION);
		const heard: string[] = [];
		early.hand((name) => heard.push(name))();
		expect(heard).toEqual([]);
	});
});
