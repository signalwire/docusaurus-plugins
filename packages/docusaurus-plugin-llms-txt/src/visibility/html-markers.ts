/**
 * Copyright (c) SignalWire, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import { visit } from 'unist-util-visit';

import { parseMarker } from './hide';

import type { MdastNode } from '../types';
import type { Marker } from './hide';
import type { ElementContent, Nodes, Parents, Root } from 'hast';

/** Placeholder element, in memory only, that becomes finished Markdown. */
export const FILL_TAG = 'llms-fill';

/** Finished content of one `<llms-only>`. */
export interface LlmsOnlyFill {
  /** Part of a line of text rather than a block of its own. */
  readonly inline: boolean;
  readonly nodes: readonly MdastNode[];
  readonly spaceBefore: boolean;
  readonly spaceAfter: boolean;
}

/** What the `<llms-only>` tags of the files on a page stand for. */
export interface LlmsOnlyContent {
  readonly fills: ReadonlyMap<string, readonly LlmsOnlyFill[]>;
  /** Footnotes the content refers to. */
  readonly definitions: readonly MdastNode[];
  /**
   * Whether the meta description fits the Markdown too: it was written as
   * such, not taken from text that only people see.
   */
  readonly keepDescription: boolean;
}

/** Cheap test for whether built HTML can hold markers. */
export function mayHaveMarkers(html: string): boolean {
  // Minified HTML has no quotes around the value.
  return /\sdata-llms=["']?(?:only|start|end)-/.test(html);
}

function markerOf(node: Nodes): Marker | undefined {
  return node.type === 'element' && node.tagName === 'template'
    ? parseMarker(node.properties?.dataLlms)
    : undefined;
}

/** Markers of a page in document order. */
export function findMarkers(tree: Root): Marker[] {
  const markers: Marker[] = [];
  visit(tree, 'element', (node) => {
    const marker = markerOf(node);
    if (marker) {
      markers.push(marker);
    }
  });
  return markers;
}

const regionKey = ({ fileId, index }: Marker): string => `${fileId}-${index}`;

/** These keep their place in a table when nothing is left in them. */
const TABLE_PARTS = /^(?:table|thead|tbody|tfoot|tr|th|td)$/;

const isBlank = (node: ElementContent | Root['children'][number]): boolean =>
  node.type === 'text' && node.value.trim() === '';

/**
 * Apply the markers of built HTML: drop what `<llms-ignore>` holds, and leave
 * a placeholder element for each `<llms-only>`.
 */
export function applyMarkers(tree: Root, content: LlmsOnlyContent): Root {
  // An excerpt can end inside a region. Such a region has no end marker.
  const markers = findMarkers(tree);
  const unclosed = new Set<number>();
  markers.forEach((marker, at) => {
    if (marker.kind === 'start') {
      const next = markers
        .slice(at + 1)
        .find(
          (other) =>
            other.kind !== 'only' && regionKey(other) === regionKey(marker)
        );
      if (next?.kind !== 'end') {
        unclosed.add(at);
      }
    }
  });

  let at = -1;
  let ignored: string | undefined;

  const fill = (marker: Marker, inCell: boolean): ElementContent[] => {
    const found = content.fills.get(marker.fileId)?.[marker.index];
    if (!found) {
      throw new Error(`unknown <llms-only> marker ${regionKey(marker)}`);
    }
    const space: ElementContent = { type: 'text', value: ' ' };
    return [
      ...(found.inline && found.spaceBefore ? [{ ...space }] : []),
      {
        type: 'element',
        tagName: FILL_TAG,
        properties: { key: regionKey(marker), cell: inCell },
        // Whitespace around an element without text would collapse.
        children: [{ type: 'text', value: found.inline ? 'x' : '' }],
      },
      ...(found.inline && found.spaceAfter ? [{ ...space }] : []),
    ];
  };

  const apply = <T extends Parents>(parent: T, inCell: boolean): T => {
    const children: ElementContent[] = [];
    let endsHere = false;
    for (const child of parent.children as ElementContent[]) {
      const marker = markerOf(child);
      if (marker) {
        at += 1;
        if (marker.kind === 'only' && ignored === undefined) {
          children.push(...fill(marker, inCell));
        } else if (marker.kind === 'start' && ignored === undefined) {
          ignored = regionKey(marker);
          endsHere = unclosed.has(at);
        } else if (marker.kind === 'end' && ignored === regionKey(marker)) {
          ignored = undefined;
        }
        continue;
      }
      const wasIgnored = ignored !== undefined;
      if (child.type !== 'element') {
        if (!wasIgnored) {
          children.push(child);
        }
        continue;
      }
      const next = apply(child, inCell || /^t[dh]$/.test(child.tagName));
      const isEmptied =
        next.children.every(isBlank) &&
        !child.children.every(isBlank) &&
        !TABLE_PARTS.test(child.tagName);
      if (!isEmptied && !(wasIgnored && next.children.length === 0)) {
        children.push(next);
      }
    }
    if (endsHere) {
      ignored = undefined;
    }
    return { ...parent, children };
  };
  return apply(tree, false);
}
