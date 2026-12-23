/**
 * Copyright (c) SignalWire, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import path from 'path';

import { DEFAULT_PARSE_FRONT_MATTER } from '@docusaurus/utils';
import fs from 'fs-extra';
import pMap from 'p-map';

import { JSON_INDENT, PLUGIN_NAME } from '../constants';
import { createProcessingError } from '../errors';
import { originalParseFrontMatter } from './front-matter';
import { readTaggedFile } from './hide';
import { mayHaveTags } from './tags';

import type { TaggedFile, VisibilitySettings } from './hide';

/** The files of a build that use the tags. Paths are absolute. */
export interface TaggedSources {
  /** Path by the id that markers carry. */
  readonly byId: ReadonlyMap<string, string>;
  /** The files with tags and every file that includes one of them. */
  readonly affected: ReadonlySet<string>;
}

/**
 * Every Markdown file the bundler read, whichever plugin or component it
 * belongs to, and the source files that import a file directly.
 */
export type MarkdownImporters = Map<string, Set<string>>;

/** The given files and everything that includes them. */
export function withImporters(
  files: Iterable<string>,
  importers: MarkdownImporters
): Set<string> {
  const result = new Set(files);
  // Adding to a set while iterating over it visits the new items as well.
  for (const file of result) {
    importers.get(file)?.forEach((importer) => result.add(importer));
  }
  return result;
}

/** Read the tags of a whole file, front matter included. */
export async function parseTaggedFile(
  filePath: string,
  text: string,
  settings: VisibilitySettings
): Promise<TaggedFile | undefined> {
  if (!mayHaveTags(text)) {
    return undefined;
  }
  const { frontMatter } = await originalParseFrontMatter(settings.markdown)({
    filePath,
    fileContent: text,
    defaultParseFrontMatter: DEFAULT_PARSE_FRONT_MATTER,
  });
  return readTaggedFile({ filePath, text, frontMatter }, settings);
}

export interface LoadedTaggedFile {
  readonly path: string;
  readonly text: string;
  readonly file: TaggedFile;
}

async function loadTaggedFile(
  filePath: string,
  settings: VisibilitySettings
): Promise<LoadedTaggedFile | undefined> {
  const text = await fs.readFile(filePath, 'utf8');
  const file = await parseTaggedFile(filePath, text, settings);
  return file && { path: filePath, text, file };
}

export async function loadTaggedFiles(
  paths: Iterable<string>,
  settings: VisibilitySettings
): Promise<LoadedTaggedFile[]> {
  const loaded = await pMap(
    [...paths].sort(),
    async (filePath) =>
      // A dependency can be a file the build looked for and did not find.
      (await fs.pathExists(filePath))
        ? loadTaggedFile(filePath, settings)
        : undefined,
    { concurrency: 20 }
  );
  return loaded.filter((item): item is LoadedTaggedFile => item !== undefined);
}

const recordPath = (generatedFilesDir: string): string =>
  path.join(generatedFilesDir, PLUGIN_NAME, 'visibility.json');

/**
 * Remember where the tags are, for this build and for the `llms-txt` command.
 * The record never leaves the site's own directory.
 */
export async function saveTaggedSources(
  { byId, affected }: TaggedSources,
  generatedFilesDir: string,
  siteDir: string
): Promise<void> {
  const record = recordPath(generatedFilesDir);
  if (byId.size === 0) {
    await fs.remove(record);
    return;
  }
  const relative = (file: string): string => path.relative(siteDir, file);
  await fs.outputJson(
    record,
    {
      byId: Object.fromEntries(
        [...byId].map(([id, file]) => [id, relative(file)])
      ),
      affected: [...affected].map(relative).sort(),
    },
    { spaces: JSON_INDENT }
  );
}

export async function loadTaggedSources(
  generatedFilesDir: string,
  siteDir: string
): Promise<TaggedSources> {
  const record = recordPath(generatedFilesDir);
  const { byId, affected } = (await fs.pathExists(record))
    ? ((await fs.readJson(record)) as {
        byId: Record<string, string>;
        affected: string[];
      })
    : { byId: {}, affected: [] };
  const absolute = (file: string): string => path.resolve(siteDir, file);
  return {
    byId: new Map(
      Object.entries(byId).map(([id, file]) => [id, absolute(file)])
    ),
    affected: new Set(affected.map(absolute)),
  };
}

/** The file a marker in built HTML came from, as it was when it was built. */
export async function loadMarkedFile(
  id: string,
  { byId }: TaggedSources,
  settings: VisibilitySettings
): Promise<LoadedTaggedFile> {
  const filePath = byId.get(id);
  const loaded = filePath
    ? await loadTaggedFile(filePath, settings)
    : undefined;
  if (loaded?.file.id !== id) {
    throw createProcessingError(
      `the <llms-only> content of ${
        filePath
          ? path.relative(settings.siteDir, filePath)
          : 'one of its files'
      } changed since the site was built. Build the site again`
    );
  }
  return loaded;
}
