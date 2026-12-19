// WAV files that the sound tests make in memory.

/** The rate of the sound scene's files and of its output. */
export const SCENE_RATE = 48_000;

/** The sample formats that a test file may hold, by the name of its encoding and its bits. */
export type WavSamples = 'pcm8' | 'pcm16' | 'pcm24' | 'pcm32' | 'float32' | 'float64';

/** A WAV file of one row of samples for each channel, each from -1 to 1. */
export function wavFile(
	channels: readonly ArrayLike<number>[],
	sampleRate: number,
	samples: WavSamples = 'pcm16',
): Uint8Array {
	const bits = Number(samples.replace(/\D+/, ''));
	const float = samples.startsWith('float');
	const bytes = bits / 8;
	const frames = channels[0]?.length ?? 0;
	const size = frames * channels.length * bytes;
	const file = new Uint8Array(44 + size);
	const view = new DataView(file.buffer);
	file.set(new TextEncoder().encode('RIFF'));
	view.setUint32(4, 36 + size, true);
	file.set(new TextEncoder().encode('WAVEfmt '), 8);
	view.setUint32(16, 16, true);
	view.setUint16(20, float ? 3 : 1, true);
	view.setUint16(22, channels.length, true);
	view.setUint32(24, sampleRate, true);
	view.setUint32(28, sampleRate * channels.length * bytes, true);
	view.setUint16(32, channels.length * bytes, true);
	view.setUint16(34, bits, true);
	file.set(new TextEncoder().encode('data'), 36);
	view.setUint32(40, size, true);
	const whole = 2 ** (bits - 1);
	let at = 44;
	for (let f = 0; f < frames; f++) {
		for (const channel of channels) {
			const value = channel[f] as number;
			const step = Math.max(-whole, Math.min(whole - 1, Math.round(value * whole)));
			if (samples === 'float32') view.setFloat32(at, value, true);
			else if (samples === 'float64') view.setFloat64(at, value, true);
			else if (bits === 8) view.setUint8(at, step + 128);
			else if (bits === 16) view.setInt16(at, step, true);
			else if (bits === 24) {
				view.setInt16(at + 1, step >> 8, true);
				view.setUint8(at, step & 0xff);
			} else view.setInt32(at, step, true);
			at += bytes;
		}
	}
	return file;
}
