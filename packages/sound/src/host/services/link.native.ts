// The link between a sketch's sounds and the half of the add-on that plays them, native side. A
// native app has no page to ask for the sounds, so the host's player takes each sketch's sounds as
// the sketch makes them.
import { nativeAudio } from '@null3d/engine/host/services/audio';
import type { ConnectData } from '../../layout';
import { NativePlayer } from '../../native-player';

let player: NativePlayer | undefined;

/** Gives a sketch's sounds to the app's player, where the host has sound. */
export function offerSounds(connect: (data: ConnectData) => void): void {
	const audio = nativeAudio();
	if (!audio) return;
	player ??= new NativePlayer(audio);
	player.take(connect);
}
