export function solve({text}) {
  const matches = [];
  for (const delimiter of [',',';','\t']) {
    const field = new RegExp('"((?:[^"]|"")*)"|([^"' + delimiter + '\\r\\n]*)', 'y');
    const rows = [];
    let row = [], offset = 0, done = false;
    while (true) {
      field.lastIndex = offset;
      const match = field.exec(text);
      if (!match) break;
      row.push(match[1]?.replaceAll('""','"') ?? match[2]);
      offset = field.lastIndex;
      if (text[offset] === delimiter) { offset++; continue; }
      if (offset === text.length) { rows.push(row); done = true; break; }
      if (text[offset] === '\r' && text[offset+1] === '\n') offset++;
      if (text[offset++] !== '\n') break;
      rows.push(row);
      row = [];
      if (offset === text.length) { done = true; break; }
    }
    if (done && rows.length >= 2 && rows[0].length >= 2 &&
        rows.every(record => record.length === rows[0].length)) {
      matches.push({delimiter,rows});
    }
  }
  return matches.length === 1 ? matches[0] : null;
}
