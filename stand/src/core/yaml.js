'use strict';

/**
 * Минимальный разбор YAML для политики стенда.
 * Поддерживает комментарии, вложенные словари, списки, inline-списки и скаляры.
 * Внешние зависимости не используются.
 */

function stripComment(line) {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (ch === '#' && !inSingle && !inDouble) {
      return line.slice(0, i);
    }
  }
  return line;
}

function parseScalar(raw) {
  const value = raw.trim();
  if (value === '' || value === '~' || value === 'null') return null;
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (value === '{}') return {};
  if (value === '[]') return [];
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    return value.slice(1, -1);
  }
  if (value.startsWith('[') && value.endsWith(']')) {
    const inner = value.slice(1, -1).trim();
    if (!inner) return [];
    return inner.split(',').map((part) => parseScalar(part));
  }
  if (/^-?\d+$/.test(value)) return Number(value);
  if (/^-?\d+\.\d+$/.test(value)) return Number(value);
  return value;
}

function indentOf(line) {
  const match = line.match(/^ */);
  return match ? match[0].length : 0;
}

function parseYaml(text) {
  const lines = String(text)
    .split(/\r?\n/)
    .map((line) => stripComment(line).replace(/\t/g, '  '))
    .filter((line) => line.trim() !== '');

  let index = 0;

  function parseBlock(minIndent) {
    if (index >= lines.length) return null;
    const first = lines[index];
    const indent = indentOf(first);
    if (indent < minIndent) return null;
    if (first.trim().startsWith('- ')) {
      return parseList(indent);
    }
    return parseMap(indent);
  }

  function parseMap(indent) {
    const obj = {};
    while (index < lines.length) {
      const line = lines[index];
      const currentIndent = indentOf(line);
      if (currentIndent < indent) break;
      if (currentIndent > indent) {
        throw new Error(`Некорректный отступ YAML: ${line}`);
      }
      const trimmed = line.trim();
      if (trimmed.startsWith('- ')) break;
      const colon = trimmed.indexOf(':');
      if (colon === -1) {
        throw new Error(`Ожидалась пара ключ: значение: ${line}`);
      }
      const key = trimmed.slice(0, colon).trim();
      const rest = trimmed.slice(colon + 1).trim();
      index += 1;
      if (rest === '') {
        if (index < lines.length && indentOf(lines[index]) > indent) {
          obj[key] = parseBlock(indent + 1);
        } else {
          obj[key] = null;
        }
      } else {
        obj[key] = parseScalar(rest);
      }
    }
    return obj;
  }

  function parseList(indent) {
    const list = [];
    while (index < lines.length) {
      const line = lines[index];
      const currentIndent = indentOf(line);
      if (currentIndent < indent) break;
      if (currentIndent > indent) {
        throw new Error(`Некорректный отступ YAML: ${line}`);
      }
      const trimmed = line.trim();
      if (!trimmed.startsWith('- ')) break;
      const rest = trimmed.slice(2).trim();
      index += 1;
      if (rest === '') {
        list.push(parseBlock(indent + 1));
      } else if (rest.includes(':')) {
        const fake = `${' '.repeat(indent + 2)}${rest}`;
        lines.splice(index, 0, fake);
        list.push(parseMap(indent + 2));
      } else {
        list.push(parseScalar(rest));
      }
    }
    return list;
  }

  if (lines.length === 0) return {};
  const result = parseBlock(0);
  if (index !== lines.length) {
    throw new Error(`Не удалось разобрать YAML около строки: ${lines[index]}`);
  }
  return result;
}

module.exports = { parseYaml };
