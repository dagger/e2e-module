/**
 * Reads the `tests` setting of an e2e config from its source, without running
 * it or installing anything.
 *
 *   node scan.mjs <root> <config, relative to root> <environment JSON>
 *
 * Evaluates the default export's syntax tree: literals, constants, spreads,
 * conditions, defineConfig(), and relative imports of files under root.
 * process.env reads as the given environment, which is the test container's.
 * Prints {"tests": [...]}, or {"tests": null} when something it cannot
 * evaluate may decide the setting: a wrong answer would leave tests out.
 */

import { existsSync, readFileSync, statSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import path from 'node:path';
import { parse } from 'acorn';

const DEFAULT_TESTS = ['tests/**/*.e2e.ts'];

/** A value the source alone does not tell. */
const UNKNOWN = Symbol('unknown');
/** The key under which an object notes that it may hold keys not listed. */
const OPEN = Symbol('open');

const [root, config, environment] = process.argv.slice(2);
const env = JSON.parse(environment ?? '{}');

const modules = new Map();

function loadModule(file) {
  let module = modules.get(file);
  if (!module) {
    module = { file, scope: new Map(), exports: new Map(), reassigned: new Set() };
    modules.set(file, module);
    const source = readFileSync(file, 'utf8');
    const code = /\.[cm]?tsx?$/.test(file)
      ? stripTypeScriptTypes(source, { mode: 'transform' })
      : source;
    read(module, parse(code, { ecmaVersion: 'latest', sourceType: 'module' }));
  }
  return module;
}

/** A relative import's file, by the rules e2e resolves TypeScript imports with. */
function resolve(from, specifier) {
  if (!/^\.{1,2}\//.test(specifier)) return undefined;
  const base = path.resolve(path.dirname(from), specifier);
  const typed = base.replace(/\.([cm]?)js(x?)$/, '.$1ts$2');
  const candidates = [base, typed];
  for (const ext of ['.ts', '.mts', '.tsx', '.js', '.mjs', '.jsx'])
    candidates.push(base + ext, path.join(base, `index${ext}`));
  return candidates.find(
    (file) => file.startsWith(`${root}/`) && existsSync(file) && statSync(file).isFile(),
  );
}

function read(module, program) {
  const declare = (declaration) => {
    if (declaration.type === 'VariableDeclaration') {
      for (const { id, init } of declaration.declarations) {
        if (id.type === 'Identifier') {
          module.scope.set(
            id.name,
            declaration.kind === 'const' ? () => evaluate(module, init) : () => UNKNOWN,
          );
        }
      }
      return declaration.declarations.flatMap(({ id }) =>
        id.type === 'Identifier' ? [id.name] : [],
      );
    }
    return declaration.id ? [declaration.id.name] : [];
  };
  const lookup = (name) => () => variable(module, name);
  for (const node of program.body) {
    if (node.type === 'ImportDeclaration') {
      for (const specifier of node.specifiers) {
        const name =
          specifier.type === 'ImportDefaultSpecifier'
            ? 'default'
            : specifier.type === 'ImportSpecifier'
              ? specifier.imported.name
              : '*';
        module.scope.set(specifier.local.name, () => exported(module, node.source.value, name));
      }
    } else if (node.type === 'ExportDefaultDeclaration') {
      module.exports.set('default', () => evaluate(module, node.declaration));
    } else if (node.type === 'ExportNamedDeclaration') {
      if (node.declaration)
        for (const name of declare(node.declaration)) module.exports.set(name, lookup(name));
      for (const { local, exported: as } of node.specifiers) {
        module.exports.set(
          as.name,
          node.source ? () => exported(module, node.source.value, local.name) : lookup(local.name),
        );
      }
    } else if (node.type === 'VariableDeclaration') {
      declare(node);
    }
  }
  // An object another statement may change is not what its declaration says.
  walk(program, (node) => {
    const target =
      node.type === 'AssignmentExpression'
        ? node.left
        : node.type === 'UpdateExpression' || node.operator === 'delete'
          ? node.argument
          : undefined;
    let object = target;
    while (object?.type === 'MemberExpression') object = object.object;
    if (object?.type === 'Identifier') module.reassigned.add(object.name);
    // So may a call it is passed to, or one of its own methods (push).
    if (node.type === 'CallExpression') {
      const callee = node.callee.type === 'MemberExpression' ? node.callee.object : undefined;
      const isDefine = node.callee.type === 'Identifier' && node.callee.name === 'defineConfig';
      for (const used of [callee, ...(isDefine ? [] : node.arguments)]) {
        if (used?.type === 'Identifier') module.reassigned.add(used.name);
      }
    }
  });
}

function walk(node, visit) {
  if (Array.isArray(node)) {
    for (const child of node) walk(child, visit);
  } else if (node && typeof node.type === 'string') {
    visit(node);
    for (const [key, child] of Object.entries(node))
      if (key !== 'type' && typeof child === 'object') walk(child, visit);
  }
}

const evaluating = new Set();

/** Guards against import and reference cycles. */
function once(key, read) {
  if (evaluating.has(key)) return UNKNOWN;
  evaluating.add(key);
  try {
    return read();
  } finally {
    evaluating.delete(key);
  }
}

function variable(module, name) {
  if (name === 'undefined') return undefined;
  const value = module.scope.get(name);
  if (!value || module.reassigned.has(name)) return UNKNOWN;
  return once(`${module.file}#${name}`, value);
}

function exported(module, specifier, name) {
  const file = resolve(module.file, specifier);
  if (!file) return UNKNOWN;
  const target = loadModule(file);
  if (name === '*') return { [OPEN]: true };
  const value = target.exports.get(name);
  return value ? once(`${file}@${name}`, value) : UNKNOWN;
}

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

function spread(object, value) {
  if (value === undefined || value === null || value === false) return;
  if (!isObject(value)) {
    object[OPEN] = true;
    // Whatever the unknown value holds wins over keys written before it.
    if (value === UNKNOWN) for (const key of Object.keys(object)) object[key] = UNKNOWN;
    return;
  }
  Object.assign(object, value);
}

/** The value of either branch of a condition that cannot be told. */
function either(left, right) {
  if (left === right) return left;
  const empty = (value) => (value === undefined || value === null || value === false ? {} : value);
  const [a, b] = [empty(left), empty(right)];
  if (!isObject(a) || !isObject(b)) return UNKNOWN;
  const merged = {};
  if (a[OPEN] || b[OPEN]) merged[OPEN] = true;
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)]))
    merged[key] = key in a && key in b ? either(a[key], b[key]) : UNKNOWN;
  return merged;
}

function evaluate(module, node) {
  const value = (child) => evaluate(module, child);
  switch (node?.type) {
    case 'Literal':
      return node.regex ? UNKNOWN : node.value;
    case 'TemplateLiteral': {
      const parts = node.expressions.map(value);
      if (parts.some((part) => typeof part !== 'string' && typeof part !== 'number'))
        return UNKNOWN;
      return node.quasis.map((quasi, i) => quasi.value.cooked + (parts[i] ?? '')).join('');
    }
    case 'Identifier':
      return variable(module, node.name);
    case 'ArrayExpression': {
      const items = [];
      for (const element of node.elements) {
        if (element?.type === 'SpreadElement') {
          const list = value(element.argument);
          if (!Array.isArray(list)) return UNKNOWN;
          items.push(...list);
        } else {
          items.push(value(element));
        }
      }
      return items;
    }
    case 'ObjectExpression': {
      const object = {};
      for (const property of node.properties) {
        if (property.type === 'SpreadElement') {
          spread(object, value(property.argument));
          continue;
        }
        const key = property.computed
          ? value(property.key)
          : (property.key.name ?? property.key.value);
        if (key === UNKNOWN) {
          spread(object, UNKNOWN);
        } else {
          object[key] =
            property.kind === 'init' && !property.method ? value(property.value) : UNKNOWN;
        }
      }
      return object;
    }
    case 'MemberExpression': {
      const key = node.computed ? value(node.property) : node.property.name;
      if (isProcessEnv(node.object)) return typeof key === 'string' ? env[key] : UNKNOWN;
      const object = value(node.object);
      if (Array.isArray(object) && typeof key === 'number') return object[key];
      if (!isObject(object) || typeof key !== 'string') return UNKNOWN;
      return key in object ? object[key] : object[OPEN] ? UNKNOWN : undefined;
    }
    case 'ChainExpression':
      return value(node.expression);
    case 'ConditionalExpression': {
      const test = value(node.test);
      return test === UNKNOWN
        ? either(value(node.consequent), value(node.alternate))
        : value(test ? node.consequent : node.alternate);
    }
    case 'LogicalExpression': {
      const left = value(node.left);
      if (left === UNKNOWN)
        return node.operator === '&&' ? either(undefined, value(node.right)) : UNKNOWN;
      if (node.operator === '??') return left ?? value(node.right);
      return (node.operator === '||') === Boolean(left) ? left : value(node.right);
    }
    case 'UnaryExpression': {
      const operand = value(node.argument);
      return node.operator === '!' && operand !== UNKNOWN ? !operand : UNKNOWN;
    }
    case 'BinaryExpression': {
      const [left, right] = [value(node.left), value(node.right)];
      if (left === UNKNOWN || right === UNKNOWN) return UNKNOWN;
      if (node.operator === '===' || node.operator === '==') return left === right;
      if (node.operator === '!==' || node.operator === '!=') return left !== right;
      return node.operator === '+' && typeof left === 'string' && typeof right === 'string'
        ? left + right
        : UNKNOWN;
    }
    case 'CallExpression':
      return node.callee.type === 'Identifier' &&
        node.callee.name === 'defineConfig' &&
        node.arguments.length === 1
        ? value(node.arguments[0])
        : UNKNOWN;
    default:
      return UNKNOWN;
  }
}

function isProcessEnv(node) {
  return (
    node.type === 'MemberExpression' &&
    node.object.type === 'Identifier' &&
    node.object.name === 'process' &&
    node.property.name === 'env'
  );
}

function testsOf(value) {
  if (!isObject(value)) return null;
  const tests = 'tests' in value ? value.tests : value[OPEN] ? UNKNOWN : undefined;
  if (tests === undefined) return DEFAULT_TESTS;
  const list = typeof tests === 'string' ? [tests] : tests;
  return Array.isArray(list) && list.length > 0 && list.every((glob) => typeof glob === 'string')
    ? list
    : null;
}

let tests = null;
try {
  const value = loadModule(path.join(root, config)).exports.get('default');
  tests = value ? testsOf(value()) : null;
} catch {
  // Source this cannot read is e2e's to report, when it runs.
}
console.log(JSON.stringify({ tests }));
