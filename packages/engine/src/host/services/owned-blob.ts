// The service for blobs of bytes that the engine owns, web side. The browser copies the bytes of each
// blob, so it is the plain blob service. The package exports no entry for it, since a blob that keeps
// a game's bytes would change with them.

export { createBlob as createOwnedBlob } from './blob';
