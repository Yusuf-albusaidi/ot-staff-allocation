// Minimal .xlsx writer (Office Open XML) with fills, bold/white fonts, borders,
// merged cells, column widths and A4-landscape fit-to-page print setup.
// Uses only Node built-ins (zlib for deflate and crc32).
import zlib from 'node:zlib';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');

function colName(i) {
  let s = '';
  i += 1;
  while (i > 0) {
    const m = (i - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    i = Math.floor((i - 1) / 26);
  }
  return s;
}

/**
 * @param {object} sheet
 * @param {string} sheet.name
 * @param {Array<Array<{v?:string|number, style?:{fill?:string, color?:string, bold?:boolean, size?:number, align?:string}}|null>>} sheet.rows
 * @param {Array<[number,number,number,number]>} sheet.merges  [r1,c1,r2,c2] zero-based inclusive
 * @param {number[]} sheet.widths
 * @param {number[]} [sheet.heights]
 */
export function buildXlsx(sheetOrSheets) {
  // one sheet, or several (each becomes a tab, in order)
  const sheets = Array.isArray(sheetOrSheets) ? sheetOrSheets : [sheetOrSheets];
  // collect distinct styles
  const styleKeys = ['{}'];
  const styleIndex = (st) => {
    const k = JSON.stringify(st || {});
    let i = styleKeys.indexOf(k);
    if (i < 0) {
      styleKeys.push(k);
      i = styleKeys.length - 1;
    }
    return i;
  };
  const rowsXmls = sheets.map((sheet) => sheet.rows.map((row, r) => {
    const cells = (row || []).map((cell, c) => {
      if (!cell) return '';
      const ref = `${colName(c)}${r + 1}`;
      const s = styleIndex(cell.style);
      if (cell.v === undefined || cell.v === null || cell.v === '') return `<c r="${ref}" s="${s}"/>`;
      if (typeof cell.v === 'number') return `<c r="${ref}" s="${s}"><v>${cell.v}</v></c>`;
      return `<c r="${ref}" s="${s}" t="inlineStr"><is><t xml:space="preserve">${esc(cell.v)}</t></is></c>`;
    }).join('');
    const ht = sheet.heights && sheet.heights[r] ? ` ht="${sheet.heights[r]}" customHeight="1"` : '';
    return `<row r="${r + 1}"${ht}>${cells}</row>`;
  }).join(''));

  const fonts = [];
  const fills = [];
  const xfs = styleKeys.map((k) => {
    const st = JSON.parse(k);
    const font = `<font>${st.bold ? '<b/>' : ''}<sz val="${st.size || 9}"/><color rgb="FF${(st.color || '111111').replace('#', '')}"/><name val="Calibri"/></font>`;
    let fi = fonts.indexOf(font);
    if (fi < 0) { fonts.push(font); fi = fonts.length - 1; }
    let fillId = 0;
    if (st.fill) {
      const fill = `<fill><patternFill patternType="solid"><fgColor rgb="FF${st.fill.replace('#', '')}"/><bgColor indexed="64"/></patternFill></fill>`;
      let i = fills.indexOf(fill);
      if (i < 0) { fills.push(fill); i = fills.length - 1; }
      fillId = i + 2;
    }
    const border = st.noBorder ? 0 : 1;
    // fit: one name in a fixed-size cell shrinks to fit instead of wrapping out of sight
    const align = `<alignment horizontal="${st.align || 'left'}" vertical="center" ${st.fit ? 'shrinkToFit="1"' : 'wrapText="1"'}/>`;
    return `<xf numFmtId="0" fontId="${fi}" fillId="${fillId}" borderId="${border}" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1">${align}</xf>`;
  });

  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<fonts count="${fonts.length}">${fonts.join('')}</fonts>
<fills count="${fills.length + 2}"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>${fills.join('')}</fills>
<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left style="thin"><color rgb="FF5B6472"/></left><right style="thin"><color rgb="FF5B6472"/></right><top style="thin"><color rgb="FF5B6472"/></top><bottom style="thin"><color rgb="FF5B6472"/></bottom><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="${xfs.length}">${xfs.join('')}</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

  const sheetXmls = sheets.map((sheet, n) => {
    const rowsXml = rowsXmls[n];
    const cols = (sheet.widths || []).map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('');
    const merges = (sheet.merges || []).map(([r1, c1, r2, c2]) => `<mergeCell ref="${colName(c1)}${r1 + 1}:${colName(c2)}${r2 + 1}"/>`).join('');
    const sheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>
<sheetViews><sheetView workbookViewId="0" showGridLines="0"/></sheetViews>
<sheetFormatPr defaultRowHeight="15"/>
${cols ? `<cols>${cols}</cols>` : ''}
<sheetData>${rowsXml}</sheetData>
${merges ? `<mergeCells count="${sheet.merges.length}">${merges}</mergeCells>` : ''}
<pageMargins left="0.3" right="0.3" top="0.3" bottom="0.3" header="0.1" footer="0.1"/>
<pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/>
</worksheet>`;
    return sheetXml;
  });
  const names = sheets.map((sheet, n) => esc(String(sheet.name || `Sheet${n + 1}`).replace(/[:\\/?*[\]]/g, ' ')).slice(0, 31));
  const lastCol = (sheet) => colName(Math.max(1, ...sheet.rows.map((r) => (r || []).length)) - 1);

  const files = {
    '[Content_Types].xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${sheets.map((_, n) => `<Override PartName="/xl/worksheets/sheet${n + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`,
    '_rels/.rels': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${names.map((nm, n) => `<sheet name="${nm}" sheetId="${n + 1}" r:id="rId${n + 1}"/>`).join('')}</sheets><definedNames>${sheets.map((sheet, n) => `<definedName name="_xlnm.Print_Area" localSheetId="${n}">'${names[n]}'!$A$1:$${lastCol(sheet)}$${Math.max(1, sheet.rows.length)}</definedName>`).join('')}</definedNames></workbook>`,
    'xl/_rels/workbook.xml.rels': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, n) => `<Relationship Id="rId${n + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${n + 1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
    'xl/styles.xml': stylesXml,
  };
  sheetXmls.forEach((x, n) => { files[`xl/worksheets/sheet${n + 1}.xml`] = x; });
  return zip(files);
}

function zip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  const dosTime = 0;
  const dosDate = (1 << 5) | 1; // 1980-01-01, deterministic output
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content, 'utf8');
    const comp = zlib.deflateRawSync(data);
    const crc = zlib.crc32(data);
    const nameBuf = Buffer.from(name, 'utf8');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(dosTime, 10);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(comp.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, nameBuf, comp);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(dosTime, 12);
    central.writeUInt16LE(dosDate, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(comp.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + comp.length;
  }
  const centralBuf = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralBuf, end]);
}
