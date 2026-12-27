/**
 * Copyright (c) SignalWire, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

/**
 * The default export of a compiled CommonJS module. Docusaurus loads plugins
 * with jiti, which gives it directly. Node.js gives the whole module instead.
 */
export const defaultExport = <T>(imported: unknown): T =>
  ((imported as { default?: T }).default ?? imported) as T;
