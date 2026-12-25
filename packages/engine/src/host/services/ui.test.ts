import { afterEach, describe, expect, test } from 'bun:test';
import type { HostLabelBindingChange, HostUiStats, NativeHostHooks } from '../types.ts';
import { createNativeUiService } from './ui.native.ts';
import { createWebUiService } from './ui.ts';

const GLOBALS = globalThis as unknown as Record<string, unknown>;
const PREVIOUS_HOST = GLOBALS.__null3dHost;

afterEach(() => {
	if (PREVIOUS_HOST === undefined) Reflect.deleteProperty(GLOBALS, '__null3dHost');
	else GLOBALS.__null3dHost = PREVIOUS_HOST;
});

function snapshot(viewToken = 3, bindingEpoch = 2, frame = 9, records = 1): ArrayBuffer {
	const buffer = new ArrayBuffer(32 + records * 64);
	const view = new DataView(buffer);
	const magic = [0x4e, 0x33, 0x4c, 0x42];
	for (let index = 0; index < magic.length; index++) view.setUint8(index, magic[index] as number);
	view.setUint16(4, 1, true);
	view.setUint16(6, 0, true);
	view.setUint32(8, viewToken, true);
	view.setUint32(12, bindingEpoch, true);
	view.setUint32(16, frame, true);
	view.setUint32(20, records, true);
	view.setUint32(24, 64, true);
	view.setUint32(28, 0, true);
	for (let index = 0; index < records; index++) view.setUint32(32 + index * 64, 100 + index, true);
	return buffer;
}

function recordView(buffer: ArrayBuffer, index = 0): DataView {
	return new DataView(buffer, 32 + index * 64, 64);
}

describe('web UI service', () => {
	test('validates and delivers raw name + JSON messages', () => {
		const ui = createWebUiService();
		const seen: [string, string][] = [];
		const off = ui.onMessage((name, json) => seen.push([name, json]));
		ui.sendMessage('score', '{"value":3}');
		expect(seen).toEqual([['score', '{"value":3}']]);
		expect(() => ui.sendMessage('score', '{"value":1,"value":2}')).toThrow(/duplicate/);
		expect(() => ui.sendMessage('__null3dBad', 'null')).toThrow(/reserved/);
		expect(() => ui.sendMessage('', 'null')).toThrow(/empty/);
		expect(seen).toHaveLength(1);
		expect(ui.stats().messageErrors).toBe(3);
		off();
		ui.sendMessage('score', '4');
		expect(seen).toHaveLength(1);
		expect(() => ui.observeLabelBindings(() => {})).toThrow(/not supported/);
		expect(() => ui.sendLabelFrame(new ArrayBuffer(32))).toThrow(/not supported/);
		expect(() => ui.clearLabels(1)).toThrow(/not supported/);
	});
});

describe('native UI service', () => {
	test('validates sends, drops malformed receives and keeps FIFO order', () => {
		const sent: [string, string][] = [];
		let receive: ((name: string, json: string) => void) | undefined;
		let bind: ((change: HostLabelBindingChange) => void) | undefined;
		let frame: ArrayBuffer | undefined;
		let cleared = -1;
		const logs: string[] = [];
		const hooks: NativeHostHooks = {
			log(_level: string, message: string) {
				logs.push(message);
			},
			ui: {
				sendMessage(name: string, json: string) {
					sent.push([name, json]);
				},
				onMessage(handler: (name: string, json: string) => void) {
					receive = handler;
					return () => {
						receive = undefined;
					};
				},
				observeLabelBindings(handler: (change: HostLabelBindingChange) => void) {
					bind = handler;
					return () => {
						bind = undefined;
					};
				},
				sendLabelFrame(buffer: ArrayBuffer) {
					frame = buffer;
				},
				clearLabels(viewToken: number) {
					cleared = viewToken;
				},
				stats(): Partial<HostUiStats> {
					return { labelCrossingHidden: 4, labelSnapshotsStale: 2 };
				},
			},
		} as unknown as NativeHostHooks;
		GLOBALS.__null3dHost = hooks;
		const ui = createNativeUiService();
		ui.sendMessage('score', '3');
		expect(sent).toEqual([['score', '3']]);
		expect(() => ui.sendMessage('score', '{"a":1,"a":2}')).toThrow(/duplicate/);
		expect(() => ui.sendMessage('null3d:feature-stats', 'null')).toThrow(/reserved/);
		expect(sent).toHaveLength(1);
		expect(ui.stats().messageErrors).toBe(2);

		const received: [string, string][] = [];
		const off = ui.onMessage((name, json) => received.push([name, json]));
		receive?.('one', '1');
		receive?.('bad', '00');
		receive?.('two', '{"x":[1,2]}');
		expect(received).toEqual([
			['one', '1'],
			['two', '{"x":[1,2]}'],
		]);
		expect(ui.stats().messageErrors).toBe(3);
		expect(logs.join('\n')).toContain('dropped invalid UI message');

		const changes: HostLabelBindingChange[] = [];
		const offBinds = ui.observeLabelBindings((change) => changes.push(change));
		bind?.({ viewToken: 1, handle: 2, bindingEpoch: 3, op: 'bind', id: 'score' });
		bind?.({
			viewToken: 1,
			handle: 0,
			bindingEpoch: 3,
			op: 'bind',
			id: 'bad',
		} as HostLabelBindingChange);
		bind?.({ viewToken: 1, handle: 0, bindingEpoch: 4, op: 'detach', id: '' });
		bind?.({ viewToken: 1, handle: 2, bindingEpoch: 4, op: 'detach', id: '' });
		bind?.({ viewToken: 0, handle: 3, bindingEpoch: 5, op: 'bind', id: 'late' });
		expect(changes).toEqual([
			{ viewToken: 1, handle: 2, bindingEpoch: 3, op: 'bind', id: 'score' },
			{ viewToken: 1, handle: 0, bindingEpoch: 4, op: 'detach', id: '' },
		]);
		expect(ui.stats().labelMalformed).toBe(3);

		const good = snapshot(4, 5, 6, 2);
		ui.sendLabelFrame(good);
		expect(frame).toBe(good);
		expect(() => ui.sendLabelFrame(new ArrayBuffer(31))).toThrow(/header/);
		const badMagic = snapshot();
		new Uint8Array(badMagic)[0] = 0;
		expect(() => ui.sendLabelFrame(badMagic)).toThrow(/magic/);
		const badLength = snapshot(1, 1, 1, 1);
		expect(() => ui.sendLabelFrame(badLength.slice(0, 40))).toThrow(/byte length/);
		const zeroHandle = snapshot();
		recordView(zeroHandle).setUint32(0, 0, true);
		expect(() => ui.sendLabelFrame(zeroHandle)).toThrow(/handle 0/);
		const duplicate = snapshot(1, 1, 1, 2);
		recordView(duplicate, 1).setUint32(0, 100, true);
		expect(() => ui.sendLabelFrame(duplicate)).toThrow(/repeats handle/);
		const unknownKind = snapshot();
		recordView(unknownKind).setUint8(4, 3);
		expect(() => ui.sendLabelFrame(unknownKind)).toThrow(/unknown kind/);
		const badFlags = snapshot();
		recordView(badFlags).setUint8(5, 0x80);
		expect(() => ui.sendLabelFrame(badFlags)).toThrow(/invalid flags/);
		const hiddenPayload = snapshot();
		recordView(hiddenPayload).setUint8(8, 1);
		expect(() => ui.sendLabelFrame(hiddenPayload)).toThrow(/zero payload/);
		const screenFlag = snapshot();
		recordView(screenFlag).setUint8(4, 1);
		recordView(screenFlag).setUint8(5, 2);
		expect(() => ui.sendLabelFrame(screenFlag)).toThrow(/matrix valid/);
		const screenNaN = snapshot();
		recordView(screenNaN).setUint8(4, 1);
		recordView(screenNaN).setUint8(5, 1);
		recordView(screenNaN).setFloat32(8, Number.NaN, true);
		expect(() => ui.sendLabelFrame(screenNaN)).toThrow(/non-finite position/);
		const screenPad = snapshot();
		recordView(screenPad).setUint8(4, 1);
		recordView(screenPad).setUint8(5, 1);
		recordView(screenPad).setUint8(16, 1);
		expect(() => ui.sendLabelFrame(screenPad)).toThrow(/non-zero padding/);
		const threeDNoMatrix = snapshot();
		recordView(threeDNoMatrix).setUint8(4, 2);
		recordView(threeDNoMatrix).setUint8(5, 1);
		expect(() => ui.sendLabelFrame(threeDNoMatrix)).toThrow(/matrix valid/);
		const threeDInf = snapshot();
		recordView(threeDInf).setUint8(4, 2);
		recordView(threeDInf).setUint8(5, 3);
		recordView(threeDInf).setFloat32(8, Number.POSITIVE_INFINITY, true);
		expect(() => ui.sendLabelFrame(threeDInf)).toThrow(/non-finite matrix/);
		const threeDPad = snapshot();
		recordView(threeDPad).setUint8(4, 2);
		recordView(threeDPad).setUint8(5, 3);
		recordView(threeDPad).setUint8(44, 1);
		expect(() => ui.sendLabelFrame(threeDPad)).toThrow(/non-zero padding/);
		const screenOk = snapshot();
		recordView(screenOk).setUint8(4, 1);
		recordView(screenOk).setUint8(5, 1);
		recordView(screenOk).setFloat32(8, 5, true);
		recordView(screenOk).setFloat32(12, 6, true);
		ui.sendLabelFrame(screenOk);
		expect(frame).toBe(screenOk);
		const threeDOk = snapshot();
		recordView(threeDOk).setUint8(4, 2);
		recordView(threeDOk).setUint8(5, 3);
		for (let k = 0; k < 9; k++) recordView(threeDOk).setFloat32(8 + k * 4, k, true);
		ui.sendLabelFrame(threeDOk);
		expect(frame).toBe(threeDOk);
		ui.clearLabels(4);
		expect(cleared).toBe(4);
		expect(() => ui.clearLabels(-1)).toThrow(/non-negative/);
		const stats = ui.stats();
		expect(stats.labelCrossingHidden).toBe(4);
		expect(stats.labelSnapshotsStale).toBe(2);
		expect(stats.labelMalformed).toBeGreaterThanOrEqual(12);
		off();
		offBinds();
	});

	test('returns defaults when the UI hook group is absent', () => {
		GLOBALS.__null3dHost = {} as unknown as NativeHostHooks;
		const ui = createNativeUiService();
		expect(ui.stats()).toMatchObject({ messageErrors: 0, labelCrossingHidden: 0 });
		const off = ui.onMessage(() => {});
		off();
		const offBinds = ui.observeLabelBindings(() => {});
		offBinds();
		ui.clearLabels(1);
		expect(() => ui.sendMessage('score', '1')).toThrow(/no UI bridge/);
		expect(() => ui.sendLabelFrame(snapshot())).toThrow(/no UI bridge/);
	});
});
