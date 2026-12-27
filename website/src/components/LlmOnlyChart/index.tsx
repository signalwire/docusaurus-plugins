/**
 * Copyright (c) SignalWire, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import type { ReactNode } from 'react';

/** Only used inside `<llms-only>`, so the site must not bundle it. */
export default function LlmOnlyChart(): ReactNode {
  return <p>LLM_ONLY_COMPONENT</p>;
}
