/**
 * 轻量 JSON Schema 子集校验器（零依赖，供 standards 自测与外部工具复用）。
 *
 * 支持的关键字：$ref（仅本地 #/$defs/... 或 #/definitions/...）、type（含类型数组）、
 * const、enum、required、properties、patternProperties、additionalProperties（布尔或 schema）、
 * maxProperties、items、minItems、maxItems、minLength、maxLength、pattern、minimum、maximum、
 * anyOf、oneOf。足以校验本目录下的四份规范产物；遇到不认识的关键字直接忽略而不是报错。
 *
 * 用法：
 *   import { validateSchema } from './validate.mjs';
 *   const errors = validateSchema(schema, data); // [] 表示通过
 *   CLI: node standards/validate.mjs <schema.json> <data.json> [...]
 */
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

function typeOf(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'number';
  return typeof value;
}

function matchesType(actual, expected) {
  if (expected === 'number') return actual === 'number' || actual === 'integer';
  return actual === expected;
}

function resolveRef(root, ref) {
  if (typeof ref !== 'string' || !ref.startsWith('#/')) {
    throw new Error(`unsupported $ref: ${String(ref)}`);
  }
  return ref
    .slice(2)
    .split('/')
    .map((part) => part.replace(/~1/g, '/').replace(/~0/g, '~'))
    .reduce((node, key) => (node && typeof node === 'object' ? node[key] : undefined), root);
}

export function validateSchema(schema, data, root = schema, pointer = '$') {
  const errors = [];
  if (schema === true || schema === undefined || schema === null) return errors;
  if (schema === false) { errors.push({ pointer, message: 'not allowed' }); return errors; }

  if (schema.$ref) {
    const target = resolveRef(root, schema.$ref);
    if (!target) { errors.push({ pointer, message: `unresolved $ref ${schema.$ref}` }); return errors; }
    return validateSchema(target, data, root, pointer);
  }
  if (Array.isArray(schema.anyOf) && schema.anyOf.length) {
    if (!schema.anyOf.some((sub) => validateSchema(sub, data, root, pointer).length === 0)) {
      errors.push({ pointer, message: 'does not match anyOf' });
    }
    return errors;
  }
  if (Array.isArray(schema.oneOf) && schema.oneOf.length) {
    const ok = schema.oneOf.filter((sub) => validateSchema(sub, data, root, pointer).length === 0).length;
    if (ok !== 1) errors.push({ pointer, message: `matches ${ok} of oneOf (expected exactly 1)` });
    return errors;
  }

  const actual = typeOf(data);
  if (schema.type) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some((t) => matchesType(actual, t))) {
      errors.push({ pointer, message: `expected ${types.join('|')}, got ${actual}` });
      return errors;
    }
  }
  if ('const' in schema && data !== schema.const) {
    errors.push({ pointer, message: `expected const ${JSON.stringify(schema.const)}` });
  }
  if (Array.isArray(schema.enum) && !schema.enum.includes(data)) {
    errors.push({ pointer, message: `expected one of ${JSON.stringify(schema.enum)}` });
  }

  if (actual === 'object') {
    const keys = Object.keys(data);
    if (Array.isArray(schema.required)) {
      for (const key of schema.required) {
        if (!(key in data)) errors.push({ pointer, message: `missing required property "${key}"` });
      }
    }
    if (Number.isFinite(schema.maxProperties) && keys.length > schema.maxProperties) {
      errors.push({ pointer, message: `expected <= ${schema.maxProperties} properties, got ${keys.length}` });
    }
    const properties = schema.properties || {};
    const patterns = Object.entries(schema.patternProperties || {}).map(([re, sub]) => [new RegExp(re), sub]);
    for (const key of keys) {
      const child = `${pointer}.${key}`;
      if (Object.prototype.hasOwnProperty.call(properties, key)) {
        errors.push(...validateSchema(properties[key], data[key], root, child));
        continue;
      }
      let matched = false;
      for (const [re, sub] of patterns) {
        if (re.test(key)) {
          matched = true;
          errors.push(...validateSchema(sub, data[key], root, child));
        }
      }
      if (matched) continue;
      if (schema.additionalProperties === false) {
        errors.push({ pointer: child, message: 'additional property not allowed' });
      } else if (schema.additionalProperties && typeof schema.additionalProperties === 'object') {
        errors.push(...validateSchema(schema.additionalProperties, data[key], root, child));
      }
    }
  }

  if (actual === 'array') {
    if (Number.isFinite(schema.minItems) && data.length < schema.minItems) {
      errors.push({ pointer, message: `expected >= ${schema.minItems} items, got ${data.length}` });
    }
    if (Number.isFinite(schema.maxItems) && data.length > schema.maxItems) {
      errors.push({ pointer, message: `expected <= ${schema.maxItems} items, got ${data.length}` });
    }
    if (schema.items) {
      data.forEach((item, index) => {
        errors.push(...validateSchema(schema.items, item, root, `${pointer}[${index}]`));
      });
    }
  }

  if (actual === 'string') {
    if (Number.isFinite(schema.minLength) && data.length < schema.minLength) {
      errors.push({ pointer, message: `expected length >= ${schema.minLength}` });
    }
    if (Number.isFinite(schema.maxLength) && data.length > schema.maxLength) {
      errors.push({ pointer, message: `expected length <= ${schema.maxLength}` });
    }
    if (schema.pattern) {
      let re;
      try { re = new RegExp(schema.pattern); } catch { re = null; }
      if (re && !re.test(data)) errors.push({ pointer, message: `does not match pattern ${schema.pattern}` });
    }
  }

  if (actual === 'number' || actual === 'integer') {
    if (Number.isFinite(schema.minimum) && data < schema.minimum) {
      errors.push({ pointer, message: `expected >= ${schema.minimum}, got ${data}` });
    }
    if (Number.isFinite(schema.maximum) && data > schema.maximum) {
      errors.push({ pointer, message: `expected <= ${schema.maximum}, got ${data}` });
    }
  }

  return errors;
}

function main(argv) {
  if (argv.length < 2) {
    process.stderr.write('usage: node standards/validate.mjs <schema.json> <data.json> [...more data]\n');
    process.exitCode = 2;
    return;
  }
  const schema = JSON.parse(readFileSync(argv[0], 'utf8'));
  let failed = false;
  for (const file of argv.slice(1)) {
    const data = JSON.parse(readFileSync(file, 'utf8'));
    const errors = validateSchema(schema, data);
    if (errors.length) {
      failed = true;
      process.stdout.write(`FAIL ${file}\n`);
      for (const error of errors.slice(0, 20)) process.stdout.write(`  ${error.pointer}: ${error.message}\n`);
    } else {
      process.stdout.write(`ok   ${file}\n`);
    }
  }
  if (failed) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main(process.argv.slice(2));
}
