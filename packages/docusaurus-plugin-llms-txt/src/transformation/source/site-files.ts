/**
 * Copyright (c) SignalWire, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

/* eslint-disable no-restricted-properties -- component rules read attributes synchronously, and an attribute can name a file */

import path from 'path';

import { normalizeUrl, OUTPUT_STATIC_ASSETS_DIR_NAME } from '@docusaurus/utils';
import fs from 'fs-extra';

import { NotStaticError } from './static-eval.js';

/** The files of a site, as `import` and `require` see them in a page. */
export interface SiteFiles {
  /** Absolute path of a file named by a relative path or an alias. */
  readonly resolve: (
    _request: string,
    _importer: string | undefined
  ) => string | undefined;
  /** What `require()` gives. Throws a {@link NotStaticError}. */
  readonly require: (
    _request: string,
    _importer: string | undefined
  ) => unknown;
  /** What `useBaseUrl()` gives. */
  readonly withBaseUrl: (_url: string) => string;
}

const IMAGE = /\.(?:avif|gif|ico|jpe?g|png|svg|webp)$/i;

function sameContent(left: string, right: string): boolean {
  return (
    fs.statSync(left).size === fs.statSync(right).size &&
    fs.readFileSync(left).equals(fs.readFileSync(right))
  );
}

/** Built files by the name they were bundled from, `logo-<hash>.png`. */
function indexBuiltAssets(outDir: string): Map<string, string[]> {
  const index = new Map<string, string[]>();
  const root = path.join(outDir, OUTPUT_STATIC_ASSETS_DIR_NAME);
  for (const folder of ['images', 'files', 'medias', 'fonts']) {
    const directory = path.join(root, folder);
    for (const file of fs.existsSync(directory)
      ? fs.readdirSync(directory)
      : []) {
      const name = file.replace(/-[\da-f]{8,}(?=\.[^.]+$)/, '');
      const files = index.get(name) ?? [];
      index.set(name, [...files, path.join(directory, file)]);
    }
  }
  return index;
}

/** Create the view of one built site. */
export function createSiteFiles(options: {
  readonly siteDir: string;
  readonly outDir: string;
  readonly baseUrl: string;
  readonly staticDirectories: readonly string[];
  readonly aliases: Readonly<Record<string, string>>;
}): SiteFiles {
  const { siteDir, outDir, baseUrl } = options;
  const staticDirs = options.staticDirectories.map((directory) =>
    path.resolve(siteDir, directory)
  );
  const aliases = Object.entries({ '@site': '.', ...options.aliases })
    .map(([name, target]) => ({
      prefix: `${name.replace(/\/$/, '')}/`,
      dir: path.resolve(siteDir, target),
    }))
    .sort((left, right) => right.prefix.length - left.prefix.length);
  const toUrl = (dir: string, file: string): string =>
    normalizeUrl([baseUrl, path.relative(dir, file).split(path.sep).join('/')]);

  let builtAssets: Map<string, string[]> | undefined;
  const urls = new Map<string, string | undefined>();
  const urlOf = (file: string): string | undefined => {
    const staticDir = staticDirs.find((directory) =>
      file.startsWith(directory + path.sep)
    );
    if (staticDir) {
      return toUrl(staticDir, file);
    }
    if (!urls.has(file)) {
      builtAssets ??= indexBuiltAssets(outDir);
      const built = builtAssets
        .get(path.basename(file))
        ?.find((candidate) => sameContent(file, candidate));
      urls.set(file, built && toUrl(outDir, built));
    }
    return urls.get(file);
  };

  const resolve: SiteFiles['resolve'] = (request, importer) => {
    if (/^\.{1,2}\//.test(request)) {
      return importer && path.resolve(path.dirname(importer), request);
    }
    const alias = aliases.find(({ prefix }) => request.startsWith(prefix));
    return alias && path.resolve(alias.dir, request.slice(alias.prefix.length));
  };

  return {
    resolve,
    require: (request, importer) => {
      const separator = request.lastIndexOf('!');
      const loaders = request.slice(0, separator + 1);
      const file = resolve(
        request.slice(separator + 1).replace(/\?.*$/, ''),
        importer
      );
      if (!file || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
        throw new NotStaticError(`module ${request}`);
      }
      if (/\braw-loader\b/.test(loaders)) {
        return { default: fs.readFileSync(file, 'utf8') };
      }
      if (/\.json$/i.test(file) && loaders === '') {
        return fs.readJsonSync(file);
      }
      const url = urlOf(file);
      if (url === undefined && !IMAGE.test(file)) {
        throw new NotStaticError(`module ${request}`);
      }
      // The bundler puts a small image into the page, so it has no URL.
      return { default: url ?? '' };
    },
    withBaseUrl: (url) =>
      /^(?:#|\w+:|\/\/|$)/.test(url) || url.startsWith(baseUrl)
        ? url
        : normalizeUrl([baseUrl, url]),
  };
}
