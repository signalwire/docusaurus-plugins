/**
 * Copyright (c) SignalWire, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import CodeBlock from '@theme/CodeBlock';

import type { ReactNode } from 'react';

export default function EndpointExample({
  method = 'GET',
  path,
}: {
  readonly method?: string;
  readonly path: string;
}): ReactNode {
  return (
    <CodeBlock language="bash">
      {`curl -X ${method} https://api.example.com${path}`}
    </CodeBlock>
  );
}
