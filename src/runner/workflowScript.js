/**
 * Workflow Script DSL compiler.
 *
 * Commands are intentionally line-based so existing Playwright JavaScript
 * remains valid. Labels and control commands are local to one saved script.
 *
 * Supported commands:
 *   break                 End the current workflow group.
 *   next                  End the current script and continue with next Step.
 *   goto <label>          Jump to a label in this script.
 *   :<label>              Define a jump label.
 *   x = checkwt           Read the game's weight percentage into x.
 *   if x > 80 / else / end if
 *   if isDead / if !isDead (truthy/falsey variable checks)
 *   iffind image.png > 80% / else / end if (compare against Tab 2 image gallery)
 *   if checkwt > 80 / else / end if
 *   log <message>         Write a message to the application log.
 */

const LABEL_RE = /^:([a-zA-Z0-9_-]+)$/;
const GOTO_RE = /^goto\s+([a-zA-Z0-9_-]+)\s*;?$/i;
const WEIGHT_ASSIGN_RE = /^(?:(const|let|var)\s+)?([A-Za-z_$][\w$]*)\s*=\s*checkwt\s*;?$/i;
const DSL_IF_RE = /^if\s+(.+?)\s*$/i;
const DSL_COMPARE_RE = /^([A-Za-z_$][\w$]*|checkwt)\s*(>=|<=|==|!=|>|<)\s*(-?(?:\d+(?:\.\d*)?|\.\d+)|true|false|null|[A-Za-z_$][\w$]*|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')$/i;
const DSL_IFFIND_RE = /^iffind\s+(?:"([^"]+\.png)"|'([^']+\.png)'|(.+?\.png))\s*(>=|<=|==|!=|>|<)\s*(\d+(?:\.\d+)?)%?$/i;
const DSL_IMAGE_ACTION_RE = /^(clickimg|dclickimg|rclickimg|drclickimg|moveimg)\s+(?:"([^"]+\.png)"|'([^']+\.png)'|(.+?\.png))\s*;?$/i;

function normalizeLabel(label) {
  return String(label).toLowerCase();
}

function resolveConditionIdentifier(name) {
  const normalized = String(name).toLowerCase();
  if (normalized === 'checkwt') return '(await checkwt())';
  if (normalized === 'true' || normalized === 'false' || normalized === 'null' || normalized === 'undefined') {
    return normalized;
  }
  return `__ncbotVars[${JSON.stringify(name)}]`;
}

function parseCondition(rawCondition, lineNumber) {
  const raw = String(rawCondition).trim();
  const imageMatch = raw.match(DSL_IFFIND_RE);
  if (imageMatch) {
    const filename = imageMatch[1] || imageMatch[2] || imageMatch[3];
    const operator = imageMatch[4];
    const threshold = Number(imageMatch[5]);
    return `(await iffind(${JSON.stringify(filename)}) ${operator} ${threshold})`;
  }

  // Convenient Boolean shorthand: `if isDead` and `if !isDead`.
  // Variables declared in JavaScript lines are copied into __ncbotVars by
  // syncDslVariableDeclarations() before the DSL condition is evaluated.
  const booleanMatch = raw.match(/^(!\s*)?([A-Za-z_$][\w$]*|true|false|null|undefined)$/i);
  if (booleanMatch) {
    const negate = Boolean(booleanMatch[1]);
    const value = resolveConditionIdentifier(booleanMatch[2]);
    return negate ? `(!Boolean(${value}))` : `(Boolean(${value}))`;
  }

  const match = raw.match(DSL_COMPARE_RE);
  if (!match) {
    throw new Error(
      `บรรทัด ${lineNumber}: เงื่อนไข if ไม่ถูกต้อง ใช้ if isDead, if !isDead, if x > 80 หรือ iffind test.png > 80%`
    );
  }

  const left = resolveConditionIdentifier(match[1]);
  const operator = match[2];
  const rightToken = match[3];
  const right = /^(true|false|null|undefined)$/i.test(rightToken)
    ? rightToken.toLowerCase()
    : /^-?(?:\d+(?:\.\d*)?|\.\d+)$/.test(rightToken) || /^(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')$/.test(rightToken)
      ? rightToken
      : resolveConditionIdentifier(rightToken);

  return `(${left} ${operator} ${right})`;
}

function scanJsDelimiters(line, state) {
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    const next = line[i + 1];

    if (state.blockComment) {
      if (ch === '*' && next === '/') {
        state.blockComment = false;
        i += 1;
      }
      continue;
    }
    if (state.quote) {
      if (state.escaped) {
        state.escaped = false;
      } else if (ch === '\\') {
        state.escaped = true;
      } else if (ch === state.quote) {
        state.quote = null;
      }
      continue;
    }
    if (ch === '/' && next === '/') break;
    if (ch === '/' && next === '*') {
      state.blockComment = true;
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      state.quote = ch;
      continue;
    }

    if (ch === '(') state.round += 1;
    else if (ch === ')') state.round -= 1;
    else if (ch === '{') state.curly += 1;
    else if (ch === '}') state.curly -= 1;
    else if (ch === '[') state.square += 1;
    else if (ch === ']') state.square -= 1;
  }
}

function syncDslVariableDeclarations(code) {
  const lines = String(code).split('\n');
  const output = [];

  for (let index = 0; index < lines.length; index += 1) {
    const declaration = lines[index].match(/^(\s*)(const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(.*)$/);
    if (!declaration) {
      output.push(lines[index]);
      continue;
    }

    const indent = declaration[1];
    const name = declaration[3];
    const firstExpressionLine = declaration[4];
    const state = { round: 0, curly: 0, square: 0, quote: null, escaped: false, blockComment: false };
    const statementLines = [`${indent}var ${name} = ${firstExpressionLine}`];
    scanJsDelimiters(firstExpressionLine, state);

    // Keep collecting common multi-line expressions (such as page.evaluate
    // callbacks) until their parentheses/braces/brackets are balanced.
    while ((state.round > 0 || state.curly > 0 || state.square > 0 || state.quote || state.blockComment) && index + 1 < lines.length) {
      index += 1;
      statementLines.push(lines[index]);
      scanJsDelimiters(lines[index], state);
    }

    output.push(...statementLines);
    output.push(`${indent}__ncbotVars[${JSON.stringify(name)}] = ${name};`);
  }

  return output.join('\n');
}

function parseWorkflowScript(source) {
  const lines = String(source ?? '').replace(/\r\n?/g, '\n').split('\n');
  let hasDsl = false;

  function parseBlock(startIndex, options = {}) {
    const nodes = [];
    let rawLines = [];
    let index = startIndex;

    const flushRaw = () => {
      if (rawLines.length) {
        nodes.push({ type: 'js', code: rawLines.join('\n') });
        rawLines = [];
      }
    };

    while (index < lines.length) {
      const originalLine = lines[index];
      const trimmed = originalLine.trim();
      const lineNumber = index + 1;
      const lower = trimmed.toLowerCase();

      if (options.stopAtElse && lower === 'else') {
        flushRaw();
        return { nodes, index: index + 1, stoppedBy: 'else' };
      }
      if (options.stopAtEndIf && lower === 'end if') {
        flushRaw();
        return { nodes, index: index + 1, stoppedBy: 'end if' };
      }

      // # is already the comment style used in Script Studio.
      if (!trimmed || trimmed.startsWith('#')) {
        rawLines.push(trimmed.startsWith('#') ? '' : originalLine);
        index += 1;
        continue;
      }

      const labelMatch = trimmed.match(LABEL_RE);
      if (labelMatch) {
        if (options.nested) {
          throw new Error(`บรรทัด ${lineNumber}: วาง Label ไว้นอก if/else เท่านั้น`);
        }
        flushRaw();
        hasDsl = true;
        nodes.push({ type: 'label', name: labelMatch[1], lineNumber });
        index += 1;
        continue;
      }

      const gotoMatch = trimmed.match(GOTO_RE);
      if (gotoMatch) {
        flushRaw();
        hasDsl = true;
        nodes.push({ type: 'goto', name: gotoMatch[1], lineNumber });
        index += 1;
        continue;
      }

      const imageAction = trimmed.match(DSL_IMAGE_ACTION_RE);
      if (imageAction) {
        flushRaw();
        hasDsl = true;
        nodes.push({
          type: 'imageAction',
          action: imageAction[1].toLowerCase(),
          filename: imageAction[2] || imageAction[3] || imageAction[4],
          lineNumber
        });
        index += 1;
        continue;
      }

      if (/^break$/i.test(trimmed)) {
        flushRaw();
        hasDsl = true;
        nodes.push({ type: 'control', action: 'break', lineNumber });
        index += 1;
        continue;
      }

      if (/^next$/i.test(trimmed)) {
        flushRaw();
        hasDsl = true;
        nodes.push({ type: 'control', action: 'next', lineNumber });
        index += 1;
        continue;
      }

      if (/^log\s+/i.test(trimmed)) {
        flushRaw();
        hasDsl = true;
        nodes.push({
          type: 'log',
          message: trimmed.replace(/^log\s+/i, ''),
          lineNumber
        });
        index += 1;
        continue;
      }

      if (/^checkwt$/i.test(trimmed)) {
        flushRaw();
        hasDsl = true;
        nodes.push({ type: 'js', code: 'await checkwt();' });
        index += 1;
        continue;
      }

      const weightAssign = trimmed.match(WEIGHT_ASSIGN_RE);
      if (weightAssign) {
        flushRaw();
        hasDsl = true;
        nodes.push({
          type: 'js',
          code: `var ${weightAssign[2]} = await checkwt(); __ncbotVars[${JSON.stringify(weightAssign[2])}] = ${weightAssign[2]};`
        });
        index += 1;
        continue;
      }

      // DSL if deliberately excludes normal JavaScript `if (...) {`.
      const imageIf = DSL_IFFIND_RE.test(trimmed);
      const ifMatch = trimmed.match(DSL_IF_RE) || (imageIf ? [trimmed, trimmed] : null);
      if (ifMatch && (imageIf || (!/^if\s*\(/i.test(trimmed) && !/\{\s*$/.test(trimmed)))) {
        let condition;
        try {
          condition = parseCondition(imageIf ? trimmed : ifMatch[1], lineNumber);
        } catch (err) {
          // Only treat it as a DSL condition when its left-hand side looks like
          // a simple variable or checkwt. Normal JS if statements pass through.
          if (imageIf || /^if\s+!?[A-Za-z_$][\w$]*\b/i.test(trimmed)) {
            throw err;
          }
          rawLines.push(originalLine);
          index += 1;
          continue;
        }

        flushRaw();
        hasDsl = true;
        const yesResult = parseBlock(index + 1, {
          stopAtElse: true,
          stopAtEndIf: true,
          nested: true
        });

        let yesNodes = yesResult.nodes;
        let noNodes = [];
        index = yesResult.index;

        if (yesResult.stoppedBy === 'else') {
          const noResult = parseBlock(index, {
            stopAtElse: false,
            stopAtEndIf: true,
            nested: true
          });
          if (noResult.stoppedBy !== 'end if') {
            throw new Error(`บรรทัด ${lineNumber}: if ขาด end if`);
          }
          noNodes = noResult.nodes;
          index = noResult.index;
        } else if (yesResult.stoppedBy !== 'end if') {
          throw new Error(`บรรทัด ${lineNumber}: if ขาด end if`);
        }

        nodes.push({
          type: 'if',
          condition,
          yes: yesNodes,
          no: noNodes,
          lineNumber
        });
        continue;
      }

      // An `else` or `end if` without an active DSL if is ordinary source
      // text here; the JavaScript parser will report it if it is invalid JS.
      rawLines.push(originalLine);
      index += 1;
    }

    flushRaw();
    return { nodes, index, stoppedBy: null };
  }

  const parsed = parseBlock(0);
  if (parsed.index !== lines.length) {
    throw new Error('ไม่สามารถอ่านลำดับคำสั่ง Workflow ได้');
  }

  return { nodes: parsed.nodes, hasDsl };
}

function emitNodes(nodes, labels) {
  const output = [];

  for (const node of nodes) {
    switch (node.type) {
      case 'js':
        output.push(syncDslVariableDeclarations(node.code));
        break;

      case 'imageAction':
        // Image actions use the center of the best matching region. The runtime
        // refuses to act when similarity is below its safe default threshold.
        output.push(`await ${node.action}(${JSON.stringify(node.filename)});`);
        break;

      case 'log':
        output.push(`console.log(${JSON.stringify(node.message)});`);
        break;

      case 'goto': {
        const targetIndex = labels.get(normalizeLabel(node.name));
        if (targetIndex === undefined) {
          throw new Error(`บรรทัด ${node.lineNumber}: ไม่พบ Label ":${node.name}" ที่ goto ไปหา`);
        }
        output.push(
          `__ncbotPc = ${targetIndex}; continue __ncbotScriptLoop;`
        );
        break;
      }

      case 'control':
        output.push(`throw __ncbotControl(${JSON.stringify(node.action)});`);
        break;

      case 'if':
        output.push(`if ${node.condition} {`);
        output.push(emitNodes(node.yes, labels));
        if (node.no.length) {
          output.push('} else {');
          output.push(emitNodes(node.no, labels));
        }
        output.push('}');
        break;

      default:
        throw new Error(`ชนิดคำสั่ง Workflow ไม่รู้จัก: ${node.type}`);
    }
  }

  return output.filter((line) => line !== '').join('\n');
}

function compileWorkflowScript(source, options = {}) {
  const parsed = parseWorkflowScript(source);
  if (!parsed.hasDsl) {
    // Script Studio ใช้ # เป็นคอมเมนต์เต็มบรรทัด แม้สคริปต์จะไม่มีคำสั่ง Workflow DSL
    // ต้องตัดออกก่อนส่งเข้า vm เพราะ # ไม่ใช่ไวยากรณ์ JavaScript ทั่วไป
    return String(source ?? '')
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map((line) => line.trimStart().startsWith('#') ? '' : line)
      .join('\n');
  }

  const operations = [];
  const labels = new Map();

  for (const node of parsed.nodes) {
    if (node.type === 'label') {
      const key = normalizeLabel(node.name);
      if (labels.has(key)) {
        throw new Error(`บรรทัด ${node.lineNumber}: มี Label ":${node.name}" ซ้ำ`);
      }
      labels.set(key, operations.length);
    } else {
      operations.push(node);
    }
  }

  // Validate every goto before the script starts touching the game.
  function validateNodes(nodes) {
    for (const node of nodes) {
      if (node.type === 'goto' && !labels.has(normalizeLabel(node.name))) {
        throw new Error(`บรรทัด ${node.lineNumber}: ไม่พบ Label ":${node.name}" ที่ goto ไปหา`);
      }
      if (node.type === 'if') {
        validateNodes(node.yes);
        validateNodes(node.no);
      }
    }
  }
  validateNodes(parsed.nodes);

  const cases = operations.map((node, index) => {
    const body = emitNodes([node], labels);
    return [
      `case ${index}:`,
      body,
      `__ncbotPc = ${index + 1};`,
      'continue __ncbotScriptLoop;'
    ].filter(Boolean).join('\n');
  });

  const maxOperations = Math.max(1000, Math.min(250000, Number(options.maxOperations) || 50000));

  return [
    '// Compiled Workflow DSL — generated automatically; edit the source script instead.',
    `const __ncbotLabels = ${JSON.stringify(Object.fromEntries(labels))};`,
    'const __ncbotVars = Object.create(null);',
    'let __ncbotPc = 0;',
    'let __ncbotExecutionCount = 0;',
    '__ncbotScriptLoop: while (__ncbotPc < ' + operations.length + ') {',
    `  if (++__ncbotExecutionCount > ${maxOperations}) {`,
    "    throw new Error('Workflow DSL หยุดเพื่อป้องกัน goto วนไม่สิ้นสุด');",
    '  }',
    '  switch (__ncbotPc) {',
    cases.map((block) => block.split('\n').map((line) => '    ' + line).join('\n')).join('\n'),
    '    default:',
    '      __ncbotPc = ' + operations.length + ';',
    '      break;',
    '  }',
    '}'
  ].join('\n');
}

module.exports = {
  parseWorkflowScript,
  compileWorkflowScript
};
