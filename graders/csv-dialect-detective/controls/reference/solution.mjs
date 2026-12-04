function parse(text, delimiter) {
  const rows = [];
  let row = [];
  let field = '';
  let state = 'start';
  const endField = () => {
    row.push(field);
    field = '';
    state = 'start';
  };

  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (state === 'quoted') {
      if (char !== '"') {
        field += char;
      } else if (text[index + 1] === '"') {
        field += '"';
        index++;
      } else {
        state = 'closed';
      }
    } else if (char === delimiter) {
      endField();
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[++index] !== '\n') return null;
      endField();
      rows.push(row);
      row = [];
    } else if (char === '"' && state === 'start') {
      state = 'quoted';
    } else if (char === '"' || state === 'closed') {
      return null;
    } else {
      field += char;
      state = 'unquoted';
    }
  }
  if (state === 'quoted') return null;
  if (state !== 'start' || row.length) {
    endField();
    rows.push(row);
  }
  const width = rows[0]?.length;
  return rows.length >= 2 && width >= 2 && rows.every(record => record.length === width) ? rows : null;
}

export function solve({ text }) {
  if (text.startsWith('\uFEFF')) text = text.slice(1);
  const matches = [];
  for (const delimiter of [',', ';', '\t']) {
    const rows = parse(text, delimiter);
    if (rows) matches.push({ delimiter, rows });
  }
  return matches.length === 1 ? matches[0] : null;
}
