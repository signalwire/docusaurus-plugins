/**
 * Copyright (c) SignalWire, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

/** Options of the loader. The work is done by the plugin that adds it. */
export interface VisibilityLoaderOptions {
  readonly apply: (_filePath: string, _text: string) => Promise<string>;
}

/** The parts of the webpack and Rspack loader context used here. */
export interface LoaderContext {
  readonly resourcePath: string;
  getOptions: () => VisibilityLoaderOptions;
  async: () => (_error: Error | null, _content?: string) => void;
}

/**
 * Runs on the source of a Markdown file before Docusaurus's MDX loader.
 *
 * The bundler loads this file with Node.js itself rather than the way
 * Docusaurus loads plugins, so it cannot import other files of the package.
 */
export default function llmsVisibilityLoader(
  this: LoaderContext,
  text: string
): void {
  const callback = this.async();
  this.getOptions()
    .apply(this.resourcePath, text)
    .then(
      (content) => callback(null, content),
      (error: unknown) =>
        callback(error instanceof Error ? error : new Error(String(error)))
    );
}
