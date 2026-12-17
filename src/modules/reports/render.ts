import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';

import type { ReportSnapshot } from './report-data';

export interface ReportHeading {
  title: string;
  periodStart: string;
  periodEnd: string;
}

/** Devuelve la imagen solo si el generador de PDF la entiende (PNG o JPEG). */
export type PhotoLoader = (id: string) => Promise<Buffer | null>;

const INK = '#111827';
const MUTED = '#6b7280';
const LINE = '#e5e7eb';
const ACCENT = '#1f6fd0';

const indicators = ({ metrics: m }: ReportSnapshot): [string, string][] => [
  ['Asignaciones completadas', `${m.assignmentsCompleted} de ${m.assignmentsTotal}`],
  ['Cumplimiento', m.assignmentsTotal ? `${m.complianceRate}%` : 'Sin asignaciones'],
  ['Fotografías registradas', String(m.evidencesCaptured)],
  ['No conformidades', `${m.nonCompliancesOpen} abiertas · ${m.nonCompliancesResolved} resueltas`],
];

export async function renderPdf(data: ReportSnapshot, heading: ReportHeading, photo: PhotoLoader): Promise<Buffer> {
  const doc = new PDFDocument({ size: 'LETTER', margin: 48, bufferPages: true });
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  const left = doc.page.margins.left;
  const width = doc.page.width - left * 2;
  const bottom = () => doc.page.height - doc.page.margins.bottom - 24;
  const room = (height: number) => {
    if (doc.y + height > bottom()) doc.addPage();
  };
  const note = (text: string) => doc.fillColor(MUTED).font('Helvetica').fontSize(9).text(text, left);

  // Encabezado de la empresa.
  const logo = data.logo?.match(/^data:image\/(?:png|jpeg);base64,(.+)$/);
  const textLeft = logo ? left + 56 : left;
  if (logo) doc.image(Buffer.from(logo[1]!, 'base64'), left, 48, { fit: [44, 44] });
  doc.fillColor(INK).font('Helvetica-Bold').fontSize(14).text(data.company, textLeft, 52);
  if (data.options.header) doc.fillColor(MUTED).font('Helvetica').fontSize(9).text(data.options.header, textLeft);
  doc.moveTo(left, 102).lineTo(left + width, 102).strokeColor(ACCENT).lineWidth(2).stroke();

  doc.fillColor(ACCENT).font('Helvetica-Bold').fontSize(9).text(data.typeLabel.toUpperCase(), left, 116);
  doc.fillColor(INK).fontSize(16).text(heading.title, { width });
  note(`${data.projectName} · Periodo ${heading.periodStart} a ${heading.periodEnd} · Generado por ${data.authorName}`);
  doc.moveDown();

  const section = (title: string, needed = 60) => {
    room(needed);
    doc.moveDown(0.8).fillColor(INK).font('Helvetica-Bold').fontSize(12).text(title, left);
    doc.moveDown(0.4);
  };

  const row = (cells: string[], widths: number[], heading = false) => {
    doc.font(heading ? 'Helvetica-Bold' : 'Helvetica').fontSize(8);
    const height = Math.max(...cells.map((c, i) => doc.heightOfString(c || '—', { width: widths[i]! - 8 }))) + 8;
    room(height);
    const top = doc.y;
    let x = left;
    cells.forEach((cell, i) => {
      doc.fillColor(heading ? MUTED : INK).text(cell || '—', x + 4, top + 4, { width: widths[i]! - 8 });
      x += widths[i]!;
    });
    doc.moveTo(left, top + height).lineTo(left + width, top + height).strokeColor(LINE).lineWidth(0.5).stroke();
    doc.x = left;
    doc.y = top + height;
  };

  if (data.showSummary) {
    section('Indicadores del periodo');
    for (const [label, value] of indicators(data)) row([label, value], [width * 0.45, width * 0.55]);
  }

  for (const table of data.tables) {
    section(table.title);
    if (!table.rows.length) {
      note('Sin registros en el periodo.');
      continue;
    }
    // El ancho de cada columna sigue a su contenido, con un mínimo y un máximo.
    const weight = table.columns.map((column, i) =>
      Math.min(32, Math.max(9, column.length, ...table.rows.map((r) => (r[i] ?? '').length))),
    );
    const total = weight.reduce((a, b) => a + b, 0);
    const widths = weight.map((w) => (w / total) * width);
    row(table.columns, widths, true);
    for (const cells of table.rows) row(cells, widths);
  }

  if (data.evidences) {
    const size = (width - 12) / 2;
    const tall = size * 0.66;
    // El título va en la misma página que la primera fila de fotos.
    section('Registro fotográfico', data.evidences.length ? tall + 100 : 60);
    if (!data.evidences.length) note('Sin fotografías en el periodo.');
    for (const group of data.evidences) {
      room(tall + 40);
      doc.fillColor(INK).font('Helvetica-Bold').fontSize(10).text(group.title, left);
      doc.fillColor(MUTED).font('Helvetica').fontSize(8).text(group.subtitle);
      doc.moveDown(0.3);
      for (let i = 0; i < group.photoIds.length; i += 2) {
        const images = await Promise.all(group.photoIds.slice(i, i + 2).map(photo));
        room(tall + 8);
        const top = doc.y;
        images.forEach((image, column) => {
          const x = left + column * (size + 12);
          doc.rect(x, top, size, tall).strokeColor(LINE).lineWidth(0.5).stroke();
          if (image) {
            doc.image(image, x + 2, top + 2, { fit: [size - 4, tall - 4], align: 'center', valign: 'center' });
          } else {
            doc.fillColor(MUTED).fontSize(8).text('Fotografía no disponible', x, top + tall / 2, { width: size, align: 'center' });
          }
        });
        doc.x = left;
        doc.y = top + tall + 8;
      }
      doc.moveDown(0.4);
    }
  }

  const { signatures } = data.options;
  if (signatures.length) {
    room(80);
    const top = doc.y + 48;
    const each = width / signatures.length;
    signatures.forEach((label, i) => {
      const x = left + i * each;
      doc.moveTo(x + 8, top).lineTo(x + each - 8, top).strokeColor(INK).lineWidth(0.5).stroke();
      doc.fillColor(MUTED).font('Helvetica').fontSize(8).text(label, x + 8, top + 4, { width: each - 16, align: 'center' });
    });
  }

  const { count } = doc.bufferedPageRange();
  for (let page = 0; page < count; page++) {
    doc.switchToPage(page);
    // Escribir en el margen inferior abriría una página nueva.
    doc.page.margins.bottom = 0;
    const text = [data.options.footer, `Página ${page + 1} de ${count}`].filter(Boolean).join(' · ');
    doc.fillColor(MUTED).font('Helvetica').fontSize(7).text(text, left, doc.page.height - 36, { width, align: 'center' });
  }

  doc.end();
  return done;
}

export async function renderExcel(data: ReportSnapshot, heading: ReportHeading): Promise<Buffer> {
  const book = new ExcelJS.Workbook();
  const summary = book.addWorksheet('Resumen');
  summary.columns = [{ width: 32 }, { width: 60 }];
  summary.addRows([
    [data.company],
    [data.options.header],
    [],
    ['Informe', heading.title],
    ['Tipo', data.typeLabel],
    ['Proyecto', data.projectName],
    ['Periodo', `${heading.periodStart} a ${heading.periodEnd}`],
    ['Generado por', data.authorName],
    [],
    ...(data.showSummary ? indicators(data) : []),
  ]);
  summary.getRow(1).font = { bold: true, size: 14 };

  const sheet = (name: string, columns: string[], rows: string[][]) => {
    // Excel limita los nombres a 31 caracteres.
    const page = book.addWorksheet(name.slice(0, 31));
    page.columns = columns.map((header, i) => ({
      header,
      width: Math.min(60, Math.max(12, header.length + 2, ...rows.map((r) => (r[i] ?? '').length + 2))),
    }));
    page.addRows(rows);
    page.getRow(1).font = { bold: true };
  };
  for (const table of data.tables) sheet(table.title, table.columns, table.rows);
  if (data.evidences) {
    sheet(
      'Registro fotográfico',
      ['Asignación', 'Detalle', 'Fotos incluidas'],
      data.evidences.map((g) => [g.title, g.subtitle, String(g.photoIds.length)]),
    );
  }
  return Buffer.from(await book.xlsx.writeBuffer());
}
