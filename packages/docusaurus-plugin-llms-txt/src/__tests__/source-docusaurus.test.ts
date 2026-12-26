/**
 * Copyright (c) SignalWire, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */
import npm2yarn from '@docusaurus/remark-plugin-npm2yarn';
import remarkMath from 'remark-math';

import { createTestSite } from './source-test-site';

import type { PageOptions, TestSite } from './source-test-site';

const lines = (...text: string[]): string => `${text.join('\n')}\n`;

/** What Docusaurus and its theme understand, and how it is exported. */
describe('Docusaurus features', () => {
  let site: TestSite;

  beforeEach(async () => {
    site = await createTestSite();
  });
  afterEach(() => site.remove());

  const body = async (source: string, options?: PageOptions): Promise<string> =>
    (await site.render(source, options)).replace(/^# Source title\n\n?/, '');

  describe("the site's own remark plugins", () => {
    it('keeps the syntax of remark-math', async () => {
      const math = lines(
        'The $a_{b}$ and **$\\frac{a}{b c}$** here.',
        '',
        '- $$',
        '  \\begin{aligned}',
        '  x_1 &= 2 \\\\',
        '  \\end{aligned}',
        '  $$'
      );
      await expect(
        body(math, { docs: { remarkPlugins: [remarkMath] } })
      ).resolves.toBe(math);
      expect(site.logger.warn).not.toHaveBeenCalled();
    });

    it('exports what npm2yarn makes of a code block', async () => {
      await expect(
        body('```bash npm2yarn\nnpm install x\n```', {
          docs: { remarkPlugins: [[npm2yarn, { converters: ['yarn'] }]] },
        })
      ).resolves.toBe(
        lines(
          '**npm**',
          '',
          '```bash',
          'npm install x',
          '```',
          '',
          '**Yarn**',
          '',
          '```bash',
          'yarn add x',
          '```'
        )
      );
    });

    it('sees nodes that a plugin renders as another element', async () => {
      const kbd = () => (tree: { children: object[] }) => {
        tree.children.push({
          type: 'shortcut',
          data: {
            hName: 'kbd',
            hProperties: { className: ['key'] },
            hChildren: [{ type: 'text', value: 'Ctrl' }],
          },
        });
      };
      await expect(
        body('Text.', { docs: { beforeDefaultRemarkPlugins: [kbd] } })
      ).resolves.toBe('Text.\n\n`Ctrl`\n');
    });
  });

  it('replaces emoji shortcodes only as the site does', async () => {
    const text = ':rocket: `:rocket:` :nope: at 10:30:00\n';
    await expect(body(text)).resolves.toBe(
      '🚀 `:rocket:` :nope: at 10:30:00\n'
    );
    await expect(
      body(text, { siteConfig: { markdown: { emoji: false } } })
    ).resolves.toBe(text);
  });

  it('keeps Mermaid diagrams as code', async () => {
    const diagram = '```mermaid\ngraph TD;\n  A-->B;\n```\n';
    await expect(
      body(diagram, { siteConfig: { markdown: { mermaid: true } } })
    ).resolves.toBe(diagram);
  });

  it('keeps superscript and subscript', async () => {
    await expect(body('E = mc<sup>2</sup>, H<sub>2</sub>O')).resolves.toBe(
      'E = mc<sup>2</sup>, H<sub>2</sub>O\n'
    );
  });

  it('keeps the columns of a table with cells that span others', async () => {
    await expect(
      body(
        lines(
          '<table>',
          '  <thead><tr><th>A</th><th>B</th><th>C</th></tr></thead>',
          '  <tbody>',
          '    <tr><td rowSpan={2}>1</td><td>2</td><td>3</td></tr>',
          '    <tr><td>4</td><td>5</td></tr>',
          '    <tr><td colSpan="2">6</td><td>7</td></tr>',
          '  </tbody>',
          '</table>'
        )
      )
    ).resolves.toBe(
      lines(
        '| A | B | C |',
        '| - | - | - |',
        '| 1 | 2 | 3 |',
        '|   | 4 | 5 |',
        '| 6 |   | 7 |'
      )
    );
  });

  describe('theme components', () => {
    it('writes tabs one after the other', async () => {
      await expect(
        body(
          lines(
            "import Tabs from '@theme/Tabs';",
            "import TabItem from '@theme/TabItem';",
            '',
            '<Tabs groupId="os">',
            '  <TabItem value="mac" label="macOS">Use *brew*.</TabItem>',
            '  <TabItem value="win">',
            '',
            '    ```sh',
            '    winget install x',
            '    ```',
            '',
            '  </TabItem>',
            '</Tabs>',
            '',
            "<Tabs values={[{value: 'a', label: 'First'}]}>",
            '  <TabItem value="a">One.</TabItem>',
            '</Tabs>'
          )
        )
      ).resolves.toBe(
        lines(
          '**macOS**',
          '',
          'Use *brew*.',
          '',
          '**win**',
          '',
          '```sh',
          'winget install x',
          '```',
          '',
          '**First**',
          '',
          'One.'
        )
      );
    });

    it('writes CodeBlock as a fence with its language and title', async () => {
      await expect(
        body(
          lines(
            "import CodeBlock from '@theme/CodeBlock';",
            "import source from '!!raw-loader!./example.ts';",
            '',
            '<CodeBlock language="jsx" title="/src/a.js" showLineNumbers>',
            '{`function a() {',
            // MDX takes two columns off, also on the site.
            '    return <b>*x*</b>;',
            '',
            '}`}',
            '</CodeBlock>',
            '',
            '<CodeBlock className="language-ts">{source}</CodeBlock>',
            '',
            '<CodeBlock>plain</CodeBlock>'
          ),
          { files: { 'docs/example.ts': 'const a: string = `x`;\n\n// b\n' } }
        )
      ).resolves.toBe(
        lines(
          '```jsx title="/src/a.js"',
          'function a() {',
          '  return <b>*x*</b>;',
          '',
          '}',
          '```',
          '',
          '```ts',
          'const a: string = `x`;',
          '',
          '// b',
          '```',
          '',
          '```',
          'plain',
          '```'
        )
      );
    });

    it('writes details and admonitions', async () => {
      await expect(
        body(
          lines(
            '<Details summary="More *info*">Hidden.</Details>',
            '',
            '<details>',
            '  <summary>Even *more*</summary>',
            '',
            '  - a',
            '</details>',
            '',
            '<Admonition type="tip" title="Use it">Text.</Admonition>'
          )
        )
      ).resolves.toBe(
        lines(
          '**More \\*info\\***',
          '',
          'Hidden.',
          '',
          '**Even *more***',
          '',
          '- a',
          '',
          '> **Tip: Use it**',
          '>',
          '> Text.'
        )
      );
    });

    it('keeps and reports one with a label it cannot read', async () => {
      const admonition =
        '<Admonition title={<b>x</b>}>\n  Text.\n</Admonition>\n';
      await expect(body(admonition)).resolves.toBe(admonition);
      expect(site.logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('- <Admonition> on /docs/source')
      );
    });

    it('can be replaced by a rule', async () => {
      await expect(
        body('<Tabs><TabItem value="a">x</TabItem></Tabs>', {
          markdown: { components: { TabItem: 'unwrap', Tabs: 'keep' } },
        })
      ).resolves.toBe('<Tabs>x</Tabs>\n');
    });
  });

  it('finds images by import, require() and useBaseUrl()', async () => {
    const svg = '<svg width="9" height="9"></svg>';
    await expect(
      body(
        lines(
          "import useBaseUrl from '@docusaurus/useBaseUrl';",
          "import logo from './logo.png';",
          '',
          '<img src={logo} alt="A" />',
          '',
          '<img src={require("./logo.png").default} alt="B" />',
          '',
          '<img src={useBaseUrl("/img/c.png")} alt="C" />',
          '',
          '<Card image={logo} />'
        ),
        {
          siteConfig: { baseUrl: '/base/' },
          files: {
            'docs/logo.png': svg,
            'build/assets/images/logo-0123456789abcdef0123456789abcdef.png':
              svg,
          },
        }
      )
    ).resolves.toBe(
      lines(
        '![A](/base/assets/images/logo-0123456789abcdef0123456789abcdef.png)',
        '',
        '![B](/base/assets/images/logo-0123456789abcdef0123456789abcdef.png)',
        '',
        '![C](/base/img/c.png)',
        '',
        '<Card image="/base/assets/images/logo-0123456789abcdef0123456789abcdef.png" />'
      )
    );
  });
});
