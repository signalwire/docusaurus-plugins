/**
 * Copyright (c) SignalWire, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */
import { DEFAULT_PARSE_FRONT_MATTER } from '@docusaurus/utils';
import remarkMath from 'remark-math';

import { withLlmsTags } from '..';
import { createTestSite, siteConfig } from './source-test-site';

import type { PageOptions, TestSite } from './source-test-site';
import type { MarkdownConfig } from '@docusaurus/types';

type SiteMarkdown = Partial<MarkdownConfig>;

/** The text that Docusaurus compiles for the site. */
const onSite = (
  fileContent: string,
  {
    file = 'docs/page.mdx',
    markdown = {},
  }: { file?: string; markdown?: SiteMarkdown } = {}
): string =>
  withLlmsTags(siteConfig({ markdown }).markdown).preprocessor({
    filePath: `/site/${file}`,
    fileContent,
  });

/** The text that Docusaurus takes titles, excerpts and tags from. */
const inMetadata = async (
  fileContent: string,
  markdown: SiteMarkdown = {}
): Promise<{ frontMatter: Record<string, unknown>; content: string }> =>
  withLlmsTags(siteConfig({ markdown }).markdown).parseFrontMatter({
    filePath: '/site/docs/page.mdx',
    fileContent,
    defaultParseFrontMatter: DEFAULT_PARSE_FRONT_MATTER,
  });

const lines = (...text: string[]): string => `${text.join('\n')}\n`;

const cases: [string, string, string][] = [
  [
    'blocks',
    lines(
      'Before.',
      '',
      '<llms-only>',
      '',
      '## Secret heading',
      '',
      'Secret.',
      '',
      '</llms-only>',
      '',
      '<llms-ignore>',
      '',
      'Shown.',
      '',
      '</llms-ignore>',
      '',
      'After.'
    ),
    lines(
      'Before.',
      '',
      '{/* */}',
      '',
      '{/* */}',
      '',
      'Shown.',
      '',
      '{/* */}',
      '',
      'After.'
    ),
  ],
  [
    'inline tags',
    'a <llms-only>secret</llms-only> b, c<llms-ignore>shown</llms-ignore>d.\n',
    'a {/* */} b, c{/* */}shown{/* */}d.\n',
  ],
  [
    'adjacent tags',
    'Go <llms-ignore>here</llms-ignore><llms-only>secret</llms-only>.\n',
    'Go {/* */}here{/* */}{/* */}.\n',
  ],
  [
    'tags in each other',
    lines(
      '<llms-ignore>',
      '',
      'Shown.',
      '',
      '<llms-only>secret</llms-only>',
      '',
      '<llms-ignore>',
      '',
      'Shown too.',
      '',
      '</llms-ignore>',
      '',
      '</llms-ignore>',
      '',
      '<llms-only>',
      '',
      '<llms-ignore>secret</llms-ignore> secret',
      '',
      '<llms-only>secret</llms-only>',
      '',
      '</llms-only>'
    ),
    lines(
      '{/* */}',
      '',
      'Shown.',
      '',
      '{/* */}',
      '',
      '{/* */}',
      '',
      'Shown too.',
      '',
      '{/* */}',
      '',
      '{/* */}',
      '',
      '{/* */}'
    ),
  ],
  [
    'lists, block quotes, tables and admonitions',
    lines(
      '- One <llms-only>secret</llms-only>',
      '- Two',
      '',
      '  <llms-only>',
      '',
      '  secret',
      '',
      '  </llms-only>',
      '',
      '> Quote <llms-ignore>shown</llms-ignore>',
      '>',
      '> <llms-only>secret</llms-only>',
      '',
      '| A | B <llms-only>secret</llms-only> |',
      '| - | - |',
      '| 1 | <llms-only>secret</llms-only> |',
      '',
      ':::note[Title <llms-only>secret</llms-only>]',
      '',
      '<llms-only>',
      '',
      'secret',
      '',
      '</llms-only>',
      '',
      'Text.',
      '',
      ':::'
    ),
    lines(
      '- One {/* */}',
      '- Two',
      '',
      '  {/* */}',
      '',
      '> Quote {/* */}shown{/* */}',
      '>',
      '> {/* */}',
      '',
      '| A | B {/* */} |',
      '| - | - |',
      '| 1 | {/* */} |',
      '',
      ':::note[Title]',
      '',
      '{/* */}',
      '',
      'Text.',
      '',
      ':::'
    ),
  ],
  [
    'JSX components around the tags and inside them',
    lines(
      '<Tabs>',
      '  <TabItem value="a">',
      '    <llms-only>secret <Badge text="secret" /></llms-only>',
      '    <llms-ignore><Badge text="shown" /></llms-ignore>',
      '  </TabItem>',
      '</Tabs>'
    ),
    lines(
      '<Tabs>',
      '  <TabItem value="a">',
      '    {/* */}',
      '    {/* */}<Badge text="shown" />{/* */}',
      '  </TabItem>',
      '</Tabs>'
    ),
  ],
  [
    'Windows line ends',
    'a\r\n\r\n<llms-only>\r\n\r\nsecret\r\n\r\n</llms-only>\r\n\r\nb <llms-only>secret</llms-only>\r\n',
    'a\r\n\r\n{/* */}\r\n\r\nb {/* */}\r\n',
  ],
  [
    'text outside ASCII before the tags',
    'Zoë 👩‍💻 “schön” <llms-only>geheim</llms-only> ünd <llms-ignore>größer 🎉</llms-ignore>.\n',
    'Zoë 👩‍💻 “schön” {/* */} ünd {/* */}größer 🎉{/* */}.\n',
  ],
  [
    'comments, heading ids and code next to the tags',
    lines(
      '<!-- <llms-only>in a comment</llms-only> -->',
      '',
      '## Title {#custom}',
      '',
      '`<llms-only>code</llms-only>` <llms-only>secret</llms-only>',
      '',
      '```mdx',
      '<llms-only>',
      'code',
      '</llms-only>',
      '```',
      '',
      '## Other <llms-only>secret</llms-only> {#other}',
      '',
      '<llms-only>',
      '',
      '```md',
      'secret',
      '```',
      '',
      '</llms-only>'
    ),
    lines(
      '<!-- <llms-only>in a comment</llms-only> -->',
      '',
      '## Title {#custom}',
      '',
      '`<llms-only>code</llms-only>` {/* */}',
      '',
      '```mdx',
      '<llms-only>',
      'code',
      '</llms-only>',
      '```',
      '',
      '## Other {#other}',
      '',
      '{/* */}'
    ),
  ],
  [
    'front matter, whatever is in it',
    lines(
      '---',
      'title: "<llms-only> explained"',
      'description: Zoë',
      '---',
      '',
      '<llms-only>secret</llms-only> a'
    ),
    lines(
      '---',
      'title: "<llms-only> explained"',
      'description: Zoë',
      '---',
      '',
      '{/* */} a'
    ),
  ],
  [
    'link definitions that the rest of the page needs',
    lines(
      'See [guide].',
      '',
      '<llms-only>',
      '',
      'Secret [other].',
      '',
      '[guide]: ./guide.mdx',
      '[other]: ./other.mdx',
      '',
      '</llms-only>'
    ),
    lines('See [guide].', '', '{/* */}', '', '[guide]: ./guide.mdx'),
  ],
  [
    'imports that nothing else uses',
    lines(
      "import Secret from './_secret.mdx';",
      "import Shown from './_shown.mdx';",
      "import './style.css';",
      '',
      '<llms-only><Secret /><Shown /></llms-only>',
      '',
      '<Shown />'
    ),
    lines(
      "import Shown from './_shown.mdx';",
      "import './style.css';",
      '',
      '{/* */}',
      '',
      '<Shown />'
    ),
  ],
];

describe('withLlmsTags on the site', () => {
  it.each(cases)('applies the tags for %s', async (_name, source, expected) => {
    expect(onSite(source)).toBe(expected);
    expect(onSite(source)).not.toMatch(/secret|geheim/i);
    const { content } = await inMetadata(source);
    expect(content).not.toMatch(/secret|geheim|\{\/\*/i);
  });

  it.each([
    ['no tags', '# Title\r\n\r\nText\u2028 <b>x</b>\n'],
    ['tags in code only', '`<llms-only>`\n\n```\n</llms-ignore>\n```\n'],
    ['another tag', '<llms-other />\n'],
  ])('leaves a file with %s alone', (_name, source) => {
    expect(onSite(source)).toBe(source);
  });

  it('keeps the ids of headings', () => {
    expect(onSite('## Shared <llms-only>x</llms-only>\n')).toBe('## Shared\n');
    expect(onSite('## A <llms-only>x</llms-only> B\n')).toBe('## A B\n');
    expect(onSite('## A <llms-ignore>x</llms-ignore> B\n')).toBe('## A x B\n');
  });

  it.each([
    ['front matter', { file: 'a.mdx' }, '---\nmdx:\n  format: md\n---\n\n'],
    ['the site', { file: 'a.md', markdown: { format: 'detect' as const } }, ''],
  ])('applies them in CommonMark set by %s', (_name, options, start) => {
    expect(
      onSite(
        `${start}<llms-only>\n\nx\n\n</llms-only>\n\na <llms-only>b</llms-only> <b>{c}</b> <LLMS-IGNORE>d</LLMS-IGNORE>\n`,
        options
      )
    ).toBe(`${start}\n\na <b>{c}</b> d\n`);
  });

  it.each([
    [
      'a tag that is not closed',
      '---\ntitle: x\n---\n\nText\n\n<llms-only>\n\nx\n',
      /docs\/page\.mdx:7:1: .*llms-only/,
    ],
    [
      'a closing tag alone',
      'Zoë\n\nText </llms-ignore>\n',
      /docs\/page\.mdx:3:7: /,
    ],
    [
      'tags that overlap',
      '<llms-only>\n\n<llms-ignore>\n\nx\n\n</llms-only>\n\n</llms-ignore>\n',
      /docs\/page\.mdx:7:1: .*llms-only/,
    ],
    [
      'attributes',
      'Text\n\n<llms-only for="x">x</llms-only>\n',
      /docs\/page\.mdx:3:1: <llms-only> takes no attributes/,
    ],
    [
      'tags in an expression',
      '\n{show && <llms-only>x</llms-only>}\n',
      /docs\/page\.mdx:2:10: <llms-only> is used inside JavaScript/,
    ],
    [
      'tags in an export',
      'export const a = <llms-ignore>x</llms-ignore>;\n\n{a}\n',
      /docs\/page\.mdx:1:18: <llms-ignore> is used inside JavaScript/,
    ],
    [
      'a footnote that is needed elsewhere',
      'A[^1]\n\n<llms-only>\n\n[^1]: x\n\n</llms-only>\n',
      /docs\/page\.mdx:5:1: footnote \[\^1\]/,
    ],
  ])('names the place of %s', async (_name, source, message) => {
    expect(() => onSite(source)).toThrow(message);
    await expect(inMetadata(source)).rejects.toThrow(message);
  });

  it.each([
    [
      'not closed',
      'Text\n\n<llms-only>\n\nx\n',
      /page\.md:3:1: <llms-only> is/,
    ],
    ['not opened', 'Text </llms-only>\n', /page\.md:1:6: <\/llms-only> closes/],
  ])('names the place of a CommonMark tag %s', (_name, source, message) => {
    expect(() =>
      onSite(source, { file: 'docs/page.md', markdown: { format: 'md' } })
    ).toThrow(message);
  });

  it('names the place in the file, whatever Docusaurus rewrites before it', () => {
    expect(() =>
      onSite(
        lines(
          '# A {#a}',
          '',
          '```mdx-code-block',
          '<Tabs>',
          '```',
          '',
          '```mdx-code-block',
          '</Tabs>',
          '```',
          '',
          ':::note Zoë title',
          '',
          '<llms-only x>y</llms-only>',
          '',
          ':::'
        )
      )
    ).toThrow(/docs\/page\.mdx:13:1: /);
  });

  it('runs the hooks of the site after the tags are gone', async () => {
    const markdown: SiteMarkdown = {
      preprocessor: ({ fileContent }) => `${fileContent}!`,
      parseFrontMatter: async (params) => {
        const { content } = await params.defaultParseFrontMatter(params);
        return { frontMatter: { title: 'Own' }, content };
      },
    };
    const source = 'a <llms-only>b</llms-only>';
    expect(onSite(source, { markdown })).toBe('a {/* */}!');
    await expect(inMetadata(source, markdown)).resolves.toEqual({
      frontMatter: { title: 'Own' },
      content: 'a',
    });
  });

  it('needs the plugins that add syntax MDX cannot read', () => {
    const fileContent = '$\\frac{a}{b c}$ <llms-only>d</llms-only>\n';
    expect(() => onSite(fileContent)).toThrow(
      /withLlmsTags\(markdown, \{ remark/
    );
    expect(
      withLlmsTags({}, { remarkPlugins: [remarkMath] }).preprocessor({
        filePath: '/site/a.mdx',
        fileContent,
      })
    ).toBe('$\\frac{a}{b c}$ {/* */}\n');
  });
});

describe('withLlmsTags in the exports', () => {
  let site: TestSite;

  beforeEach(async () => {
    site = await createTestSite();
  });
  afterEach(() => site.remove());

  const exported = async (
    source: string,
    { siteConfig: config, ...options }: PageOptions = {}
  ): Promise<string> =>
    (
      await site.render(source, {
        ...options,
        siteConfig: { ...config, markdown: withLlmsTags(config?.markdown) },
      })
    ).replace(/^# Source title\n\n?/, '');

  it('applies the opposite of what the site does', async () => {
    await expect(
      exported(
        lines(
          '<llms-only>For models.</llms-only>',
          '',
          '<llms-ignore>',
          '',
          '## For people',
          '',
          'Hidden. [guide]: x',
          '',
          '</llms-ignore>',
          '',
          '## Status <llms-only>of the API</llms-only>',
          '',
          '- A <llms-ignore>x</llms-ignore> b.',
          '',
          '| A <llms-ignore>x</llms-ignore> | <llms-only>B</llms-only> |',
          '| - | - |',
          '| 1 | <llms-ignore>2</llms-ignore><llms-only>3</llms-only> |'
        )
      )
    ).resolves.toBe(
      lines(
        'For models.',
        '',
        '## Status of the API',
        '',
        '- A b.',
        '',
        '| A | B |',
        '| - | - |',
        '| 1 | 3 |'
      )
    );
  });

  it('applies them in CommonMark', async () => {
    await expect(
      exported(
        'A <llms-only>b</llms-only><llms-ignore>c</llms-ignore> {d}.\n\n<llms-ignore>\n\nx\n\n</llms-ignore>\n\n<llms-only>\n\n- *y*\n\n</llms-only>\n\n<llms-only>\nz\n</llms-only>',
        {
          sourceFilePath: 'docs/source.md',
          siteConfig: { markdown: { format: 'detect' } },
        }
      )
    ).resolves.toBe('A b {d}.\n\n- *y*\n\nz\n');
  });

  it('applies them in partials from anywhere, and keeps their imports', async () => {
    await expect(
      exported(
        'import Part from "@site/snippets/part.mdx";\n\n<llms-only><Part /></llms-only>\n\n[id]\n\n<llms-ignore>\n\n[id]: https://a.b\n\n</llms-ignore>',
        {
          files: {
            'snippets/part.mdx':
              'Part <llms-only>for models</llms-only><llms-ignore>for people</llms-ignore>.\n',
          },
        }
      )
    ).resolves.toBe('Part for models.\n\n[id]\n\n[id]: https://a.b\n');
  });

  it('applies them to the title and the context of hooks', async () => {
    let content = '';
    await expect(
      exported(
        '# API <llms-only>reference</llms-only><llms-ignore>docs</llms-ignore>\n\nText.',
        {
          frontMatter: {},
          markdown: {
            transformOutput: (markdown, ctx) => {
              ({ content } = ctx);
              return markdown;
            },
          },
        }
      )
    ).resolves.toBe('# API reference\n\nText.\n');
    expect(content.trim()).toBe('# API reference\n\nText.');
  });

  it('fails for tags that nothing handles', async () => {
    await expect(site.run('a <llms-only>b</llms-only>')).rejects.toThrow(
      /docs\/source\.mdx[\s\S]*markdown: withLlmsTags\(/
    );
  });
});
