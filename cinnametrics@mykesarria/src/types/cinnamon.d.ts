// GObject/Cinnamon bindings are dynamically introspected. This boundary is
// intentionally partial; the providers, parsers and application data are typed.
// Do not add Node.js APIs to the Cinnamon runtime.
declare const imports: any;
declare const global: { logError(error: unknown): void; ui_scale: number };
/** Global since GJS 1.70, the base of every supported CJS. */
declare class TextDecoder { decode(bytes: Uint8Array): string; }
