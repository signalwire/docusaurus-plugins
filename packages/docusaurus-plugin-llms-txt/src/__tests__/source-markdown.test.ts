/**
 * Copyright (c) SignalWire, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */
import { visit } from 'unist-util-visit';

import { cachedRoute, createTestSite } from './source-test-site';

import type { PageOptions, TestSite } from './source-test-site';
import type { MdastNode, SourceContext, SourceOptions } from '../types';

describe('Markdown from source', () => {
  let site: TestSite;

  beforeEach(async () => {
    site = await createTestSite();
  });
  afterEach(() => site.remove());

  /** The page without its title. */
  const body = async (source: string, options?: PageOptions): Promise<string> =>
    (await site.render(source, options)).replace(/^# Source title\n\n?/, '');
  const withSource = (source: SourceOptions): PageOptions => ({ source });
  /** Why the page is not generated when nothing may stay unresolved. */
  const reasons = async (
    source: string,
    options?: PageOptions
  ): Promise<readonly string[]> => {
    const result = await site.run(source, {
      ...options,
      source: { unknownComponents: 'fallback', ...options?.source },
    });
    return result.kind === 'fallback' ? result.reasons : [];
  };

  describe('component handlers', () => {
    it('accepts nodes, a node, a Markdown string, null and undefined', async () => {
      const markdown = await body(
        [
          '<Nodes title="N">kept</Nodes>',
          '<Node />',
          '<Text />',
          '<Gone>removed</Gone>',
          '<Default>default</Default>',
        ].join('\n\n'),
        withSource({
          unknownComponents: 'unwrap',
          components: {
            Nodes: async (node, ctx) => [
              {
                type: 'heading',
                depth: 3,
                children: [
                  { type: 'text', value: String(ctx.attributes(node).title) },
                ],
              },
              ...(await ctx.children(node)),
            ],
            Node: () => ({ type: 'thematicBreak' }),
            Text: () => '**bold** and `{code}` <b>\n\n- item',
            Gone: () => null,
            Default: () => undefined,
          },
        })
      );
      expect(markdown).toBe(
        '### N\n\nkept\n\n---\n\n**bold** and `{code}` <b>\n\n- item\n\ndefault\n'
      );
    });

    it('works inline, in headings and in table cells', async () => {
      const components: SourceOptions['components'] = {
        Badge: async (node, ctx) => [
          { type: 'strong', children: await ctx.children(node) },
        ],
        Icon: () => null,
        Key: (node, ctx) => `\`${String(ctx.attributes(node).k)}\``,
        Multi: () => 'one\n\ntwo',
      };
      await expect(
        body(
          [
            '## Status <Badge>beta</Badge> <Icon /> {#status}',
            '',
            'Press <Key k="A" /> now <Icon /> please.',
            '',
            '| A | B |',
            '| - | - |',
            '| <Badge>new</Badge> | <Multi /> |',
          ].join('\n'),
          withSource({ components })
        )
      ).resolves.toBe(
        [
          '## Status **beta**',
          '',
          'Press `A` now please.',
          '',
          '| A       | B            |',
          '| ------- | ------------ |',
          '| **new** | one<br />two |',
          '',
        ].join('\n')
      );
    });

    it("supports 'unwrap' and 'remove'", async () => {
      await expect(
        body(
          '<Wrap>\n  Kept.\n\n  <Drop>Dropped.</Drop>\n</Wrap>',
          withSource({ components: { Wrap: 'unwrap', Drop: 'remove' } })
        )
      ).resolves.toBe('Kept.\n');
    });

    it('handles member names and does not look rules up on the prototype', async () => {
      await expect(
        body(
          '<Tabs.Item>x</Tabs.Item>',
          withSource({ components: { 'Tabs.Item': 'unwrap' } })
        )
      ).resolves.toBe('x\n');
      await expect(reasons('<constructor />')).resolves.toEqual([
        'component <constructor>',
      ]);
    });

    it('can override built-in handling of HTML elements and admonitions', async () => {
      await expect(
        body(
          'a <kbd>b</kbd>\n\n:::note[Title]\nText\n:::',
          withSource({
            components: {
              kbd: 'unwrap',
              Admonition: (node, ctx) =>
                `${String(ctx.attributes(node).type)}/${String(ctx.attributes(node).title)}`,
            },
          })
        )
      ).resolves.toBe('a b\n\nnote/Title\n');
    });

    it('gives handlers the page context', async () => {
      let seen: SourceContext | undefined;
      await site.run('<Probe />', {
        frontMatter: { title: 'T', description: 'D', api: 'x' },
        source: {
          components: {
            Probe: (_node, ctx) => {
              seen = ctx;
              return null;
            },
          },
        },
      });
      expect(seen).toMatchObject({
        sourcePath: `${site.siteDir}/docs/source.mdx`,
        routePath: '/docs/source',
        siteDir: site.siteDir,
        frontMatter: { title: 'T', description: 'D', api: 'x' },
        content: '<Probe />',
        title: 'T',
        description: 'D',
        logger: site.logger,
      });
    });

    it('parses and serializes through the context', async () => {
      await expect(
        body(
          '<Probe><Inner>a_b</Inner></Probe>',
          withSource({
            components: {
              Inner: 'unwrap',
              Probe: async (node, ctx) => {
                const nodes = await ctx.parse('<Inner>**{1 + 1}**</Inner>');
                const plain = await ctx.parse('{x} **y**', { format: 'md' });
                return {
                  type: 'code',
                  lang: 'text',
                  value: [
                    ctx.toMarkdown(await ctx.children(node)),
                    ctx.toMarkdown(nodes),
                    ctx.toMarkdown(plain),
                  ].join('|'),
                };
              },
            },
          })
        )
      ).resolves.toBe('```text\na_b|**2**|{x} **y**\n```\n');
    });

    it('processes components inside returned nodes, not endlessly', async () => {
      const components: SourceOptions['components'] = {
        Outer: (node) => node.children,
        Inner: () => 'inner',
        Loop: (_node, ctx) => ctx.parse('<Loop />'),
        Same: (node) => node,
      };
      await expect(
        body('<Outer><Inner /></Outer>', withSource({ components }))
      ).resolves.toBe('inner\n');
      const [loop] = await reasons('<Loop />', withSource({ components }));
      expect(loop).toContain('nested too deeply');
      await expect(
        reasons('<Same />', withSource({ components }))
      ).resolves.toEqual(['component <Same>']);
    });

    it('falls back with the component name when a handler throws', async () => {
      await expect(
        reasons(
          '<Bad />',
          withSource({
            components: {
              Bad: () => {
                throw new Error('boom');
              },
            },
          })
        )
      ).resolves.toEqual(['component <Bad>: boom']);
    });
  });

  describe('hooks that misbehave', () => {
    it('says which hook returned something it must not return', async () => {
      const wrong = <T>(value: unknown): T => value as T;
      await expect(
        reasons('<Bad />', withSource({ components: { Bad: () => wrong(5) } }))
      ).resolves.toEqual([
        'component <Bad>: a handler must return mdast nodes, a string, null or undefined, not 5',
      ]);
      await expect(
        reasons('x', withSource({ renderPage: () => wrong(null) }))
      ).resolves.toEqual([
        'renderPage: must return a string, an mdast root or undefined',
      ]);
      await expect(
        reasons('x', withSource({ transformOutput: () => wrong(undefined) }))
      ).resolves.toEqual(['transformOutput: must return a string']);
      await expect(
        reasons(
          'x',
          withSource({ renderPage: () => Promise.reject(new Error('boom')) })
        )
      ).resolves.toEqual(['renderPage: boom']);
    });

    it('names the page while a hook does not settle', async () => {
      jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
      try {
        let settle = (_value: string): void => undefined;
        const started = new Promise<void>((resolve) => {
          const pending = site.run(
            'x',
            withSource({
              renderPage: () => {
                resolve();
                return new Promise<string>((done) => {
                  settle = done;
                });
              },
            })
          );
          void pending;
        });
        await started;
        jest.advanceTimersByTime(30_000);
        expect(site.logger.warn).toHaveBeenCalledWith(
          expect.stringContaining('/docs/source')
        );
        settle('done');
      } finally {
        jest.useRealTimers();
      }
    });

    it('is not affected by nodes that a hook shares between pages', async () => {
      const link: MdastNode = {
        type: 'link',
        url: './b',
        children: [{ type: 'text', value: 'B' }],
      };
      const render = (folder: string): Promise<string> =>
        body('<Shared />', {
          sourceFilePath: `docs/${folder}/a.mdx`,
          routePath: `/docs/${folder}/a`,
          routes: [cachedRoute(`/docs/${folder}/b`)],
          source: { components: { Shared: () => link } },
        });
      await expect(render('one')).resolves.toBe('[B](/docs/one/b.md)\n');
      await expect(render('two')).resolves.toBe('[B](/docs/two/b.md)\n');
    });
  });

  describe('attributes', () => {
    const attributesOf = async (
      jsx: string,
      prefix = ''
    ): Promise<Record<string, unknown> | undefined> => {
      let seen: Record<string, unknown> | undefined;
      await site.run(`${prefix}${jsx}`, {
        source: {
          components: {
            X: (node, ctx) => {
              seen = ctx.attributes(node);
              return null;
            },
          },
        },
      });
      return seen;
    };

    it('evaluates static expressions', async () => {
      await expect(
        attributesOf(
          [
            `<X a="s &amp; t" flag n={-1.5} t={\`a${'$'}{1 + 1}\`} nil={null}`,
            '  o={{"k": [1, {b: true}], ["c" + 1]: "d", ...{e: 1}}}',
            '  cond={true ? "yes" : "no"} {...{spread: 1}} />',
          ].join('\n')
        )
      ).resolves.toEqual({
        a: 's & t',
        flag: true,
        n: -1.5,
        t: 'a2',
        nil: null,
        o: { k: [1, { b: true }], c1: 'd', e: 1 },
        cond: 'yes',
        spread: 1,
      });
    });

    it('resolves names bound by export const, and front matter', async () => {
      await expect(
        attributesOf(
          '<X url={base + "/x"} item={list[1].name} title={frontMatter.title} />',
          'export const base = "https://a.b", list = [{name: "p"}, {name: "q"}];\n\n'
        )
      ).resolves.toEqual({
        url: 'https://a.b/x',
        item: 'q',
        title: 'Source title',
      });
    });

    it('never runs code: anything else is undefined', async () => {
      const marker = '__llmsEvaluated';
      const attributes = await attributesOf(
        [
          `<X call={globalThis.${marker} = 1} fn={() => 1} env={process.env}`,
          '  proto={({}).constructor.constructor("return 1")()} missing={nope} />',
        ].join('\n')
      );
      expect(attributes).toEqual({
        call: undefined,
        fn: undefined,
        env: undefined,
        proto: undefined,
        missing: undefined,
      });
      expect(Object.keys(attributes ?? {})).toHaveLength(5);
      expect(globalThis).not.toHaveProperty(marker);
    });

    it('does not let an object literal reach a prototype', async () => {
      const attributes = await attributesOf(
        '<X o={{"__proto__": {"polluted": 1}}} p={"a".constructor} />'
      );
      expect(({} as Record<string, unknown>).polluted).toBeUndefined();
      expect(attributes?.p).toBeUndefined();
    });
  });

  describe('components without a rule', () => {
    it.each([
      ['a tag and its props', '<Card title="A" n={1 + x} {...rest} open />'],
      ['content on one line', '<Badge kind={kind}>new</Badge> and <Icon />.'],
      [
        'blocks',
        '<Tabs>\n  <Tab label="npm">\n    Text.\n\n    - item\n  </Tab>\n</Tabs>',
      ],
      [
        'a value over several lines',
        '<Table\n  rows={[\n    1,\n    2,\n  ]}\n/>',
      ],
      [
        'an expression',
        'Value: {compute({ a: 1 })}.\n\n{list.map((i) => <B i={i} />)}',
      ],
      ['quotes', '<Card title=\'Say "hi"\' />'],
    ])('keeps %s as written', async (_name, markdown) => {
      await expect(body(markdown)).resolves.toBe(`${markdown}\n`);
    });

    it('processes the content of a tag it keeps', async () => {
      await expect(
        body(
          [
            "import Icon from './icon';",
            "export const version = '2.1';",
            '',
            '<Card href="/docs/t">',
            '  Version {version}, [guide](/docs/t). <Key k="A" />',
            '  {/* comment */}',
            '',
            '  <Card><Drop /></Card>',
            '</Card>',
          ].join('\n'),
          {
            routes: [cachedRoute('/docs/t')],
            markdown: { relativePaths: false },
            ...withSource({
              components: {
                Key: (node, ctx) => `\`${String(ctx.attributes(node).k)}\``,
                Drop: 'remove',
              },
            }),
          }
        )
      ).resolves.toBe(
        '<Card href="/docs/t">\n  Version 2.1, [guide](https://example.com/docs/t.md). `A`\n\n  <Card />\n</Card>\n'
      );
    });

    it('fits it in headings, table cells and code', async () => {
      await expect(
        body(
          [
            '## Status <Badge>beta</Badge>',
            '',
            '<h3><Icon n={{\n  a: 1,\n}} /> Title</h3>',
            '',
            '<table><tr><td>',
            '',
            '<Card a={x || y}>',
            '',
            '  Text',
            '',
            '</Card>',
            '',
            '</td><td>{a || b}</td></tr></table>',
            '',
            'Run <code>get <Version /> {id()}</code>.',
          ].join('\n')
        )
      ).resolves.toBe(
        [
          '## Status <Badge>beta</Badge>',
          '',
          '### <Icon n={{ a: 1, }} /> Title',
          '',
          '| <Card a={x \\|\\| y}>Text</Card> | {a \\|\\| b} |',
          '| ------------------------------ | ---------- |',
          '',
          'Run `get <Version /> {id()}`.',
          '',
        ].join('\n')
      );
    });

    it('survives handlers that move it or return their own node', async () => {
      const components: SourceOptions['components'] = {
        Wrap: async (node, ctx) => [
          { type: 'blockquote', children: await ctx.children(node) },
        ],
        Same: (node) => node,
      };
      await expect(
        body(
          '<Wrap>\n  <Card>{x()} a</Card>\n</Wrap>\n\n<Same a="b" />',
          withSource({ components })
        )
      ).resolves.toBe('> <Card>{x()} a</Card>\n\n<Same a="b" />\n');
    });

    it('keeps partials, links and JSON values it cannot resolve', async () => {
      const markdown = [
        '<Missing a="b" />',
        '[x](./missing.mdx) ![y](./missing.png)',
        '{require("./missing.json").a}',
      ].join('\n\n');
      await expect(
        body(`import Missing from './_missing.mdx';\n\n${markdown}`)
      ).resolves.toBe(`${markdown}\n`);
    });
  });

  describe('unknownComponents and fallbacks', () => {
    const page =
      'Before.\n\n<Unknown a={x()}>Inside.</Unknown>\n\nValue: {compute()}.';

    it("'fallback' reports every reason once", async () => {
      await expect(
        reasons(`${page}\n\n<Unknown />\n\n<Other />`)
      ).resolves.toEqual([
        'component <Unknown>',
        'expression {compute()}',
        'component <Other>',
      ]);
    });

    it("'unwrap' keeps children, 'remove' drops them", async () => {
      await expect(
        body(page, withSource({ unknownComponents: 'unwrap' }))
      ).resolves.toBe('Before.\n\nInside.\n\nValue: .\n');
      await expect(
        body(page, withSource({ unknownComponents: 'remove' }))
      ).resolves.toBe('Before.\n\nValue: .\n');
    });

    it('falls back on a syntax error', async () => {
      const [reason] = await reasons('Text.\n\n<Open>');
      expect(reason).toContain('Expected a closing tag for `<Open>`');
    });

    it('applies visibility tags in a CommonMark file', async () => {
      const options = {
        sourceFilePath: 'docs/source.md',
        siteConfig: { markdown: { format: 'detect' } },
      } as const;
      await expect(
        body(
          'A <llms-only>b</llms-only><llms-ignore>c</llms-ignore> {d}.\n\n<llms-ignore>\n\nx\n\n</llms-ignore>\n\n<llms-only>\n\n- *y*\n\n</llms-only>\n\n<llms-only>\nz\n</llms-only>',
          options
        )
      ).resolves.toBe('A b {d}.\n\n- *y*\n\nz\n');
      await expect(reasons('<llms-ignore>\n\nx', options)).resolves.toEqual([
        '<llms-ignore> is not closed in the block it was opened in',
      ]);
    });

    it('has the tags as unknown components when they are off', async () => {
      await expect(
        reasons('<llms-only>a</llms-only>', {
          markdown: { visibilityTags: false },
        })
      ).resolves.toEqual(['component <llms-only>']);
    });
  });

  describe('renderPage', () => {
    it('takes over a page, or leaves it to normal processing', async () => {
      const source: SourceOptions = {
        renderPage: (ctx) =>
          ctx.frontMatter.api ? `Rendered **{raw}** [t](/docs/t)` : undefined,
      };
      await expect(
        site.render('<Broken', {
          frontMatter: { title: 'API', api: 'eJx' },
          routes: [cachedRoute('/docs/t')],
          source,
        })
      ).resolves.toBe('# API\n\nRendered **{raw}** [t](/docs/t.md)\n');
      await expect(body('Normal.', { source })).resolves.toBe('Normal.\n');
    });

    it('accepts an mdast root and keeps its H1', async () => {
      await expect(
        site.render('Ignored.', {
          source: {
            renderPage: () => ({
              type: 'root',
              children: [
                {
                  type: 'heading',
                  depth: 1,
                  children: [{ type: 'text', value: 'Mine' }],
                },
              ],
            }),
          },
        })
      ).resolves.toBe('# Mine\n');
    });

    it('renders a route without a Markdown source from its HTML metadata', async () => {
      await site.write(
        'build/docs/tags/index.html',
        '<html><head><title>Tags | Site</title><meta name="description" content="All tags"></head><body><h1>Tags</h1></body></html>'
      );
      const seen: SourceContext[] = [];
      const renderPage: SourceOptions['renderPage'] = (ctx) => {
        seen.push(ctx);
        return ctx.sourcePath ? undefined : `${ctx.description ?? ''}!`;
      };
      const { createSourceProcessor } =
        await import('../transformation/source-file-processor');
      const { getConfig } = await import('../config');
      const process = (source: SourceOptions) =>
        createSourceProcessor({
          config: getConfig({ markdown: { contentSource: 'source', source } }),
          siteConfig: { baseUrl: '/' },
          siteDir: site.siteDir,
          outDir: site.outDir,
          siteUrl: '',
          logger: site.logger,
          routeLookup: new Map(),
          sourceLookup: new Map(),
        }).process(cachedRoute('/docs/tags'));

      await expect(process({ renderPage })).resolves.toMatchObject({
        kind: 'source',
        doc: { title: 'Tags', description: 'All tags' },
      });
      expect(seen[0]).toMatchObject({
        sourcePath: undefined,
        content: '',
        frontMatter: {},
      });
      // Not handled, or no hook at all: built HTML, and not a fallback.
      await expect(process({ renderPage: () => undefined })).resolves.toEqual({
        kind: 'no-source',
      });
      await expect(process({})).resolves.toEqual({ kind: 'no-source' });
    });
  });

  it('runs source.remarkPlugins while JSX and metastrings are present', async () => {
    const codeTitles = () => (tree: unknown) => {
      visit(tree as never, (node: MdastNode, index, parent: MdastNode) => {
        const title = /title="(?<title>[^"]+)"/.exec(String(node.meta ?? ''))
          ?.groups?.title;
        if (node.type === 'code' && title && index !== undefined) {
          node.meta = null;
          parent.children?.splice(index, 0, {
            type: 'paragraph',
            children: [{ type: 'inlineCode', value: title }],
          });
        }
        if (node.type === 'mdxJsxFlowElement' && node.name === 'Old') {
          node.name = 'New';
        }
      });
    };
    await expect(
      body(
        '```js title="a.js" {1}\nx\n```\n\n<Old>text</Old>',
        withSource({
          remarkPlugins: [codeTitles as never],
          components: { New: 'unwrap' },
        })
      )
    ).resolves.toBe('`a.js`\n\n```js\nx\n```\n\ntext\n');
  });

  it('runs transformOutput last', async () => {
    await expect(
      site.render('Text.', {
        source: {
          transformOutput: async (markdown, ctx) =>
            `${markdown}\nSource: ${ctx.routePath}\n`,
        },
      })
    ).resolves.toBe('# Source title\n\nText.\n\nSource: /docs/source\n');
  });

  it('runs markdown.remarkPlugins on the finished tree', async () => {
    const shout = () => (tree: unknown) => {
      visit(tree as never, 'text', (node: MdastNode) => {
        node.value = String(node.value).toUpperCase();
      });
    };
    await expect(
      site.render('<B>text</B>', {
        source: { components: { B: 'unwrap' } },
        markdown: { remarkPlugins: [shout as never] },
      })
    ).resolves.toBe('# SOURCE TITLE\n\nTEXT\n');
  });

  describe('partials', () => {
    it('inlines nested partials, props and children', async () => {
      const result = await site.run(
        [
          'import Outer, {toc} from "./_outer.mdx";',
          'import Shared from "@site/snippets/shared.mdx";',
          'import Alias from "@snip/alias.md";',
          '',
          '<Outer name="World" flag>',
          '  Child **text**.',
          '</Outer>',
          '',
          '<Shared />',
          '',
          '<Alias />',
        ].join('\n'),
        {
          files: {
            'docs/_outer.mdx':
              '---\nx: 1\n---\nimport Inner from "../deep/_inner.mdx";\n\n## Hello {props.name}\n\n{props.children}\n\n<Inner n={props.name} />\n',
            'deep/_inner.mdx': 'Inner {props.n}, [link](./near.mdx).\n',
            'snippets/shared.mdx': 'Shared.\n',
            'other/alias.md': 'Alias {props.missing}.\n',
          },
          routes: [
            cachedRoute('/deep/near', { sourceFilePath: 'deep/near.mdx' }),
          ],
          source: { aliases: { '@snip': 'other' } },
        }
      );
      expect(result).toMatchObject({
        kind: 'source',
        dependencies: [
          'deep/_inner.mdx',
          'docs/_outer.mdx',
          'other/alias.md',
          'snippets/shared.mdx',
        ],
      });
      const fs = await import('fs-extra');
      await expect(
        fs.readFile(`${site.outDir}/docs/source.md`, 'utf8')
      ).resolves.toBe(
        [
          '# Source title',
          '',
          '## Hello World',
          '',
          'Child **text**.',
          '',
          'Inner World, [link](/deep/near.md).',
          '',
          'Shared.',
          '',
          'Alias .',
          '',
        ].join('\n')
      );
    });

    it('lets a rule replace an imported partial', async () => {
      await expect(
        body(
          'import Note from "./_missing.mdx";\n\n<Note />',
          withSource({ components: { Note: () => 'ruled' } })
        )
      ).resolves.toBe('ruled\n');
    });

    it('does not read outside the site directory and the aliases', async () => {
      const imports = [
        '../../../etc/hosts.md',
        '@site/../outside.mdx',
        'some-package/file.mdx',
        './_gone.mdx',
      ];
      await expect(
        reasons(
          `${imports.map((file, index) => `import P${index} from "${file}";`).join('\n')}\n\n${imports.map((_, index) => `<P${index} />`).join('\n\n')}`
        )
      ).resolves.toEqual([
        'partial "../../../etc/hosts.md" is outside the site directory and the configured aliases',
        'partial "@site/../outside.mdx" is outside the site directory and the configured aliases',
        'unresolved partial "some-package/file.mdx"',
        'partial not found: docs/_gone.mdx',
      ]);
    });

    it('keeps the footnotes of a page and its partials apart', async () => {
      await expect(
        body(
          'import Part from "./_part.mdx"\n\nA[^1]\n\n<Part />\n\n[^1]: page',
          {
            files: { 'docs/_part.mdx': 'B[^1]\n\n[^1]: partial\n' },
          }
        )
      ).resolves.toBe('A[^1]\n\nB[^1-2]\n\n[^1-2]: partial\n\n[^1]: page\n');
    });

    it('stops at a partial that includes itself', async () => {
      const [reason] = await reasons(
        'import Loop from "./_loop.mdx";\n\n<Loop />',
        {
          files: {
            'docs/_loop.mdx': 'import Loop from "./_loop.mdx";\n\n<Loop />\n',
          },
        }
      );
      expect(reason).toContain('nested too deeply');
    });
  });

  describe('imported JSON', () => {
    const files = {
      'docs/data/list.json': '{"items":["a","b"],"note":"From JSON"}',
      'docs/_part.mdx':
        'import data from "./data/list.json";\n\nPart: {data.note}\n',
    };

    it('reaches attributes, spreads, expressions and partials', async () => {
      const result = await site.run(
        [
          'import Part from "./_part.mdx";',
          'import data from "./data/list.json";',
          '',
          '<List {...require("./data/list.json")} />',
          '',
          '<List items={data.items} note={require("@site/docs/data/list.json").note} />',
          '',
          '{data.note} {data.items[1]}',
          '',
          '<Part />',
        ].join('\n'),
        {
          files,
          source: {
            components: {
              List: (node, ctx) => {
                const { items, note } = ctx.attributes(node);
                return `${String(note)}: ${(items as string[]).join(', ')}`;
              },
            },
          },
        }
      );
      expect(result).toMatchObject({
        kind: 'source',
        dependencies: ['docs/_part.mdx', 'docs/data/list.json'],
      });
      const fs = await import('fs-extra');
      await expect(
        fs.readFile(`${site.outDir}/docs/source.md`, 'utf8')
      ).resolves.toBe(
        '# Source title\n\nFrom JSON: a, b\n\nFrom JSON: a, b\n\nFrom JSON b\n\nPart: From JSON\n'
      );
    });

    it('is only read from the site directory and the aliases', async () => {
      const read = (file: string): Promise<readonly string[]> =>
        reasons(
          `<List {...require("${file}")} />`,
          withSource({
            components: {
              List: (node, ctx) => JSON.stringify(ctx.attributes(node)),
            },
          })
        );
      await expect(read('../../../etc/secret.json')).resolves.toEqual([
        'JSON file "../../../etc/secret.json" is outside the site directory and the configured aliases',
      ]);
      await expect(read('some-package/data.json')).resolves.toEqual([
        'unresolved JSON file "some-package/data.json"',
      ]);
      await expect(read('./gone.json')).resolves.toEqual([
        'JSON file not found: docs/gone.json',
      ]);
    });

    it('does not make other calls static', async () => {
      const [reason] = await reasons('{require("./code.js")}', {
        files: { 'docs/code.js': 'module.exports = "ran";' },
      });
      expect(reason).toContain('expression');
      await expect(
        reasons('{load("./data/list.json")}', { files })
      ).resolves.toHaveLength(1);
    });
  });

  describe('MDX syntax', () => {
    it('drops imports, exports and comments', async () => {
      await expect(
        body(
          'import X from "x";\nexport const a = 1;\n\nText {/* note */} more.\n\n{/* block */}\n\n<!-- html -->\n\nValue {a + 1}{" "}\nend.'
        )
      ).resolves.toBe('Text more.\n\nValue 2\nend.\n');
    });

    it('keeps comments that are code', async () => {
      await expect(
        body('`<!-- a -->`\n\n```html\n<!-- b -->\n```')
      ).resolves.toBe('`<!-- a -->`\n\n```html\n<!-- b -->\n```\n');
    });

    it('copies fenced code verbatim and reduces the info string', async () => {
      const code =
        '  indented {braces} <Tag attr={1}>\n\n\\_ & `ticks` ``` \n:::note';
      await expect(
        body(
          `<Wrap>\n\n  \`\`\`\`tsx{1,3} title="x" showLineNumbers\n${code
            .split('\n')
            .map((line) => (line ? `  ${line}` : line))
            .join('\n')}\n  \`\`\`\`\n\n</Wrap>`,
          withSource({ components: { Wrap: 'unwrap' } })
        )
      ).resolves.toBe(`\`\`\`\`tsx\n${code}\n\`\`\`\`\n`);
    });

    it('does not turn indentation inside JSX into code', async () => {
      await expect(
        body(
          [
            '<Tabs>',
            '    <Tab>',
            '        Deeply indented text.',
            '',
            '        - item',
            '          - nested',
            '',
            '        ```js',
            '        const a = {',
            '          b: 1',
            '        };',
            '        ```',
            '    </Tab>',
            '</Tabs>',
          ].join('\n'),
          withSource({ components: { Tabs: 'unwrap', Tab: 'unwrap' } })
        )
      ).resolves.toBe(
        'Deeply indented text.\n\n- item\n  - nested\n\n```js\nconst a = {\n  b: 1\n};\n```\n'
      );
    });

    it.each([
      [':::note\n\nText.\n\n:::', '> **Note:** Text.\n'],
      [
        ':::tip[Use `x`]\n\nText.\n\n- a\n\n:::',
        '> **Tip: Use `x`**\n>\n> Text.\n>\n> - a\n',
      ],
      [
        ':::caution Old title\n\nText.\n\n:::',
        '> **Caution: Old title**\n>\n> Text.\n',
      ],
      [
        '::::info\n\n:::danger\n\nInner.\n\n:::\n\n::::',
        '> **Info:**\n>\n> > **Danger:** Inner.\n',
      ],
      [
        '<Admonition type="warning" title="T">Text.</Admonition>',
        '> **Warning: T**\n>\n> Text.\n',
      ],
    ])('renders admonitions: %s', async (source, expected) => {
      await expect(body(source)).resolves.toBe(expected);
    });

    it('supports custom admonition keywords and leaves other containers alone', async () => {
      await expect(
        body(
          ':::release\n\nText.\n\n:::\n\n:::unknown[x]{a=b}\n\nText.\n\n:::',
          {
            source: { admonitionKeywords: ['release'] },
          }
        )
      ).resolves.toBe(
        '> **Release:** Text.\n\n:::unknown[x]{a=b}\n\nText.\n\n:::\n'
      );
    });

    it('does not eat text that looks like a directive', async () => {
      const text =
        'At 10:30, call sip:user@host with :AccountSid or ::name and a:b[c]{d}.';
      await expect(body(text.replace('{d}', '\\{d}'))).resolves.toBe(
        `${text}\n`
      );
    });

    it('converts HTML written as JSX', async () => {
      await expect(
        body(
          [
            '<p align="center"><b>Bold</b> <a href="/x">link</a><br/>next <kbd>K</kbd></p>',
            '',
            '<ul><li>one</li><li>two</li></ul>',
            '',
            '<img src="https://a.b/c.png" alt="C" width={10} />',
            '',
            '<table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td>1</td><td><code>2</code></td></tr></tbody></table>',
            '',
            '<details><summary>More</summary>Hidden text.</details>',
            '',
            '<pre><code className="language-sh">{`a\\n  b`}</code></pre>',
            '',
            '<>Fragment</>',
          ].join('\n')
        )
      ).resolves.toBe(
        [
          '**Bold** [link](/x)\\',
          'next `K`',
          '',
          '- one',
          '- two',
          '',
          '![C](https://a.b/c.png)',
          '',
          '| A | B   |',
          '| - | --- |',
          '| 1 | `2` |',
          '',
          '**More**',
          '',
          'Hidden text.',
          '',
          '```sh',
          'a',
          '  b',
          '```',
          '',
          'Fragment',
          '',
        ].join('\n')
      );
    });

    it('does not nest bold, italic or strikethrough in itself', async () => {
      await expect(
        body(
          [
            '<details><summary><b>Title</b></summary>x</details>',
            '**a <b>b</b>** *c <em>d</em>* <del>~~e~~</del>',
            ':::note[**F**]\n\ng\n\n:::',
          ].join('\n\n')
        )
      ).resolves.toBe(
        '**Title**\n\nx\n\n**a b** *c d* ~~e~~\n\n> **Note: F**\n>\n> g\n'
      );
    });

    it('keeps blocks apart that become inline Markdown', async () => {
      await expect(
        body(
          [
            '<img src="https://a.b/1.png" />',
            '<img src="https://a.b/2.png" />',
            '{1}',
            '{2}',
            '<b>x</b> <b>y</b>',
            '<pre>\n{`  z`}\n</pre>',
          ].join('\n\n')
        )
      ).resolves.toBe(
        '![](https://a.b/1.png)\n\n![](https://a.b/2.png)\n\n1\n\n2\n\n**x** **y**\n\n```\n  z\n```\n'
      );
    });

    it('keeps a heading with a line break on one line', async () => {
      await expect(body('## A <br /> b')).resolves.toBe('## A b\n');
    });

    it('removes heading ids in both syntaxes', async () => {
      await expect(
        body('## One {#one}\n\n## Two {/* #two */}\n\n## {#x} not an id')
      ).resolves.toBe('## One\n\n## Two\n\n## {#x} not an id\n');
    });

    it('applies llms-only and llms-ignore', async () => {
      await expect(
        body(
          '<llms-only>For models.</llms-only>\n\n<llms-ignore>For people.</llms-ignore>\n\nA <llms-ignore>x</llms-ignore> b.'
        )
      ).resolves.toBe('For models.\n\nA b.\n');
    });

    it('reports a reference whose definition was removed', async () => {
      await expect(
        reasons(
          '[text][id]\n\n<llms-ignore>\n\n[id]: https://a.b\n\n</llms-ignore>'
        )
      ).resolves.toEqual(['unresolved reference "id"']);
    });
  });

  describe('site markdown config', () => {
    it('honors format, preprocessor, parseFrontMatter and mdx1Compat', async () => {
      await expect(
        site.render('A {brace} <b>x</b>', {
          sourceFilePath: 'docs/source.md',
          siteConfig: { markdown: { format: 'detect' } },
          source: { unknownComponents: 'unwrap' },
        })
      ).resolves.toBe('# Source title\n\nA {brace} <b>x</b>\n');
      await expect(
        site.render('A SECRET', {
          frontMatter: { title: 'T', mdx: { format: 'md' } },
          siteConfig: {
            markdown: {
              format: 'mdx',
              preprocessor: ({ fileContent }) =>
                fileContent.replace('SECRET', '{public}'),
              parseFrontMatter: async (params) => {
                const result = await params.defaultParseFrontMatter(params);
                return {
                  ...result,
                  frontMatter: { ...result.frontMatter, title: 'Parsed' },
                };
              },
            },
          },
        })
      ).resolves.toBe('# Parsed\n\nA {public}\n');
      // future.v4 turns the compatibility syntaxes off.
      const [reason] = await reasons('<!-- x -->', {
        siteConfig: { markdown: { mdx1Compat: { comments: false } } },
      });
      expect(reason).toContain('Unexpected character `!`');
    });
  });

  describe('readable output', () => {
    it.each([
      'snake_case, [optional], 2 * 3 * 4, a~b, #tag, 1) x, $var, R&D and C:\\dir',
      'See https://example.com/a_b?c=d&e=f_g and user@example.com.',
      '[text](https://example.com/a_b?x=(1)&y=2)',
      'Use <YOUR_ID>, \\<b> or a \\*literal\\* star.',
      '`a_b` | `c`',
      '- a\n- b\n\n  text\n- c',
      '1. a\n2. b',
      '| a          | b |\n| ---------- | - |\n| `x \\| y_z` | c |',
      'Line one\nline two\\\nline three',
      '- [ ] open\n- [x] done',
      'Note.[^1]\n\n[^1]: Footnote.',
      '**bold**, *it*, ~~gone~~ and ***both***',
      '> quote\n>\n> - list',
    ])('round-trips %j', async (markdown) => {
      // MDX itself needs the placeholder escaped.
      const source = markdown.replace('<YOUR', '\\<YOUR');
      await expect(body(source)).resolves.toBe(`${markdown}\n`);
    });

    it('handles a page with thousands of references quickly', async () => {
      const markdown = Array.from(
        { length: 2000 },
        (_, index) =>
          `- a \\* b [r${index}] [optional]\n\n[r${index}]: https://a.b/${index}`
      ).join('\n\n');
      const start = performance.now();
      const output = await body(markdown);
      expect(performance.now() - start).toBeLessThan(15_000);
      expect(output).toContain('b [r1999] [optional]');
    }, 60_000);

    it('lets remarkStringify options win', async () => {
      await expect(
        body('- a\n\n***\n\n*b*', {
          markdown: {
            remarkStringify: { bullet: '*', rule: '*', emphasis: '_' },
          },
        })
      ).resolves.toBe('* a\n\n***\n\n_b_\n');
    });
  });

  it('does not share state between pages', async () => {
    const [first, second] = await Promise.all([
      site.render('export const a = 1;\n\n{a}', {
        sourceFilePath: 'docs/one.mdx',
        routePath: '/docs/one',
      }),
      site.run('{a}', {
        sourceFilePath: 'docs/two.mdx',
        routePath: '/docs/two',
      }),
    ]);
    expect(first).toContain('\n1\n');
    expect(second).toMatchObject({ kind: 'source' });
    await expect(
      site.render('{a}', {
        sourceFilePath: 'docs/two.mdx',
        routePath: '/docs/two',
      })
    ).resolves.toContain('\n{a}\n');
  });
});
