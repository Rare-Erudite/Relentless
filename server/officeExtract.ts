import JSZip from 'jszip';

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

function xmlTagsToLines(xml: string, breakTagRegex: RegExp): string {
  return decodeXmlEntities(
    xml
      .replace(breakTagRegex, '\n')
      .replace(/<[^>]+>/g, ' ')
      .replace(/[ \t]{2,}/g, ' ')
      .replace(/\n[ \t]+/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
  );
}

export async function extractOfficeOrArchiveText(buffer: Buffer, ext: string): Promise<string> {
  const lower = ext.toLowerCase();

  if (lower === '.rtf') {
    return buffer
      .toString('utf8')
      .replace(/\\par[d]?/g, '\n')
      .replace(/\{\\[^{}]*\}/g, '')
      .replace(/\\[a-z]+-?\d* ?/g, '')
      .replace(/[{}]/g, '')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
      .slice(0, 120_000);
  }

  try {
    const zip = await JSZip.loadAsync(buffer);
    const names = Object.keys(zip.files).sort();

    if (lower === '.docx') {
      const docXml = await zip.file('word/document.xml')?.async('string');
      if (docXml) {
        return xmlTagsToLines(docXml, /<\/w:p>|<w:br[^>]*\/>/g).slice(0, 120_000);
      }
    }

    if (lower === '.pptx') {
      const slideFiles = names.filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n));
      slideFiles.sort((a, b) => {
        const na = Number(a.match(/slide(\d+)/)?.[1] || 0);
        const nb = Number(b.match(/slide(\d+)/)?.[1] || 0);
        return na - nb;
      });
      const sections: string[] = [];
      for (const file of slideFiles) {
        const xml = await zip.file(file)?.async('string');
        if (!xml) continue;
        const num = file.match(/slide(\d+)/)?.[1] || '?';
        const text = xmlTagsToLines(xml, /<\/a:p>|<a:br[^>]*\/>/g);
        if (text) sections.push(`## Slide ${num}\n${text}`);
      }
      if (sections.length) return sections.join('\n\n').slice(0, 120_000);
    }

    if (lower === '.xlsx') {
      const sharedStringsXml = await zip.file('xl/sharedStrings.xml')?.async('string');
      const shared: string[] = [];
      if (sharedStringsXml) {
        const matches = sharedStringsXml.match(/<si[\s\S]*?<\/si>/g) || [];
        for (const m of matches) {
          shared.push(xmlTagsToLines(m, /<\/t>/g).replace(/\s+/g, ' ').trim());
        }
      }
      const sheets = names.filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n));
      const parts: string[] = [];
      for (const sheet of sheets.slice(0, 8)) {
        const xml = await zip.file(sheet)?.async('string');
        if (!xml) continue;
        const rows = xml.match(/<row[\s\S]*?<\/row>/g) || [];
        const lines: string[] = [];
        for (const row of rows.slice(0, 200)) {
          const cells = row.match(/<c\b[\s\S]*?<\/c>/g) || [];
          const vals = cells.map((cell) => {
            const isShared = /\bt="s"/.test(cell);
            const vMatch = cell.match(/<v>([\s\S]*?)<\/v>/);
            const inlineMatch = cell.match(/<t[^>]*>([\s\S]*?)<\/t>/);
            if (isShared && vMatch) {
              const idx = Number(vMatch[1]);
              return shared[idx] ?? vMatch[1];
            }
            if (inlineMatch) return decodeXmlEntities(inlineMatch[1]);
            if (vMatch) return decodeXmlEntities(vMatch[1]);
            return '';
          });
          if (vals.some(Boolean)) lines.push(vals.join(' | '));
        }
        if (lines.length) parts.push(`## ${sheet.replace('xl/worksheets/', '')}\n${lines.join('\n')}`);
      }
      if (parts.length) return parts.join('\n\n').slice(0, 120_000);
    }

    if (lower === '.odt' || lower === '.ods' || lower === '.odp') {
      const xml = await zip.file('content.xml')?.async('string');
      if (xml) {
        return xmlTagsToLines(xml, /<\/text:p>|<\/table:table-row>/g).slice(0, 120_000);
      }
    }

    if (lower === '.epub') {
      const htmlFiles = names.filter((n) => /\.(xhtml|html|htm)$/i.test(n)).slice(0, 20);
      const chunks: string[] = [];
      for (const hf of htmlFiles) {
        const html = await zip.file(hf)?.async('string');
        if (!html) continue;
        const txt = xmlTagsToLines(html, /<\/p>|<\/h[1-6]>|<br[^>]*\/?>/gi);
        if (txt) chunks.push(txt);
      }
      if (chunks.length) return chunks.join('\n\n').slice(0, 120_000);
    }
  } catch {
    // Fallback if archive is encrypted or legacy binary format
  }

  return `[Uploaded ${lower.toUpperCase()} document — ${buffer.byteLength.toLocaleString()} bytes. If it is a password-protected or legacy binary format, convert it to PDF, DOCX, TXT, or Markdown for full text extraction.]`;
}
