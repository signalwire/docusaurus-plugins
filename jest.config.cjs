/**
 * Copyright (c) SignalWire, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

const THEME_SRC = '<rootDir>/packages/docusaurus-theme-llms-txt/src';

/**
 * `@docusaurus/*` and `@theme/*` are webpack aliases injected by
 * @docusaurus/core at build time, so nothing resolves them under Jest.
 * `@theme/*` maps onto the theme's real sources (that IS our code under test);
 * the `@docusaurus/*` entries map onto hand-written stand-ins in test/mocks.
 */
const themeModuleNameMapper = {
  '\\.(css|scss|sass)$': '<rootDir>/test/mocks/style.cjs',

  '^@docusaurus/router$': '<rootDir>/test/mocks/docusaurus/router.ts',
  '^@docusaurus/ExecutionEnvironment$':
    '<rootDir>/test/mocks/docusaurus/ExecutionEnvironment.ts',
  '^@docusaurus/useBaseUrl$': '<rootDir>/test/mocks/docusaurus/useBaseUrl.ts',
  '^@docusaurus/useGlobalData$':
    '<rootDir>/test/mocks/docusaurus/useGlobalData.ts',
  '^@docusaurus/Translate$': '<rootDir>/test/mocks/docusaurus/Translate.tsx',
  '^@docusaurus/theme-common$':
    '<rootDir>/test/mocks/docusaurus/theme-common.ts',

  '^@signalwire/docusaurus-theme-llms-txt/hooks$': `${THEME_SRC}/hooks/index.ts`,
  '^@signalwire/docusaurus-theme-llms-txt/react-icons$': `${THEME_SRC}/reactIcons.ts`,
  '^@theme/(.*)$': `${THEME_SRC}/theme/$1`,
};

const tsTransform = {
  '^.+\\.tsx?$': ['ts-jest', { tsconfig: '<rootDir>/tsconfig.test.json' }],
};

const tsPipelineTransform = {
  '^.+\\.[jt]sx?$': ['ts-jest', { tsconfig: '<rootDir>/tsconfig.test.json' }],
};

const pluginPipelineTests = [
  '<rootDir>/packages/docusaurus-plugin-llms-txt/src/__tests__/llms-tags*.test.ts',
  '<rootDir>/packages/docusaurus-plugin-llms-txt/src/__tests__/source-*.test.ts',
];

const common = {
  rootDir: __dirname,
  transform: tsTransform,
  moduleFileExtensions: ['ts', 'tsx', 'js', 'jsx', 'json'],
  // Lets tests inside packages/ reach the shared harness without a relative
  // path that climbs out of their own package.
  moduleNameMapper: {
    '^@test/(.*)$': '<rootDir>/test/$1',
    // The plugin is ESM, whose relative imports have the extension of the
    // compiled file.
    '^(\\.{1,2}/.*)\\.js$': ['$1.ts', '$1.js'],
  },
  testPathIgnorePatterns: [
    '/node_modules/',
    '/development/',
    '/website/',
    '/lib/',
  ],
  modulePathIgnorePatterns: ['/development/', '/lib/'],
};

module.exports = {
  projects: [
    {
      ...common,
      displayName: 'monorepo',
      testEnvironment: 'node',
      testMatch: ['<rootDir>/__tests__/**/*.test.ts'],
    },
    {
      ...common,
      displayName: 'plugin',
      testEnvironment: 'node',
      testMatch: [
        '<rootDir>/packages/docusaurus-plugin-llms-txt/**/__tests__/**/*.test.ts',
      ],
      testPathIgnorePatterns: [
        ...common.testPathIgnorePatterns,
        '/llms-tags[^/]*\\.test\\.ts$',
        '/source-[^/]+\\.test\\.ts$',
      ],
    },
    {
      ...common,
      displayName: 'plugin-pipeline',
      testEnvironment: 'node',
      resolver: '<rootDir>/test/esm-resolver.cjs',
      testMatch: pluginPipelineTests,
      transform: tsPipelineTransform,
      transformIgnorePatterns: [],
    },
    {
      // The theme is React code, so it needs a DOM. This project is what makes
      // the React 18-vs-19 CI matrix meaningful -- without it, a React major
      // bump is verified by nothing but `tsc`.
      ...common,
      displayName: 'theme',
      testEnvironment: 'jsdom',
      testMatch: [
        '<rootDir>/packages/docusaurus-theme-llms-txt/**/__tests__/**/*.test.{ts,tsx}',
      ],
      moduleNameMapper: {
        ...common.moduleNameMapper,
        ...themeModuleNameMapper,
      },
      setupFilesAfterEnv: ['<rootDir>/test/setup-theme.ts'],
    },
  ],
  collectCoverageFrom: [
    'packages/*/src/**/*.{ts,tsx}',
    '!packages/*/src/**/*.d.ts',
    // Tests live under src/, so without this they count as covered source.
    '!packages/*/src/**/__tests__/**',
  ],
};
