interface Disposable {
    /** Releases acquired resources */
    dispose(): void;
}

/** Replaces literals with the type of their values, including recursively within objects and arrays, and turns tuples into readonly arrays. Supports `string`, `number` and `boolean` literals and their unions. */
type WidenLiterals<T> = T extends string
    ? string
    : T extends number
      ? number
      : T extends boolean
        ? boolean
        : T extends readonly unknown[]
          ? readonly WidenLiterals<T[number]>[]
          : { [K in keyof T]: WidenLiterals<T[K]> };

/** The keys of `V`. An interface rather than `readonly (keyof V)[]`, so that TypeScript can infer `V` from it, which it cannot do from generic methods. */
interface KeysOf<V> extends ReadonlyArray<keyof V> {}

declare namespace imports.ui.applet {
    interface AppletMetadata {
        /** Unix time written by the Spices installers, absent in a development install */
        "last-edited"?: number;
    }
}
