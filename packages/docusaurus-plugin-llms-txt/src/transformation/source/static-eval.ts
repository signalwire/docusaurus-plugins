/**
 * Copyright (c) SignalWire, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import type { MdastNode } from '../../types/index.js';

/** The parts of an estree node the evaluator reads. */
interface EsNode {
  type: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- estree is walked structurally; every access is guarded by `type`
  [key: string]: any;
}

/** Names an expression may refer to, evaluated on first use. */
export type Bindings = Map<string, () => unknown>;

/** Thrown for any expression whose value is not known without running it. */
export class NotStaticError extends Error {}

function propertyKey(node: EsNode, bindings: Bindings): string {
  if (node.computed) {
    return String(evaluate(node.key, bindings));
  }
  return node.key.type === 'Identifier'
    ? node.key.name
    : String(node.key.value);
}

function evaluateObject(
  node: EsNode,
  bindings: Bindings
): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  const assign = (key: string, value: unknown): void => {
    // defineProperty so that a `__proto__` key stays plain data.
    Object.defineProperty(result, key, {
      value,
      enumerable: true,
      configurable: true,
      writable: true,
    });
  };
  for (const property of node.properties as EsNode[]) {
    if (property.type === 'SpreadElement') {
      const spread = evaluate(property.argument, bindings);
      for (const [key, value] of Object.entries(Object(spread))) {
        assign(key, value);
      }
    } else if (property.kind === 'init' && !property.method) {
      assign(
        propertyKey(property, bindings),
        evaluate(property.value, bindings)
      );
    } else {
      throw new NotStaticError('object method');
    }
  }
  return result;
}

function evaluateArray(node: EsNode, bindings: Bindings): unknown[] {
  return (node.elements as Array<EsNode | null>).flatMap((element) => {
    if (!element) {
      return [undefined];
    }
    if (element.type === 'SpreadElement') {
      const spread = evaluate(element.argument, bindings);
      if (!Array.isArray(spread)) {
        throw new NotStaticError('spread of a non-array');
      }
      return spread;
    }
    return [evaluate(element, bindings)];
  });
}

function evaluateMember(node: EsNode, bindings: Bindings): unknown {
  const object = evaluate(node.object, bindings);
  if (object === undefined || object === null) {
    if (node.optional) {
      return undefined;
    }
    throw new NotStaticError('property of an undefined value');
  }
  const key = node.computed
    ? String(evaluate(node.property, bindings))
    : node.property.name;
  // Own properties only: `x.constructor` and friends are never reachable.
  const target = Object(object);
  if (Object.prototype.hasOwnProperty.call(target, key)) {
    return target[key];
  }
  if (Array.isArray(object) || typeof object === 'string') {
    throw new NotStaticError(`method ${key}`);
  }
  return undefined;
}

/** Operands of these types have no conversion that runs their own code. */
function primitive(value: unknown): number {
  if (value !== null && typeof value === 'object') {
    throw new NotStaticError('arithmetic with an object');
  }
  return value as number;
}

function evaluateUnary(node: EsNode, bindings: Bindings): unknown {
  const value = evaluate(node.argument, bindings);
  switch (node.operator) {
    case '-':
      return -primitive(value);
    case '+':
      return +primitive(value);
    case '!':
      return !value;
    case 'void':
      return undefined;
    default:
      throw new NotStaticError(`operator ${node.operator}`);
  }
}

function evaluateBinary(node: EsNode, bindings: Bindings): unknown {
  const left = evaluate(node.left, bindings);
  const right = evaluate(node.right, bindings);
  switch (node.operator) {
    case '+':
      return primitive(left) + primitive(right);
    case '-':
      return primitive(left) - primitive(right);
    case '*':
      return primitive(left) * primitive(right);
    case '/':
      return primitive(left) / primitive(right);
    case '===':
      return left === right;
    case '!==':
      return left !== right;
    default:
      throw new NotStaticError(`operator ${node.operator}`);
  }
}

function evaluateLogical(node: EsNode, bindings: Bindings): unknown {
  const left = evaluate(node.left, bindings);
  if (node.operator === '&&') {
    return left ? evaluate(node.right, bindings) : left;
  }
  if (node.operator === '||') {
    return left || evaluate(node.right, bindings);
  }
  return left ?? evaluate(node.right, bindings);
}

/** The only functions in scope are the ones this plugin binds. */
function evaluateCall(node: EsNode, bindings: Bindings): unknown {
  const callee =
    node.callee.type === 'Identifier' && bindings.get(node.callee.name)?.();
  if (typeof callee !== 'function') {
    throw new NotStaticError(node.type);
  }
  return callee(
    ...evaluateArray({ type: '', elements: node.arguments }, bindings)
  );
}

/**
 * Evaluate a static expression by walking its estree. Nothing is executed:
 * functions, `new`, assignments, JSX and calls of anything but the functions
 * in `bindings` throw {@link NotStaticError}.
 */
export function evaluate(node: EsNode, bindings: Bindings): unknown {
  switch (node.type) {
    case 'Literal':
      if (node.regex || node.bigint) {
        throw new NotStaticError('regular expression or bigint');
      }
      return node.value;
    case 'TemplateLiteral':
      return (node.quasis as EsNode[])
        .map((quasi, index) => {
          const expression = node.expressions[index];
          return `${quasi.value.cooked ?? quasi.value.raw}${
            expression ? String(evaluate(expression, bindings)) : ''
          }`;
        })
        .join('');
    case 'ArrayExpression':
      return evaluateArray(node, bindings);
    case 'ObjectExpression':
      return evaluateObject(node, bindings);
    case 'Identifier': {
      if (node.name === 'undefined') {
        return undefined;
      }
      const binding = bindings.get(node.name);
      if (!binding) {
        throw new NotStaticError(`name ${node.name}`);
      }
      return binding();
    }
    case 'ChainExpression':
      return evaluate(node.expression, bindings);
    case 'MemberExpression':
      return evaluateMember(node, bindings);
    case 'UnaryExpression':
      return evaluateUnary(node, bindings);
    case 'BinaryExpression':
      return evaluateBinary(node, bindings);
    case 'LogicalExpression':
      return evaluateLogical(node, bindings);
    case 'CallExpression':
      return evaluateCall(node, bindings);
    case 'ConditionalExpression':
      return evaluate(
        evaluate(node.test, bindings) ? node.consequent : node.alternate,
        bindings
      );
    default:
      throw new NotStaticError(node.type);
  }
}

/** Program attached to an MDX expression, attribute value or ESM node. */
function programOf(node: MdastNode): EsNode | undefined {
  return node.data?.estree;
}

/** True for `{}` and `{/* comment *\/}`. */
export function isEmptyExpression(node: MdastNode): boolean {
  const program = programOf(node);
  return program
    ? program.body.length === 0
    : String(node.value ?? '').trim() === '';
}

/** Whether the value of an expression depends on names of its file. */
export function usesNames(node: MdastNode): boolean {
  const visitNode = (value: unknown): boolean =>
    Array.isArray(value)
      ? value.some(visitNode)
      : typeof value === 'object' &&
        value !== null &&
        ((value as EsNode).type === 'Identifier' ||
          Object.entries(value).some(
            ([key, child]) =>
              // `a` in `{ a: 1 }` and `x.a` is not a variable.
              ((value as EsNode).computed ||
                !['key', 'property'].includes(key)) &&
              visitNode(child)
          ));
  return visitNode(programOf(node)?.body);
}

/** Evaluate an MDX expression node. Throws {@link NotStaticError}. */
export function evaluateExpressionNode(
  node: MdastNode,
  bindings: Bindings
): unknown {
  const statement = programOf(node)?.body[0];
  if (statement?.type !== 'ExpressionStatement') {
    throw new NotStaticError('not an expression');
  }
  return evaluate(statement.expression, bindings);
}

/** Bind a name to an expression, evaluated at most once and only if used. */
export function bindLazily(
  bindings: Bindings,
  name: string,
  initializer: EsNode
): void {
  let state: 'new' | 'running' | 'done' = 'new';
  let value: unknown;
  bindings.set(name, () => {
    if (state === 'running') {
      throw new NotStaticError(`circular reference to ${name}`);
    }
    if (state === 'new') {
      state = 'running';
      try {
        value = evaluate(initializer, bindings);
        state = 'done';
      } catch (error) {
        state = 'new';
        throw error;
      }
    }
    return value;
  });
}

export interface EsmImport {
  readonly local: string;
  /** Name in the module, `default` for a default import */
  readonly imported: string;
  readonly source: string;
}

/**
 * Read a file's `import`/`export` block: bind `export const` values and
 * return the imports.
 */
export function readEsm(node: MdastNode, bindings: Bindings): EsmImport[] {
  const imports: EsmImport[] = [];
  for (const statement of (programOf(node)?.body ?? []) as EsNode[]) {
    if (statement.type === 'ImportDeclaration') {
      for (const specifier of statement.specifiers as EsNode[]) {
        if (specifier.type !== 'ImportNamespaceSpecifier') {
          imports.push({
            local: specifier.local.name,
            imported: specifier.imported?.name ?? 'default',
            source: String(statement.source.value),
          });
        }
      }
    } else if (
      statement.type === 'ExportNamedDeclaration' &&
      statement.declaration?.type === 'VariableDeclaration'
    ) {
      for (const declarator of statement.declaration.declarations as EsNode[]) {
        if (declarator.id.type === 'Identifier' && declarator.init) {
          bindLazily(bindings, declarator.id.name, declarator.init);
        }
      }
    }
  }
  return imports;
}
