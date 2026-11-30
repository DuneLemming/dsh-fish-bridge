(() => {
  'use strict';

  // A deliberately small Markdown subset. Source text is never HTML, a URL
  // attribute, a style value or a language-derived class. All links are inert.
  const MAX_DEPTH = 16;
  const MAX_NODES = 20000;
  const MAX_PARSE_LENGTH = 256 * 1024;
  const MAX_TABLE_COLUMNS = 128;
  const limitReached = Symbol('markdown-limit');
  const punctuation = /^[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]$/;

  function element(context, tag, className) {
    context.nodes += 1;
    if (context.nodes > MAX_NODES) throw limitReached;
    const node = context.document.createElement(tag);
    if (className) node.className = className;
    return node;
  }

  function text(context, parent, value) {
    if (value === '') return;
    context.nodes += 1;
    if (context.nodes > MAX_NODES) throw limitReached;
    parent.append(context.document.createTextNode(value));
  }

  function scrollable(node, label) {
    node.setAttribute('tabindex', '0');
    node.setAttribute('aria-label', label);
    return node;
  }

  function plain(context, parent, value) {
    const node = scrollable(element(context, 'pre', 'markdown-plain'), '原文，可横向滚动');
    text(context, node, value);
    parent.append(node);
  }

  // Index inline syntax once per block instead of repeatedly searching the
  // remaining suffix for every unmatched bracket, backtick or emphasis marker.
  function inlineIndex(source) {
    const code = new Map();
    const runs = [];
    for (let i = 0; i < source.length;) {
      if (source[i] === '`') {
        let end = i + 1;
        while (source[end] === '`') end += 1;
        runs.push({ start: i, end });
        i = end;
      } else i += 1;
    }
    const nextRun = new Map();
    const next = new Map();
    for (let i = runs.length - 1; i >= 0; i -= 1) {
      const run = runs[i];
      const length = run.end - run.start;
      if (next.has(length)) nextRun.set(run.start, next.get(length));
      next.set(length, run);
    }
    const brackets = new Map();
    const parentheses = new Map();
    const stacks = { '[': [], '(': [] };
    const markers = [];
    for (let i = 0; i < source.length;) {
      const char = source[i];
      if (char === '\\' && punctuation.test(source[i + 1] || '')) { i += 2; continue; }
      if (char === '`') {
        let end = i + 1;
        while (source[end] === '`') end += 1;
        const close = nextRun.get(i);
        if (close) {
          code.set(i, { content: end, close: close.start, end: close.end });
          i = close.end;
        } else i = end;
        continue;
      }
      if (char === '[' || char === '(') stacks[char].push(i);
      if (char === ']' || char === ')') {
        const stack = stacks[char === ']' ? '[' : '('];
        if (stack.length) (char === ']' ? brackets : parentheses).set(stack.pop(), i);
      }
      if (char === '*' || char === '_' || char === '~') {
        let end = i + 1;
        while (source[end] === char) end += 1;
        const size = end - i;
        // Longer, ambiguous delimiter runs remain literal, not partially lost.
        if ((char === '~' && size === 2) || (char !== '~' && size <= 3)) {
          const before = source[i - 1] || '';
          const after = source[end] || '';
          const intraword = char === '_' && /[\p{L}\p{N}]/u.test(before) && /[\p{L}\p{N}]/u.test(after);
          markers.push({ start: i, end, value: source.slice(i, end),
            open: !intraword && after !== '' && !/\s/.test(after),
            close: !intraword && before !== '' && !/\s/.test(before) });
        }
        i = end;
      } else i += 1;
    }
    const emphasis = new Map();
    const closers = new Map();
    for (let i = markers.length - 1; i >= 0; i -= 1) {
      const marker = markers[i];
      if (marker.open && closers.has(marker.value)) emphasis.set(marker.start, closers.get(marker.value));
      if (marker.close) closers.set(marker.value, marker);
    }
    return { code, brackets, parentheses, emphasis };
  }

  function inline(context, parent, source) {
    const index = inlineIndex(source);
    function appendRange(target, start, end, depth) {
      if (depth >= MAX_DEPTH) { text(context, target, source.slice(start, end)); return; }
      let literal = start;
      function flush(until) { text(context, target, source.slice(literal, until)); }
      for (let i = start; i < end;) {
        const char = source[i];
        if (char === '\\' && i + 1 < end && punctuation.test(source[i + 1])) {
          flush(i);
          text(context, target, source[i + 1]);
          i += 2;
          literal = i;
          continue;
        }
        if (char === '\n') {
          flush(i);
          target.append(element(context, 'br'));
          i += 1;
          literal = i;
          continue;
        }
        const span = index.code.get(i);
        if (span && span.end <= end) {
          flush(i);
          const node = element(context, 'code');
          text(context, node, source.slice(span.content, span.close));
          target.append(node);
          i = span.end;
          literal = i;
          continue;
        }
        const image = char === '!' && source[i + 1] === '[';
        const bracket = image ? i + 1 : i;
        if (image || char === '[') {
          const close = index.brackets.get(bracket);
          const destinationEnd = close === undefined ? undefined : index.parentheses.get(close + 1);
          if (close !== undefined && source[close + 1] === '(' && destinationEnd !== undefined && destinationEnd < end) {
            flush(i);
            const node = element(context, 'span', image ? 'markdown-image' : 'markdown-link');
            if (image) text(context, node, '图片：');
            appendRange(node, bracket + 1, close, depth + 1);
            const address = element(context, 'span', 'markdown-address');
            // Keep the entire destination, including optional title/angle syntax,
            // selectable as text. There is intentionally no URL interpretation.
            text(context, address, ` (${source.slice(close + 2, destinationEnd)})`);
            node.append(address);
            target.append(node);
            i = destinationEnd + 1;
            literal = i;
            continue;
          }
        }
        const close = index.emphasis.get(i);
        if (close && close.end <= end && i + close.value.length < close.start) {
          flush(i);
          const marker = close.value;
          const node = element(context, marker === '~~' ? 'del' : marker.length === 1 ? 'em' : 'strong');
          if (marker.length === 3) {
            const emphasis = element(context, 'em');
            appendRange(emphasis, i + marker.length, close.start, depth + 1);
            node.append(emphasis);
          } else appendRange(node, i + marker.length, close.start, depth + 1);
          target.append(node);
          i = close.end;
          literal = i;
          continue;
        }
        i += 1;
      }
      flush(end);
    }
    appendRange(parent, 0, source.length, 0);
  }

  function fence(line) {
    const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (!match || (match[1][0] === '`' && match[2].includes('`'))) return null;
    return { marker: match[1][0], size: match[1].length };
  }

  function closesFence(line, opening) {
    const match = /^ {0,3}(`+|~+)[ \t]*$/.exec(line);
    return match !== null && match[1][0] === opening.marker && match[1].length >= opening.size;
  }

  function heading(line) { return /^ {0,3}(#{1,6})[ \t]+(.*)$/.exec(line); }
  function quote(line) { return /^ {0,3}>[ \t]?(.*)$/.exec(line); }
  function rule(line) { return /^ {0,3}(?:\*(?:[ \t]*\*){2,}|-(?:[ \t]*-){2,}|_(?:[ \t]*_){2,})[ \t]*$/.test(line); }
  function listItem(line) {
    const match = /^( {0,3})([-+*]|[0-9]{1,9}[.)])([ \t]+)(.*)$/.exec(line);
    if (!match) return null;
    return { indent: match[1].length, marker: match[2], ordered: /^[0-9]/.test(match[2]),
      width: match[1].length + match[2].length + match[3].length, content: match[4] };
  }

  function cells(line) {
    const source = line.trim();
    if (!source.includes('|')) return null;
    const parts = [];
    let start = 0;
    for (let i = 0; i < source.length; i += 1) {
      if (source[i] === '\\') { i += 1; continue; }
      if (source[i] === '|') { parts.push(source.slice(start, i).trim()); start = i + 1; }
    }
    parts.push(source.slice(start).trim());
    if (source.startsWith('|')) parts.shift();
    if (source.endsWith('|') && start === source.length) parts.pop();
    return parts.length > 0 && parts.length <= MAX_TABLE_COLUMNS ? parts : null;
  }

  function tableHeader(lines, start) {
    if (start + 1 >= lines.length || !lines[start + 1].includes('-')) return null;
    const separator = cells(lines[start + 1]);
    if (!separator || !separator.every(value => /^:?-{3,}:?$/.test(value))) return null;
    const header = cells(lines[start]);
    if (!header || header.length !== separator.length) return null;
    return { header, alignment: separator.map(value => value.startsWith(':') && value.endsWith(':') ? 'center' :
      value.endsWith(':') ? 'right' : 'left') };
  }

  function startsBlock(lines, index) {
    const line = lines[index];
    return line.trim() === '' || fence(line) || heading(line) || quote(line) || rule(line) || listItem(line) || tableHeader(lines, index);
  }

  function blocks(context, parent, lines, depth) {
    if (depth >= MAX_DEPTH) { plain(context, parent, lines.join('\n')); return; }
    for (let i = 0; i < lines.length;) {
      const line = lines[i];
      if (line.trim() === '') { i += 1; continue; }
      const opening = fence(line);
      if (opening) {
        let end = i + 1;
        while (end < lines.length && !closesFence(lines[end], opening)) end += 1;
        if (end === lines.length) {
          // A streamed or malformed fence keeps its opening marker and all text.
          plain(context, parent, lines.slice(i).join('\n'));
          return;
        }
        const pre = scrollable(element(context, 'pre'), '代码块，可横向滚动');
        const code = element(context, 'code');
        text(context, code, lines.slice(i + 1, end).join('\n') + (end > i + 1 ? '\n' : ''));
        pre.append(code);
        parent.append(pre);
        i = end + 1;
        continue;
      }
      const title = heading(line);
      if (title) {
        const node = element(context, `h${title[1].length}`);
        inline(context, node, title[2].replace(/[ \t]+#+[ \t]*$/, ''));
        parent.append(node);
        i += 1;
        continue;
      }
      if (rule(line)) { parent.append(element(context, 'hr')); i += 1; continue; }
      if (quote(line)) {
        const content = [];
        while (i < lines.length) {
          const match = quote(lines[i]);
          if (!match) break;
          content.push(match[1]);
          i += 1;
        }
        const node = element(context, 'blockquote');
        blocks(context, node, content, depth + 1);
        parent.append(node);
        continue;
      }
      const first = listItem(line);
      if (first) {
        const list = element(context, first.ordered ? 'ol' : 'ul');
        if (first.ordered) list.setAttribute('start', String(parseInt(first.marker, 10)));
        let hasTasks = false;
        while (i < lines.length) {
          const current = listItem(lines[i]);
          if (!current || current.indent !== first.indent || current.ordered !== first.ordered) break;
          const item = element(context, 'li');
          let content = current.content;
          const task = /^\[([ xX])\](?:[ \t]+|$)(.*)$/.exec(content);
          if (task) {
            hasTasks = true;
            item.className = 'markdown-task-item';
            const checkbox = element(context, 'input');
            checkbox.type = 'checkbox';
            checkbox.disabled = true;
            checkbox.checked = task[1] !== ' ';
            checkbox.setAttribute('aria-label', `${checkbox.checked ? '已完成' : '未完成'}：${task[2]}`);
            item.append(checkbox);
            content = task[2];
          }
          const nested = [content];
          const indentation = ' '.repeat(current.width);
          i += 1;
          while (i < lines.length) {
            const next = listItem(lines[i]);
            if (next && next.indent === first.indent) break;
            if (lines[i].trim() === '') {
              let after = i + 1;
              while (after < lines.length && lines[after].trim() === '') after += 1;
              if (after === lines.length || !lines[after].startsWith(indentation)) break;
              // Consume this blank run once; do not rescan its suffix per line.
              while (i < after) { nested.push(''); i += 1; }
              continue;
            } else if (!lines[i].startsWith(indentation)) break;
            nested.push(lines[i].slice(Math.min(current.width, lines[i].length)));
            i += 1;
          }
          blocks(context, item, nested, depth + 1);
          list.append(item);
        }
        if (hasTasks) list.className = 'markdown-task-list';
        parent.append(list);
        continue;
      }
      const table = tableHeader(lines, i);
      if (table) {
        const wrapper = scrollable(element(context, 'div', 'markdown-table-wrap'), '表格，可横向滚动');
        const node = element(context, 'table');
        const head = element(context, 'thead');
        const body = element(context, 'tbody');
        function row(values, cellTag) {
          const rowNode = element(context, 'tr');
          values.forEach((value, column) => {
            const cell = element(context, cellTag, `markdown-align-${table.alignment[column]}`);
            inline(context, cell, value);
            rowNode.append(cell);
          });
          return rowNode;
        }
        head.append(row(table.header, 'th'));
        i += 2;
        while (i < lines.length) {
          const values = cells(lines[i]);
          // Never silently discard overflow cells or consume malformed rows.
          if (!values || values.length !== table.header.length) break;
          body.append(row(values, 'td'));
          i += 1;
        }
        node.append(head, body);
        wrapper.append(node);
        parent.append(wrapper);
        continue;
      }
      const paragraph = [line];
      i += 1;
      while (i < lines.length && !startsBlock(lines, i)) { paragraph.push(lines[i]); i += 1; }
      const node = element(context, 'p');
      inline(context, node, paragraph.join('\n'));
      parent.append(node);
    }
  }

  function render(target, source) {
    if (typeof source !== 'string') throw new TypeError('Markdown source must be a string');
    const document = target.ownerDocument || window.document;
    const context = { document, nodes: 0 };
    const staging = document.createElement('div');
    try {
      // Avoid building a delimiter index or line array for very large messages.
      // This is a formatting limit only: the fallback retains every character.
      if (source.length > MAX_PARSE_LENGTH) throw limitReached;
      blocks(context, staging, source.replace(/\r\n?/g, '\n').split('\n'), 0);
    } catch (error) {
      if (error !== limitReached) throw error;
      // A DOM budget bounds pathological tiny-token input, not message length.
      // Fall back atomically to the complete original (including line endings).
      const fallback = scrollable(document.createElement('pre'), '原文，可横向滚动');
      fallback.className = 'markdown-plain';
      fallback.append(document.createTextNode(source));
      staging.replaceChildren(fallback);
    }
    target.replaceChildren();
    while (staging.firstChild) target.append(staging.firstChild);
  }

  window.fishMarkdown = Object.freeze({ render });
})();
