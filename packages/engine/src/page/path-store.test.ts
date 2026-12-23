import { afterEach, describe, expect, it, setSystemTime } from 'bun:test';
import { VERSION } from '../shared/version';
import type { CapabilityReport } from './capabilities';
import { type PageMemory, PathStore, pathConditions, refusedBefore } from './path-store';

const SCENE = 'https://example.com/sketch-AAAA.js';
const CHROME = 'Mozilla/5.0 (Linux; Android 10; K) Chrome/152.0.0.0 Mobile';

/** A localStorage stand-in that keeps its items in a map, or refuses every call when `blocked`. */
function memoryStorage(blocked = false) {
	const items = new Map<string, string>();
	const refuse = () => {
		throw new Error('SecurityError');
	};
	const storage = {
		getItem: (key: string) => (blocked ? refuse() : (items.get(key) ?? null)),
		setItem: (key: string, value: string) => (blocked ? refuse() : void items.set(key, value)),
		removeItem: (key: string) => (blocked ? refuse() : void items.delete(key)),
	};
	return { items, storage: storage as unknown as Storage };
}

const report = (vendor: string) =>
	({
		webgpu: { adapterInfo: { vendor }, coreFeaturesAndLimits: false },
	}) as unknown as CapabilityReport;

const CONDITIONS = pathConditions(report('arm'), CHROME);

/** The message of a shader that Arm's compiler refuses at each start, and of one that may pass. */
const LASTS =
	"E1309: the GPU refused a shader of the engine, engine template mesh lit: Program compilation failed: 0:921: S0032: no default precision defined for variable 'vec3[9]'.";
const MAY_PASS =
	'E1309: the GPU refused a shader of the engine, engine template mesh lit: Vertex module is not valid.';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const wait = (ms: number) => setSystemTime(Date.now() + ms);

/** The loads of pages, each with the time that it began. */
let loads = 0;

/** A new load of a page, which gives the store of one start of `scene` and what that start reads. */
function pageLoad(storage: Storage | null, conditions = CONDITIONS) {
	const page: PageMemory = {};
	const load = ++loads;
	return (scene = SCENE) => {
		const store = new PathStore(scene, conditions, storage, page, load);
		return { store, refusal: store.read() };
	};
}

/** What a start in a page that loads now reads. */
const visit = (storage: Storage | null, conditions?: string) =>
	pageLoad(storage, conditions)().refusal;

afterEach(() => {
	setSystemTime();
});

describe('the memory of the page', () => {
	it('gives WebGL2 to the next start in the page, for any refusal that ended a start', () => {
		for (const storage of [memoryStorage().storage, memoryStorage(true).storage, null]) {
			const start = pageLoad(storage);
			expect(start().store.fail(MAY_PASS, true)).toBe('page');
			expect(start().refusal).toBe(MAY_PASS);
			expect(start('https://example.com/other.js').refusal).toBe(MAY_PASS);
			// It ends with the page, and one failure that may pass changes no later visit.
			expect(visit(storage)).toBeUndefined();
		}
	});

	it('keeps WebGPU after a refusal that only left objects out, unless it is known to last', () => {
		const start = pageLoad(null);
		expect(start().store.fail(MAY_PASS, false)).toBeUndefined();
		expect(start().refusal).toBeUndefined();
		expect(start().store.fail(LASTS, false)).toBe('page');
		expect(start().refusal).toBe(LASTS);
	});
});

describe('the note for the site', () => {
	it('comes at once for a text of the compiler that is known to last, for each scene', () => {
		const { items, storage } = memoryStorage();
		expect(pageLoad(storage)().store.fail(LASTS, true)).toBe('site');
		wait(300 * DAY);
		expect(visit(storage)).toBe(LASTS);
		// A new build of the game has another address, and finds the same note.
		expect(pageLoad(storage)('https://example.com/sketch-BBBB.js').refusal).toBe(LASTS);
		expect(items.size).toBe(1);
	});

	it('needs a second refusal in another page load, some minutes later, for any other reason', () => {
		const { storage } = memoryStorage();
		const first = pageLoad(storage);
		const { store } = first();
		expect([store.fail(MAY_PASS, true), store.fail(MAY_PASS, true)]).toEqual(['page', 'page']);
		// The same page, however much later.
		wait(60 * MINUTE);
		expect(first().store.fail(MAY_PASS, true)).toBe('page');
		// Another page load counts by the time of the first refusal.
		expect(visit(storage)).toBeUndefined();
		expect(pageLoad(storage)().store.fail(MAY_PASS, true)).toBe('site');
		expect(visit(storage)).toBe(MAY_PASS);
	});

	it('does not come from page loads that follow each other at once', () => {
		const { storage } = memoryStorage();
		for (const after of [0, 1, 4, 4]) {
			wait(after * MINUTE);
			expect(pageLoad(storage)().store.fail(MAY_PASS, true)).toBe('page');
		}
		wait(MINUTE);
		expect(pageLoad(storage)().store.fail(MAY_PASS, true)).toBe('site');
	});

	it('counts a second refusal that comes after the first frame', () => {
		const { storage } = memoryStorage();
		pageLoad(storage)().store.fail(MAY_PASS, false);
		wait(DAY);
		const { store } = pageLoad(storage)();
		store.drew();
		expect(store.fail(MAY_PASS, false)).toBe('site');
	});

	it('loses its suspicion when the scene that failed draws, and not when another does', () => {
		const { items, storage } = memoryStorage();
		const { store } = pageLoad(storage)();
		store.fail(MAY_PASS, true);
		// The start that failed does not clear its own suspicion.
		store.drew();
		pageLoad(storage)('https://example.com/menu.js').store.drew();
		expect(items.size).toBe(1);
		pageLoad(storage)().store.drew();
		expect(items.size).toBe(0);
		wait(DAY);
		expect(pageLoad(storage)().store.fail(MAY_PASS, true)).toBe('page');
	});

	it('turns into a suspicion again after a week, unless its text is known to last', () => {
		const { storage } = memoryStorage();
		pageLoad(storage)().store.fail(MAY_PASS, true);
		wait(DAY);
		pageLoad(storage)().store.fail(MAY_PASS, true);
		wait(6 * DAY);
		expect(visit(storage)).toBe(MAY_PASS);
		wait(2 * DAY);
		const next = pageLoad(storage)();
		expect(next.refusal).toBeUndefined();
		expect(next.store.fail(MAY_PASS, true)).toBe('site');
	});

	it('is forgotten with a new browser or a new version of the engine, and on another GPU', () => {
		expect(CONDITIONS).toContain(VERSION);
		const others = [
			pathConditions(report('arm'), CHROME.replace('152', '153')),
			CONDITIONS.replace(VERSION, '999.0.0'),
			pathConditions(report('qualcomm'), CHROME),
		];
		for (const other of others)
			for (const reason of [LASTS, MAY_PASS]) {
				const { items, storage } = memoryStorage();
				pageLoad(storage)().store.fail(reason, true);
				wait(DAY);
				const next = pageLoad(storage, other)();
				expect(next.refusal).toBeUndefined();
				expect(items.size).toBe(0);
				expect(next.store.fail(MAY_PASS, true)).toBe('page');
			}
	});

	it('counts as none when storage fails or holds another text', () => {
		const { items, storage } = memoryStorage();
		pageLoad(storage)().store.fail(LASTS, true);
		const [key] = items.keys();
		for (const text of ['', 'null', '7', '{', '{"reason":"x"}']) {
			items.set(key as string, text);
			expect(visit(storage)).toBeUndefined();
		}
		expect(() => pageLoad(memoryStorage(true).storage)().store.drew()).not.toThrow();
	});
});

describe('refusedBefore', () => {
	it('tells of a note that stands, before WebGPU has reported the GPU', () => {
		const { storage } = memoryStorage();
		expect(refusedBefore(storage, CHROME)).toBe(false);
		pageLoad(storage)().store.fail(LASTS, true);
		expect(refusedBefore(storage, CHROME)).toBe(true);
		expect(refusedBefore(storage, `${CHROME} 153`)).toBe(false);
	});

	it('tells of no suspicion, no note whose time is over, and no storage', () => {
		const { storage } = memoryStorage();
		pageLoad(storage)().store.fail(MAY_PASS, true);
		expect(refusedBefore(storage, CHROME)).toBe(false);
		wait(11 * MINUTE);
		pageLoad(storage)().store.fail(MAY_PASS, true);
		expect(refusedBefore(storage, CHROME)).toBe(true);
		wait(8 * DAY);
		expect(refusedBefore(storage, CHROME)).toBe(false);
		expect(refusedBefore(memoryStorage(true).storage, CHROME)).toBe(false);
	});
});
