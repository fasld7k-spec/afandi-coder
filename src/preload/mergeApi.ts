/** `A | B | C` -> `A & B & C`, so the merged bridge keeps every part's precise method types. */
type UnionToIntersection<U> = (U extends unknown ? (part: U) => void : never) extends (part: infer I) => void ? I : never;

/** Join the preload's parts (./api/*.ts) into the one object `window.cth` exposes. A plain spread would let a key
 *  defined in two parts silently take the later one; this throws at load instead, naming the key. */
export function mergeApi<T extends object[]>(...parts: T): UnionToIntersection<T[number]> {
  const out: Record<string, unknown> = {};
  for (const part of parts) {
    for (const key of Object.keys(part)) {
      if (Object.prototype.hasOwnProperty.call(out, key)) {
        throw new Error(`preload: window.cth.${key} is defined in two parts of src/preload/api`);
      }
      out[key] = (part as Record<string, unknown>)[key];
    }
  }
  return out as UnionToIntersection<T[number]>;
}
