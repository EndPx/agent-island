function table(text, separator) {
  const rows = [];
  let row = [];
  let field = '';
  let state = 'start';
  let atEnd = false;
  const finish = () => {
    row.push(field);
    field = '';
    state = 'start';
  };

  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    atEnd = false;
    if (state === 'quoted') {
      if (char !== '"') field += char;
      else if (text[i + 1] === '"') {
        field += '"';
        i++;
      } else state = 'closed';
    } else if (char === separator) {
      finish();
    } else if (char === '\n' || (char === '\r' && text[i + 1] === '\n')) {
      if (char === '\r') i++;
      finish();
      rows.push(row);
      row = [];
      atEnd = true;
    } else if (char === '"' && state === 'start') {
      state = 'quoted';
    } else {
      if (state === 'closed' || char === '"' || char === '\r') return null;
      field += char;
      state = 'plain';
    }
  }

  if (state === 'quoted') return null;
  if (!atEnd) {
    finish();
    rows.push(row);
  }
  const width = rows[0].length;
  return rows.length >= 2 && width >= 2 && rows.every(record => record.length === width) ? rows : null;
}

export function solve({ text }) {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const candidates = [',', ';', '\t'].map(delimiter => ({ delimiter, rows: table(text, delimiter) })).filter(item => item.rows);
  return candidates.length === 1 ? candidates[0] : null;
}
