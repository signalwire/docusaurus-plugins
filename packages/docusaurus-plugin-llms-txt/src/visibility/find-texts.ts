/**
 * Copyright (c) SignalWire, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

const TABLE_SIZE = 65_536;

const hash = (data: Uint8Array, at: number): number =>
  ((data[at] ?? 0) * 1024 + (data[at + 1] ?? 0) * 32 + (data[at + 2] ?? 0)) %
  TABLE_SIZE;

/**
 * Create a search for many ASCII texts at once (Wu-Manber). A build can be
 * hundreds of megabytes, which rules out one pass per text.
 */
export function createTextFinder(
  texts: Iterable<string>
): (_data: Uint8Array) => Set<string> {
  const patterns = [...new Set(texts)].map((text) => ({
    text,
    bytes: Buffer.from(text, 'latin1'),
  }));
  const length = Math.min(...patterns.map(({ bytes }) => bytes.length));
  if (patterns.length === 0) {
    return () => new Set();
  }
  if (length < 3) {
    throw new Error('texts to find need at least 3 characters');
  }

  // How far the window can move when it ends in given three bytes.
  const shifts = new Uint16Array(TABLE_SIZE).fill(length - 2);
  const byEnding = new Map<number, typeof patterns>();
  for (const pattern of patterns) {
    for (let at = 0; at <= length - 3; at += 1) {
      const key = hash(pattern.bytes, at);
      shifts[key] = Math.min(shifts[key] ?? 0, length - 3 - at);
    }
    const ending = hash(pattern.bytes, length - 3);
    byEnding.set(ending, [...(byEnding.get(ending) ?? []), pattern]);
  }

  return (data) => {
    const found = new Set<string>();
    let at = length - 3;
    while (at + 3 <= data.length) {
      const key = hash(data, at);
      const shift = shifts[key] ?? 0;
      if (shift > 0) {
        at += shift;
        continue;
      }
      const start = at - (length - 3);
      for (const { text, bytes } of byEnding.get(key) ?? []) {
        if (
          !found.has(text) &&
          start + bytes.length <= data.length &&
          bytes.equals(data.subarray(start, start + bytes.length))
        ) {
          found.add(text);
        }
      }
      at += 1;
    }
    return found;
  };
}
