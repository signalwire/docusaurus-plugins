/**
 * Copyright (c) SignalWire, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import { toString } from 'mdast-util-to-string';

import { LLMS_IGNORE_TAG, LLMS_ONLY_TAG } from '../constants';

import type { MdastNode } from '../types';

type DefinitionKind = 'definition' | 'footnoteDefinition';

function definitionKey(kind: DefinitionKind, identifier: string): string {
  return `${kind}:${identifier.trim().toLowerCase()}`;
}

/** Lookup key of a definition node, else undefined. */
export function definedKey(node: MdastNode): string | undefined {
  return node.type === 'definition' || node.type === 'footnoteDefinition'
    ? definitionKey(node.type, String(node.identifier))
    : undefined;
}

/** Key of the definition a reference node needs, else undefined. */
export function referencedKey(node: MdastNode): string | undefined {
  if (node.type === 'linkReference' || node.type === 'imageReference') {
    return definitionKey('definition', String(node.identifier));
  }
  if (node.type === 'footnoteReference') {
    return definitionKey('footnoteDefinition', String(node.identifier));
  }
  return undefined;
}

export function visitTree(
  node: MdastNode,
  visitor: (_node: MdastNode, _parents: readonly MdastNode[]) => void,
  parents: readonly MdastNode[] = []
): void {
  visitor(node, parents);
  if (node.children) {
    const path = [...parents, node];
    node.children.forEach((child) => visitTree(child, visitor, path));
  }
}

/** Add the document-level definitions needed by references in a payload. */
export function appendReferencedDefinitions(
  payloadRoot: MdastNode,
  documentRoot: MdastNode
): void {
  const available = new Map<string, MdastNode>();
  visitTree(documentRoot, (node) => {
    const key = definedKey(node);
    if (key && !available.has(key)) {
      available.set(key, node);
    }
  });

  payloadRoot.children ??= [];
  let changed = true;
  while (changed) {
    changed = false;
    const present = new Set<string>();
    const references = new Set<string>();
    visitTree(payloadRoot, (node) => {
      const defined = definedKey(node);
      const referenced = referencedKey(node);
      if (defined) {
        present.add(defined);
      }
      if (referenced) {
        references.add(referenced);
      }
    });
    for (const key of references) {
      const definition = available.get(key);
      if (!present.has(key) && definition) {
        payloadRoot.children.push(definition);
        changed = true;
      }
    }
  }
}

export function isMdxElement(node: MdastNode, name?: string): boolean {
  return (
    (node.type === 'mdxJsxFlowElement' || node.type === 'mdxJsxTextElement') &&
    typeof node.name === 'string' &&
    (name === undefined || node.name === name)
  );
}

export function isLlmsOnly(node: MdastNode): boolean {
  return isMdxElement(node, LLMS_ONLY_TAG);
}

export function isLlmsIgnore(node: MdastNode): boolean {
  return isMdxElement(node, LLMS_IGNORE_TAG);
}

/** Markdown that says nothing once it is empty. */
const MEANINGLESS_WHEN_EMPTY = new Set([
  'blockquote',
  'delete',
  'emphasis',
  'heading',
  'link',
  'linkReference',
  'list',
  'listItem',
  'paragraph',
  'strong',
]);

/**
 * Return a cloned LLM-facing tree: unwrap only nodes and delete ignore nodes.
 */
export function projectLlmsChildren(
  children: readonly MdastNode[]
): MdastNode[] {
  return children.flatMap((child) => {
    if (isLlmsIgnore(child)) {
      return [];
    }
    if (isLlmsOnly(child)) {
      return projectLlmsChildren(child.children ?? []);
    }
    if (!child.children) {
      return [child];
    }
    const projected = projectLlmsChildren(child.children);
    const isEmptied =
      projected.length === 0 &&
      child.children.length > 0 &&
      MEANINGLESS_WHEN_EMPTY.has(child.type);
    return isEmptied ? [] : [{ ...child, children: projected }];
  });
}

/** Paragraph that holds only JSX and expressions. */
export function isOnlyMdx(paragraph: MdastNode): boolean {
  let found = false;
  for (const child of paragraph.children ?? []) {
    if (
      child.type === 'mdxJsxTextElement' ||
      child.type === 'mdxTextExpression'
    ) {
      found = true;
    } else if (child.type !== 'text' || String(child.value).trim() !== '') {
      return false;
    }
  }
  return found;
}

export function markdownNodeText(node: MdastNode): string {
  return toString(node as never)
    .replace(/\s+/g, ' ')
    .trim();
}

export function isRelativeLocalUrl(url: string): boolean {
  return (
    url.length > 0 &&
    !url.startsWith('/') &&
    !url.startsWith('#') &&
    !url.startsWith('data:') &&
    !/^[a-z][a-z\d+.-]*:/i.test(url)
  );
}
