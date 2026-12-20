import { describe, expect, it } from 'bun:test';
import { storeFilterProblems } from './android-store';

/** What `aapt2 dump badging` prints of an app that has the library's manifest. */
const BADGING = `package: name='dev.example.game' versionCode='1' versionName='0.1'
minSdkVersion:'29'
uses-permission: name='android.permission.INTERNET'
feature-group: label=''
  uses-feature-not-required: name='android.hardware.touchscreen'
  uses-feature: name='android.hardware.vulkan.version' version='4198400'
main
native-code: 'arm64-v8a'
`;
const without = (line: RegExp) => BADGING.replace(line, '');

describe("the store's filters of an Android app", () => {
	it('holds for the library manifest', () => {
		expect(storeFilterProblems(BADGING)).toEqual([]);
	});

	it('needs Vulkan 1.1 as a required feature', () => {
		const problem = [expect.stringContaining('it does not ask for Vulkan 1.1')];
		expect(storeFilterProblems(without(/^ *uses-feature: .*\n/m))).toEqual(problem);
		expect(storeFilterProblems(BADGING.replace('4198400', '4194304'))).toEqual(problem);
		expect(
			storeFilterProblems(BADGING.replace('uses-feature: ', 'uses-feature-not-required: ')),
		).toEqual(problem);
	});

	it('keeps a touch screen optional', () => {
		// Without the line, aapt2 prints the touch that every app needs by default.
		const badging = without(/^ *uses-feature-not-required: .*\n/m).replace(
			'main\n',
			"  uses-feature: name='android.hardware.faketouch'\n  uses-implied-feature: name='android.hardware.faketouch' reason='default feature for all apps'\nmain\n",
		);
		expect(storeFilterProblems(badging)).toEqual([
			expect.stringContaining('it does not say that a touch screen is optional'),
			expect.stringContaining('it also requires android.hardware.faketouch'),
		]);
	});

	it('refuses OpenGL ES and any feature that hides the app from more devices', () => {
		expect(
			storeFilterProblems(
				BADGING.replace(
					'main\n',
					"  uses-gl-es: '0x30000'\n  uses-feature: name='android.hardware.camera'\nmain\n",
				),
			),
		).toEqual([
			expect.stringContaining('OpenGL ES'),
			expect.stringContaining('it also requires android.hardware.camera'),
		]);
	});
});
