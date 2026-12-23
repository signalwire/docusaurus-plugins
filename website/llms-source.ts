/**
 * Copyright (c) SignalWire, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import type {
  ComponentHandler,
  MdastNode,
  RenderPage,
  SourceOptions,
  TransformOutput,
} from '@signalwire/docusaurus-plugin-llms-txt/public';

/**
 * How this site turns its own components and pages into Markdown for
 * `markdown.contentSource: 'source'`. See
 * docs/llms-source-markdown.mdx for a page that uses every hook.
 */

/** `<TabItem>`: the label as a line of its own, then the content. */
const TabItem: ComponentHandler = async (node, ctx) => {
  const { label, value } = ctx.attributes(node);
  const title: MdastNode = {
    type: 'paragraph',
    children: [
      {
        type: 'strong',
        children: [{ type: 'text', value: String(label ?? value) }],
      },
    ],
  };
  return [title, ...(await ctx.children(node))];
};

/** Returning a string is enough when there are no children to keep. */
const EndpointExample: ComponentHandler = (node, ctx) => {
  const { method = 'GET', path } = ctx.attributes(node);
  if (typeof path !== 'string') {
    // Not handled: `unknownComponents` decides.
    return undefined;
  }
  return `\`${String(method)} ${path}\` with cURL:

\`\`\`bash
curl -X ${String(method)} https://api.example.com${path}
\`\`\``;
};

interface Endpoint {
  readonly method: string;
  readonly path: string;
  readonly parameters: Readonly<Record<string, string>>;
}

/** Pages described by front matter are written from that data. */
const renderPage: RenderPage = (ctx) => {
  const endpoint = ctx.frontMatter.endpoint as Endpoint | undefined;
  if (!endpoint) {
    // Every other page is processed normally.
    return undefined;
  }
  const rows = Object.entries(endpoint.parameters).map(
    ([name, description]) => `| \`${name}\` | ${description} |`
  );
  return `# ${ctx.title}

\`${endpoint.method} ${endpoint.path}\`

${ctx.description ?? ''}

| Parameter | Description |
| - | - |
${rows.join('\n')}
`;
};

/** Last step: the text that is written to the file. */
const transformOutput: TransformOutput = (markdown, ctx) =>
  ctx.frontMatter.endpoint
    ? `${markdown}\nThis page describes one endpoint of the example API.\n`
    : markdown;

const llmsSource: SourceOptions = {
  components: {
    Tabs: 'unwrap',
    TabItem,
    EndpointExample,
    Highlight: 'unwrap',
  },
  renderPage,
  transformOutput,
};

export default llmsSource;
