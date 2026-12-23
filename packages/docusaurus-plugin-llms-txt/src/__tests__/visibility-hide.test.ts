/**
 * Copyright (c) SignalWire, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */
import {
  admonitionTitleToDirectiveLabel,
  escapeMarkdownHeadingIds,
  unwrapMdxCodeBlocks,
} from '@docusaurus/utils';

import { DEFAULT_ADMONITION_KEYWORDS } from '../transformation/source/parser';
import { createTextFinder } from '../visibility/find-texts';
import { hideFromMetadata } from '../visibility/front-matter';
import { parseMarker, readTaggedFile } from '../visibility/hide';
import { preprocessMapped } from '../visibility/mapped-text';

import type { SiteMarkdownConfig } from '../types';
import type { HideMode } from '../visibility/hide';

const settings = {
  siteDir: '/site',
  markdown: { format: 'mdx' } as SiteMarkdownConfig,
  admonitionKeywords: [],
};

function hide(
  text: string,
  mode: HideMode = 'comment',
  file = 'docs/page.mdx',
  frontMatter: Record<string, unknown> = {}
): string {
  const tagged = readTaggedFile(
    { filePath: `/site/${file}`, text, frontMatter },
    settings
  );
  return tagged ? tagged.hide(mode) : text;
}

const lines = (...text: string[]): string => `${text.join('\n')}\n`;

/** Markers with a short name instead of an id. */
const withMarkers = (text: string, file?: string): string =>
  hide(text, 'marker', file).replace(/(?<=data-llms="\w+-)[\da-f]+/g, 'ID');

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

describe('visibility tags in a source file', () => {
  it.each(cases)('applies them for %s', (_name, source, expected) => {
    expect(hide(source)).toBe(expected);
    expect(hide(source)).not.toMatch(/secret|geheim/i);
    expect(hide(source, 'marker')).not.toMatch(/secret|geheim/i);
    expect(hide(source, 'blank')).not.toMatch(/secret|geheim/i);
  });

  it.each([
    ['no tags', '# Title\r\n\r\nText\u2028 <b>x</b>\n'],
    ['tags in code only', '`<llms-only>`\n\n```\n</llms-ignore>\n```\n'],
    ['another tag', '<llms-other />\n'],
  ])('leaves a file with %s alone', (_name, source) => {
    expect(hide(source)).toBe(source);
  });

  it('marks blocks and spans with ids that say nothing', () => {
    const source =
      '<llms-only>\n\nx\n\n</llms-only>\n\na <llms-ignore>b</llms-ignore> <llms-only>c</llms-only>\n';
    expect(withMarkers(source)).toBe(
      '<template data-llms="only-ID-0"/>\n\na <template data-llms="start-ID-0"/>b<template data-llms="end-ID-0"/> <template data-llms="only-ID-1"/>\n'
    );
    const value = /(?<=data-llms=")[^"]+/.exec(hide(source, 'marker'))?.[0];
    expect(parseMarker(value)).toEqual({
      kind: 'only',
      fileId: expect.stringMatching(/^[\da-f]{12}$/) as string,
      index: 0,
    });
  });

  it('keeps the ids of headings', () => {
    expect(withMarkers('## Shared <llms-only>x</llms-only>\n')).toBe(
      '## Shared<template data-llms="only-ID-0"/>\n'
    );
    expect(withMarkers('## A <llms-only>x</llms-only> B\n')).toBe(
      '## A <template data-llms="only-ID-0"/>B\n'
    );
    expect(hide('## A <llms-ignore>x</llms-ignore> B\n')).toBe('## A x B\n');
  });

  it('marks CommonMark files with HTML that is not a paragraph', () => {
    const source =
      '<llms-only>\n\nx\n\n</llms-only>\n\na <llms-only>b</llms-only> <b>{c}</b>\n';
    const frontMatter = { mdx: { format: 'md' } };
    expect(
      hide(source, 'marker', 'a.md', frontMatter).replace(
        /-[\da-f]{12}-/g,
        '-ID-'
      )
    ).toBe(
      '<?llms?><template data-llms="only-ID-0"></template>\n\na <template data-llms="only-ID-1"></template><b>{c}</b>\n'
    );
    expect(hide(source, 'comment', 'a.md', frontMatter)).toBe(
      '\n\na <b>{c}</b>\n'
    );
  });

  it('gives every version of a file its own id', () => {
    const id = (text: string, file: string): string | undefined =>
      readTaggedFile(
        { filePath: `/site/${file}`, text, frontMatter: {} },
        settings
      )?.id;
    const text = '<llms-only>x</llms-only>';
    expect(id(text, 'a.mdx')).toBe(id(`\uFEFF${text}`, 'a.mdx'));
    expect(id(text, 'a.mdx')).not.toBe(id(text, 'b.mdx'));
    expect(id(text, 'a.mdx')).not.toBe(id(`${text} `, 'a.mdx'));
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
  ])('names the place of %s', (_name, source, message) => {
    expect(() => hide(source)).toThrow(message);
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
      hide(source, 'comment', 'docs/page.md', { mdx: { format: 'md' } })
    ).toThrow(message);
  });
});

describe('preprocessMapped', () => {
  it('changes a text like Docusaurus does', () => {
    const source = lines(
      '# A {#a}',
      '',
      '```mdx-code-block',
      '<Tabs>',
      '```',
      '',
      '````mdx-code-block',
      '```js',
      'x',
      '```',
      '````',
      '',
      ':::note Zoë title',
      '',
      'x {#not-an-id}',
      '',
      ':::',
      '',
      '> :::tip[Label]',
      '> :::',
      '',
      '## B {/* c */} {#b}'
    );
    for (const text of [source, source.replace(/\n/g, '\r\n')]) {
      const keywords = [...DEFAULT_ADMONITION_KEYWORDS];
      const mapped = preprocessMapped(text, undefined, keywords);
      expect(mapped.text).toBe(
        admonitionTitleToDirectiveLabel(
          escapeMarkdownHeadingIds(unwrapMdxCodeBlocks(text)),
          keywords
        )
      );
      expect(text.charAt(mapped.toOriginal(mapped.text.indexOf('Zoë')))).toBe(
        'Z'
      );
    }
  });
});

describe('hideFromMetadata', () => {
  const read = async (fileContent: string): Promise<string> => {
    const markdown = {} as SiteMarkdownConfig;
    hideFromMetadata(markdown, { ...settings, markdown });
    // A second instance of the plugin must not wrap it twice.
    hideFromMetadata(markdown, { ...settings, markdown });
    const { content } = await markdown.parseFrontMatter!({
      filePath: '/site/docs/page.mdx',
      fileContent,
      defaultParseFrontMatter: () =>
        Promise.resolve({ frontMatter: {}, content: fileContent }),
    });
    return content;
  };

  it('removes the tags from what titles and excerpts are read from', async () => {
    await expect(
      read(
        '# Title <llms-only>secret</llms-only>\n\n<llms-only>secret</llms-only>\n\nA <llms-ignore>b</llms-ignore> c\n'
      )
    ).resolves.toBe('# Title\n\n\nA b c');
  });

  it('leaves other files and files with errors alone', async () => {
    await expect(read('x')).resolves.toBe('x');
    await expect(read('<llms-only>')).resolves.toBe('<llms-only>');
  });
});

describe('createTextFinder', () => {
  it('finds texts of any length in one pass', () => {
    const find = createTextFinder(['abc', 'bcdefgh', 'needle', 'abc']);
    expect(find(Buffer.from('xxabcdefghxx'))).toEqual(
      new Set(['abc', 'bcdefgh'])
    );
    expect(find(Buffer.from('needl'))).toEqual(new Set());
    expect(find(Buffer.from('a needle'))).toEqual(new Set(['needle']));
    expect(createTextFinder([])(Buffer.from('x')).size).toBe(0);
  });

  it('agrees with a plain search', () => {
    const random = (length: number, seed: number): string =>
      Array.from({ length }, (_, at) =>
        'abcd'.charAt(
          Math.floor((((at + seed) * 2654435761) % 2 ** 32) / 8192) % 4
        )
      ).join('');
    const data = random(5000, 7);
    const texts = Array.from({ length: 60 }, (_, at) =>
      at % 2 ? data.slice(at * 70, at * 70 + 4 + at) : random(4 + at, at * 31)
    );
    expect(createTextFinder(texts)(Buffer.from(data))).toEqual(
      new Set(texts.filter((text) => data.includes(text)))
    );
  });
});
