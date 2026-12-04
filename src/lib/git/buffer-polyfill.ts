import { Buffer } from 'buffer';

/** isomorphic-git reads pack indexes through the Node Buffer global. Browsers do not provide it. */
if (typeof globalThis.Buffer === 'undefined') {
  (globalThis as typeof globalThis & { Buffer: typeof Buffer }).Buffer = Buffer;
}
