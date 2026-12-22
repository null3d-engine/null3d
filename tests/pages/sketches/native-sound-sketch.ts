// The sound scene of the phone check (.dev/native-port.md, "When sound counts"), for the native host.
// It plays the scene that Chrome and the native mixer render (tests/native/sound-scene.ts) again and
// again, over a bed of rain from an MP3 file, which the phone's own decoder reads. Each second it logs
// what the audio output took, for a minute, and it plays on after that. SoundActivity of the live app
// shows it, and tests/native/sound-phone.ts makes the files, runs the app and reads the log.
//
// The app's global `__null3dSoundSilent` makes the check's control: the same output runs, with only
// the non-positional rain loop at level zero and no sound from a place.
//
// The picture looks down on the listener, who stays in the middle and faces the top of the screen. An
// orange ball marks the engine's sound while it circles, so a person can hear whether the sound comes
// from where the ball is.
import { defineSketch } from '@null3d/engine';
import { nativeAudio } from '@null3d/engine/host/services/audio';
import { createSound, type Sound, type SoundListener } from '@null3d/sound';
import {
	FIRST_SOUNDS_END,
	PRESETS,
	SCENE_RATE,
	SCENE_STEP,
	SCENE_STEPS,
	SoundScene,
} from '../../native/sound-scene.ts';

const FOLDER = '/sounds/';
const STEP_SECONDS = SCENE_STEP / SCENE_RATE;
/** The seconds of sound that the check reads, and the level of the rain under the scene. */
const SECONDS = 60;
const RAIN_LEVEL = 0.25;

export default defineSketch((ctx) => {
	const { scene, geometry, materials, time } = ctx;
	const silent = (globalThis as { __null3dSoundSilent?: boolean }).__null3dSoundSilent === true;
	scene.setBackground('#10141c');
	const ball = (color: string, radius: number) =>
		scene.createMesh({
			mesh: geometry.sphere({ radius }),
			material: materials.unlit({ color }),
			dynamic: true,
		});
	ball('#7fb4ff', 1.2);
	const engine = ball('#ffb45c', 1.6);
	const camera = scene.createPerspectiveCamera({
		fov: 50,
		position: [0, 76, 0.01],
		target: [0, 0, 0],
	});
	scene.setActiveCamera(camera);

	// The sound takes the ear filters, which cost a phone the most, whatever preset the phone draws at.
	const heard = Object.create(ctx, {
		quality: { value: { preset: PRESETS.hrtf, onChange: () => () => {} } },
	}) as typeof ctx;
	let sound: Sound;
	const make = (listener: SoundListener): Sound => {
		sound = createSound(heard, { listener });
		sound.loop({
			file: `${FOLDER}rain.mp3`,
			positional: false,
			level: silent ? 0 : RAIN_LEVEL,
		});
		return sound;
	};
	let playing: SoundScene | undefined;
	let from = 0;
	let step = SCENE_STEPS;
	if (silent) make(camera);

	// The sketch's own clock slows down when frames stall, and the audio output does not, so the
	// seconds here are real ones.
	let begun = -1;
	let readings = 0;
	const read = () => {
		const audio = nativeAudio();
		if (audio === undefined || readings >= SECONDS) return;
		const now = performance.now() / 1000;
		if (begun >= 0 && now - begun < readings + 1) return;
		const stats = audio.stats();
		// The minute starts at the first sound, or with the output where the control plays none.
		if (begun < 0) {
			if (silent ? stats.running : stats.peak > 0) begun = now;
			return;
		}
		readings++;
		console.info(`NULL3D_SOUND ${JSON.stringify({ second: readings, silent, ...stats })}`);
		if (readings === SECONDS) console.info('NULL3D_SOUND_END');
	};

	return {
		onUpdate() {
			read();
			if (silent) {
				sound.update();
				return;
			}
			if (step >= SCENE_STEPS) {
				if (playing) sound.destroy();
				playing = new SoundScene(make, FOLDER);
				from = time.now;
				step = 0;
			}
			while (step < SCENE_STEPS && step * STEP_SECONDS <= time.now - from) playing?.frame(step++);
			const { at, turn, engineAt } = playing as SoundScene;
			const yaw = 2 * Math.atan2(turn[1], turn[3]);
			const [x, z] = [engineAt[0] - at[0], engineAt[2] - at[2]];
			engine.setPosition(
				x * Math.cos(yaw) - z * Math.sin(yaw),
				0,
				x * Math.sin(yaw) + z * Math.cos(yaw),
			);
			engine.setVisible(time.now - from < FIRST_SOUNDS_END);
		},
	};
});
