/**
 * Copyright (c) SignalWire, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import path from 'path';

import { normalizeUrl, parseLocalURLPath } from '@docusaurus/utils';
import fs from 'fs-extra';
import { visit } from 'unist-util-visit';

import { ensureLeadingSlash } from '../../utils/url';
import { isKept } from './jsx';
import { isRelativeLocalUrl } from '../../visibility/ast';
import { transformMarkdownLink } from '../plugins/rehype-links';

import type { CachedRouteInfo, MdastNode, MdastRoot } from '../../types';

/** Docusaurus's marker for "use this path as it is". */
const PATHNAME_PROTOCOL = 'pathname://';

export type FileUrl =
  /** `file` is a local file whose content decides the URL. */
  | { readonly url: string; readonly file?: string }
  /** An image Docusaurus put into the page as a data URL. */
  | { readonly inlinedImage: string }
  | { readonly problem: string };

/**
 * Map a URL that names a file (`./page.mdx`, `@site/docs/a.md`, `./logo.png`)
 * to the URL it has on the built site. Other URLs are returned unchanged.
 */
export type FileUrlResolver = (
  _url: string,
  _fromFile: string | undefined,
  _kind: 'link' | 'image'
) => FileUrl;

function splitUrl(url: string): { pathname: string; suffix: string } {
  const match = /^(?<pathname>[^?#]*)(?<suffix>[?#].*)?$/s.exec(url);
  return {
    pathname: match?.groups?.pathname ?? url,
    suffix: match?.groups?.suffix ?? '',
  };
}

/** Docusaurus inlines smaller images, so they have no URL. */
const INLINE_IMAGE_LIMIT = Number(
  process.env.WEBPACK_URL_LOADER_LIMIT ?? 10000
);

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** Every directory from `start` up to `root`, or just `start` outside it. */
function directoriesUpTo(start: string, root: string): string[] {
  const relative = path.relative(root, start);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    return [start, root];
  }
  const segments = relative.split(path.sep).filter(Boolean);
  return [
    ...segments.map((_, index) =>
      path.join(root, ...segments.slice(0, segments.length - index))
    ),
    root,
  ];
}

/** Built copies of imported assets, `logo.png` -> `logo-<hash>.png` files. */
function indexBuiltAssets(outDir: string): Map<string, string[]> {
  const index = new Map<string, string[]>();
  for (const folder of ['images', 'files', 'medias']) {
    const directory = path.join(outDir, 'assets', folder);
    let files: string[];
    try {
      // eslint-disable-next-line no-restricted-properties -- one small listing per build, needed inside the sync link transform
      files = fs.readdirSync(directory);
    } catch {
      files = [];
    }
    for (const file of files) {
      const match = /^(?<name>.+)-[\da-f]{8,}(?<ext>\.[^.]+)$/.exec(file);
      if (match?.groups) {
        const key = `${match.groups.name}${match.groups.ext}`;
        index.set(key, [
          ...(index.get(key) ?? []),
          path.join('assets', folder, file),
        ]);
      }
    }
  }
  return index;
}

function sameContent(left: string, right: string): boolean {
  try {
    /* eslint-disable no-restricted-properties -- only for assets that share a file name */
    return (
      fs.statSync(left).size === fs.statSync(right).size &&
      fs.readFileSync(left).equals(fs.readFileSync(right))
    );
    /* eslint-enable no-restricted-properties */
  } catch {
    return false;
  }
}

/** Create the resolver for one site build. */
export function createFileUrlResolver(options: {
  readonly siteDir: string;
  readonly outDir: string;
  readonly baseUrl: string;
  readonly staticDirectories: readonly string[];
  readonly links: 'resolve' | 'preserve';
  readonly sourceLookup: ReadonlyMap<string, CachedRouteInfo>;
}): FileUrlResolver {
  const { siteDir, outDir, baseUrl, sourceLookup } = options;
  const staticDirs = options.staticDirectories.map((directory) =>
    path.resolve(siteDir, directory)
  );
  let assets: Map<string, string[]> | undefined;

  const builtAsset = (file: string): string | undefined => {
    assets ??= indexBuiltAssets(outDir);
    const candidates = assets.get(path.basename(file)) ?? [];
    const match =
      candidates.length > 1
        ? candidates.find((candidate) =>
            sameContent(file, path.join(outDir, candidate))
          )
        : candidates[0];
    return match
      ? normalizeUrl([baseUrl, match.split(path.sep).join('/')])
      : undefined;
  };
  const fileSize = (file: string): number =>
    // eslint-disable-next-line no-restricted-properties -- see indexBuiltAssets
    fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0;
  const isFile = (file: string): boolean =>
    // eslint-disable-next-line no-restricted-properties -- see indexBuiltAssets
    fs.statSync(file, { throwIfNoEntry: false })?.isFile() ?? false;

  return (url, fromFile, kind) => {
    if (url.startsWith(PATHNAME_PROTOCOL)) {
      // Links to resolve keep the marker: it exempts them from `baseUrl`.
      return kind === 'link' && options.links === 'resolve'
        ? { url }
        : { url: url.slice(PATHNAME_PROTOCOL.length) };
    }
    const siteAlias = url.startsWith('@site/');
    const { pathname, suffix } = splitUrl(url);
    const decoded = safeDecode(pathname);

    if (/\.mdx?$/i.test(pathname) && (siteAlias || parseLocalURLPath(url))) {
      const roots =
        fromFile === undefined
          ? [siteDir]
          : directoriesUpTo(path.dirname(fromFile), siteDir);
      const name = siteAlias
        ? decoded.slice('@site/'.length)
        : decoded.replace(/^\/+/, '');
      const candidates = siteAlias
        ? [path.resolve(siteDir, name)]
        : roots.map((directory) => path.resolve(directory, name));
      for (const candidate of candidates) {
        const target = sourceLookup.get(path.normalize(candidate));
        if (target) {
          return { url: `${target.path}${suffix}` };
        }
      }
      // `/page.md` may also be a site URL, e.g. of a generated Markdown file.
      return pathname.startsWith('/')
        ? { url }
        : { problem: `unresolved file link "${url}"` };
    }

    if (siteAlias || isRelativeLocalUrl(url)) {
      if (!siteAlias && fromFile === undefined) {
        return { url };
      }
      const file = siteAlias
        ? path.resolve(siteDir, decoded.slice('@site/'.length))
        : path.resolve(path.dirname(fromFile ?? siteDir), decoded);
      if (pathname !== '' && isFile(file)) {
        const staticDir = staticDirs.find((directory) =>
          file.startsWith(directory + path.sep)
        );
        const built = staticDir
          ? normalizeUrl([
              baseUrl,
              path.relative(staticDir, file).split(path.sep).join('/'),
            ])
          : builtAsset(file);
        if (built) {
          return {
            url: `${built}${suffix}`,
            ...(staticDir ? {} : { file }),
          };
        }
        return kind === 'image' && fileSize(file) < INLINE_IMAGE_LIMIT
          ? { inlinedImage: file }
          : { problem: `local asset "${url}"` };
      }
      return siteAlias || kind === 'image'
        ? { problem: `missing local asset "${url}"` }
        : { url };
    }

    // `/img/logo.png` is relative to a static directory, not the domain root.
    if (
      options.links === 'resolve' &&
      kind === 'image' &&
      pathname.startsWith('/') &&
      !pathname.startsWith('//') &&
      baseUrl !== '/' &&
      !pathname.startsWith(baseUrl) &&
      staticDirs.some((directory) => isFile(path.join(directory, decoded)))
    ) {
      return { url: normalizeUrl([baseUrl, url]) };
    }
    return { url };
  };
}

function findRoute(
  pathname: string,
  routeLookup: ReadonlyMap<string, CachedRouteInfo>
): CachedRouteInfo | undefined {
  // Routes are not percent-encoded, URLs with e.g. spaces or `é` can be.
  for (const candidate of new Set([pathname, safeDecode(pathname)])) {
    const withSlash = ensureLeadingSlash(candidate);
    const withoutSlash = withSlash.replace(/\/$/, '');
    const route =
      routeLookup.get(withSlash) ??
      routeLookup.get(withoutSlash) ??
      routeLookup.get(`${withoutSlash}/`);
    if (route) {
      return route;
    }
  }
  return undefined;
}

/**
 * Apply the link policy of the HTML backend to a finished document. Links to
 * unknown or excluded routes never get an `.md` extension.
 */
export function resolvePageLinks(
  root: MdastRoot,
  options: {
    readonly routePath: string;
    readonly siteUrl: string;
    readonly baseUrl: string;
    readonly relativePaths: boolean;
    readonly enableFiles: boolean;
    readonly excludeRoutes: readonly string[];
    readonly routeLookup: Map<string, CachedRouteInfo>;
  }
): void {
  const { routePath, siteUrl, baseUrl, routeLookup } = options;
  const imageDefinitions = new Set<string>();
  visit(root as never, 'imageReference', (node: MdastNode) => {
    imageDefinitions.add(String(node.identifier).toLowerCase());
  });

  visit(root as never, ['link', 'definition'], (node: MdastNode) => {
    const url = node.url as unknown;
    if (
      isKept(node) ||
      typeof url !== 'string' ||
      url === '' ||
      url.startsWith('#') ||
      (node.type === 'definition' &&
        imageDefinitions.has(String(node.identifier).toLowerCase()))
    ) {
      return;
    }
    if (url.startsWith(PATHNAME_PROTOCOL)) {
      node.url = url.slice(PATHNAME_PROTOCOL.length);
      return;
    }
    if (!parseLocalURLPath(url)) {
      return;
    }
    // Any other relative URL is resolved the way a browser does on the page.
    const absolute = isRelativeLocalUrl(url)
      ? new URL(url, `http://localhost${routePath}`).href.slice(
          'http://localhost'.length
        )
      : url;
    const { pathname, suffix } = splitUrl(absolute);
    const lookupPath = pathname.replace(/\.mdx?$/i, '');
    // Docusaurus adds `baseUrl` to paths written without it.
    const withBase = (value: string): string =>
      value.startsWith(baseUrl) ? value : normalizeUrl([baseUrl, value]);
    const target =
      findRoute(lookupPath, routeLookup) ??
      findRoute(withBase(lookupPath), routeLookup);

    node.url = transformMarkdownLink(
      target ? `${target.path}${suffix}` : withBase(absolute),
      {
        relativePaths: options.relativePaths,
        enableFiles: options.enableFiles,
        baseUrl: siteUrl,
        excludeRoutes: options.excludeRoutes,
        routeLookup,
      }
    );
  });
}
