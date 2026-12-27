/**
 * Copyright (c) SignalWire, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import { normalizeUrl, parseLocalURLPath } from '@docusaurus/utils';
import { visit } from 'unist-util-visit';

import { isKept } from './jsx.js';
import { ensureLeadingSlash } from '../../utils/url.js';
import { transformMarkdownLink } from '../plugins/rehype-links.js';

import type {
  CachedRouteInfo,
  MdastNode,
  MdastRoot,
} from '../../types/index.js';

/** Docusaurus's marker for "use this path as it is". */
const PATHNAME_PROTOCOL = 'pathname://';

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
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
 * Point the links of a finished document to the exports of other pages, the
 * way links of converted HTML pages are. Links to unknown or excluded routes
 * never get an `.md` extension.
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
  // Docusaurus adds `baseUrl` to paths written without it.
  const withBase = (value: string): string =>
    value.startsWith(baseUrl) ? value : normalizeUrl([baseUrl, value]);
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
    // Relative URLs are resolved the way a browser does on the page.
    const absolute = url.startsWith('/')
      ? url
      : new URL(url, `http://localhost${routePath}`).href.slice(
          'http://localhost'.length
        );
    const [pathname = ''] = absolute.split(/[?#]/, 1);
    const suffix = absolute.slice(pathname.length);
    // `/page.md` can be the export of a page.
    const pagePath = pathname.replace(/\.mdx?$/i, '');
    const target =
      findRoute(pagePath, routeLookup) ??
      findRoute(withBase(pagePath), routeLookup);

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
