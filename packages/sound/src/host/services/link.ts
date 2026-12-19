// The link between a sketch's sounds and the half of the add-on that plays them, web side. The page
// asks the sketch for its sounds with a message, so the sketch offers them to nobody.
import type { ConnectData } from '../../layout';

/** Offers a sketch's sounds to the host, which on the web waits for the page to ask. */
export function offerSounds(_connect: (data: ConnectData) => void): void {}
