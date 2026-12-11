// SQL 语句拆分：识别引号 / 注释里的分号，避免把字符串拆断。
//
// sqlite 与 postgres 的「多语句执行」共用这一份拆法：两边都按语句逐条跑，
// 一条失败即停止后续语句，错误记在该条结果里。

/** 简单 SQL 拆分：识别引号 / 注释里的分号，避免把字符串拆断。 */
export function splitSqlStatements(sql: string, opts?: { dollarQuotes?: boolean }): string[] {
  const out: string[] = [];
  let buf = '';
  let quote = '';
  let dollarTag = '';
  let lineComment = false;
  let blockComment = false;
  const text = String(sql || '');
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    const next = text[i + 1] || '';
    if (lineComment) {
      buf += ch;
      if (ch === '\n') lineComment = false;
      continue;
    }
    if (blockComment) {
      buf += ch;
      if (ch === '*' && next === '/') {
        buf += next;
        i += 1;
        blockComment = false;
      }
      continue;
    }
    // PostgreSQL 的 $$ / $tag$  dollar-quote：函数体里的分号不是语句分隔符。
    if (dollarTag) {
      buf += ch;
      if (ch === '$' && text.startsWith(dollarTag, i)) {
        buf += text.slice(i + 1, i + dollarTag.length);
        i += dollarTag.length - 1;
        dollarTag = '';
      }
      continue;
    }
    if (quote) {
      buf += ch;
      if (ch === quote) {
        if (next === quote) {
          buf += next;
          i += 1;
        } else {
          quote = '';
        }
      }
      continue;
    }
    if (ch === '-' && next === '-') {
      lineComment = true;
      buf += ch;
      continue;
    }
    if (ch === '/' && next === '*') {
      blockComment = true;
      buf += ch;
      continue;
    }
    if (opts?.dollarQuotes && ch === '$') {
      const match = /^\$[A-Za-z_][A-Za-z0-9_]*\$|^\$\$/.exec(text.slice(i));
      if (match) {
        dollarTag = match[0];
        buf += dollarTag;
        i += dollarTag.length - 1;
        continue;
      }
    }
    if (ch === "'" || ch === '"' || ch === '`' || ch === '[') {
      quote = ch === '[' ? ']' : ch;
      buf += ch;
      continue;
    }
    if (ch === ';') {
      const one = buf.trim();
      if (one) out.push(one);
      buf = '';
      continue;
    }
    buf += ch;
  }
  const tail = buf.trim();
  if (tail) out.push(tail);
  return out;
}
