import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';

function sanitizeWinAnsi(text: string): string {
  return text
    .replace(/\u2018|\u2019/g, "'")
    .replace(/\u201C|\u201D/g, '"')
    .replace(/\u2013|\u2014/g, '-')
    .replace(/\u2026/g, '...')
    .replace(/\u2022/g, '*')
    .replace(/[^\x09\x0A\x0D\x20-\x7E\xA0-\xFF]/g, ' ');
}

function wrapLine(text: string, maxChars: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length === 0) return [''];
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    if ((current + ' ' + word).trim().length <= maxChars) {
      current = (current + ' ' + word).trim();
    } else {
      if (current) lines.push(current);
      if (word.length > maxChars) {
        for (let i = 0; i < word.length; i += maxChars) {
          lines.push(word.slice(i, i + maxChars));
        }
        current = '';
      } else {
        current = word;
      }
    }
  }
  if (current) lines.push(current);
  return lines;
}

export async function generateDocumentPdf(params: {
  title: string;
  subtitle?: string;
  bodyText: string;
  sources?: Array<{ title: string; url: string }>;
}): Promise<Uint8Array> {
  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle(sanitizeWinAnsi(params.title));
  pdfDoc.setAuthor('Rare');
  pdfDoc.setCreator('Rare Document Engine');
  pdfDoc.setCreationDate(new Date());

  const fontRegular = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

  const pageWidth = 612;
  const pageHeight = 792;
  const marginX = 54;
  const marginTop = 62;
  const marginBottom = 56;
  const usableWidth = pageWidth - marginX * 2;
  const lineHeight = 15;

  let page = pdfDoc.addPage([pageWidth, pageHeight]);
  let cursorY = pageHeight - marginTop;

  const drawHeaderFooter = (p: typeof page, pageNum: number) => {
    p.drawText('Rare', {
      x: marginX,
      y: pageHeight - 32,
      size: 9,
      font: fontBold,
      color: rgb(0.32, 0.36, 0.42),
    });
    p.drawLine({
      start: { x: marginX, y: pageHeight - 40 },
      end: { x: pageWidth - marginX, y: pageHeight - 40 },
      thickness: 0.5,
      color: rgb(0.84, 0.86, 0.89),
    });
    p.drawText(`Page ${pageNum}`, {
      x: pageWidth - marginX - 38,
      y: 28,
      size: 9,
      font: fontRegular,
      color: rgb(0.45, 0.49, 0.55),
    });
    p.drawText(`Generated ${new Date().toISOString().slice(0, 10)}`, {
      x: marginX,
      y: 28,
      size: 9,
      font: fontRegular,
      color: rgb(0.45, 0.49, 0.55),
    });
  };

  let pageNum = 1;
  drawHeaderFooter(page, pageNum);

  const ensureSpace = (needed: number) => {
    if (cursorY - needed < marginBottom) {
      page = pdfDoc.addPage([pageWidth, pageHeight]);
      pageNum += 1;
      drawHeaderFooter(page, pageNum);
      cursorY = pageHeight - marginTop;
    }
  };

  // Title
  const titleLines = wrapLine(sanitizeWinAnsi(params.title), 52);
  for (const line of titleLines) {
    ensureSpace(26);
    page.drawText(line, {
      x: marginX,
      y: cursorY,
      size: 18,
      font: fontBold,
      color: rgb(0.07, 0.09, 0.15),
    });
    cursorY -= 24;
  }

  if (params.subtitle) {
    const subLines = wrapLine(sanitizeWinAnsi(params.subtitle), 82);
    for (const line of subLines) {
      ensureSpace(16);
      page.drawText(line, {
        x: marginX,
        y: cursorY,
        size: 10,
        font: fontRegular,
        color: rgb(0.35, 0.39, 0.46),
      });
      cursorY -= 14;
    }
  }

  cursorY -= 10;
  page.drawLine({
    start: { x: marginX, y: cursorY },
    end: { x: pageWidth - marginX, y: cursorY },
    thickness: 0.75,
    color: rgb(0.84, 0.86, 0.89),
  });
  cursorY -= 18;

  const paragraphs = sanitizeWinAnsi(params.bodyText).split(/\r?\n/);
  for (const rawPara of paragraphs) {
    const trimmed = rawPara.trim();
    if (!trimmed) {
      cursorY -= 8;
      continue;
    }
    const isHeading = trimmed.startsWith('# ') || trimmed.startsWith('## ') || trimmed.startsWith('### ');
    const cleanText = trimmed.replace(/^#{1,3}\s+/, '').replace(/\*\*/g, '');
    const wrapped = wrapLine(cleanText, isHeading ? 64 : Math.floor(usableWidth / 5.4));

    if (isHeading) cursorY -= 6;
    for (const line of wrapped) {
      ensureSpace(lineHeight + 2);
      page.drawText(line, {
        x: marginX,
        y: cursorY,
        size: isHeading ? 12.5 : 10,
        font: isHeading ? fontBold : fontRegular,
        color: isHeading ? rgb(0.07, 0.09, 0.15) : rgb(0.16, 0.2, 0.26),
      });
      cursorY -= isHeading ? 17 : lineHeight;
    }
  }

  if (params.sources && params.sources.length > 0) {
    cursorY -= 14;
    ensureSpace(32);
    page.drawText('Verified Sources', {
      x: marginX,
      y: cursorY,
      size: 12,
      font: fontBold,
      color: rgb(0.07, 0.09, 0.15),
    });
    cursorY -= 18;
    for (const src of params.sources) {
      const label = sanitizeWinAnsi(`${src.title || src.url} — ${src.url}`);
      for (const line of wrapLine(label, 84)) {
        ensureSpace(14);
        page.drawText(line, {
          x: marginX,
          y: cursorY,
          size: 8.5,
          font: fontRegular,
          color: rgb(0.11, 0.31, 0.85),
        });
        cursorY -= 12;
      }
      cursorY -= 3;
    }
  }

  return pdfDoc.save();
}
