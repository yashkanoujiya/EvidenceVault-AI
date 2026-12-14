import { jsPDF } from 'jspdf';
import type { CourtReadyReport } from '../models/report.model';

export function createReportPdf(report: CourtReadyReport): jsPDF {
  const pdf = new jsPDF({ unit: 'mm', format: 'a4', compress: true });
  let y = 0;
  function header() {
    pdf.setFillColor('#103940').rect(0, 0, 210, 24, 'F');
    pdf.setFont('helvetica', 'bold').setFontSize(15).setTextColor('#ffffff');
    pdf.text('EvidenceVault AI   /   Evidence report', 16, 15);
    pdf.setFontSize(9).text(String(pdf.getNumberOfPages()), 193, 15, { align: 'right' });
    y = 35;
  }
  function line(text: string, heading = false) {
    pdf.setFont('helvetica', heading ? 'bold' : 'normal').setFontSize(heading ? 12 : 10);
    const rows: string[] = pdf.splitTextToSize(text, 175);
    for (const row of rows) {
      if (y > 281) {
        pdf.addPage();
        header();
        pdf.setFont('helvetica', heading ? 'bold' : 'normal').setFontSize(heading ? 12 : 10);
      }
      pdf.setTextColor(heading ? '#006958' : '#20333d');
      if (/[^\x20-\x7e]/.test(row)) {
        // Use the browser's system font fallback for non-Latin evidence.
        const canvas = document.createElement('canvas');
        canvas.width = 2100;
        canvas.height = 72;
        const ctx = canvas.getContext('2d')!;
        ctx.font = '42px sans-serif';
        ctx.fillStyle = '#20333d';
        ctx.fillText(row, 0, 50, 2090);
        pdf.addImage(canvas, 'PNG', 16, y - 4.2, 175, 6);
      } else {
        pdf.text(row, 16, y);
      }
      y += heading ? 8 : 6;
    }
  }
  function fields(value: unknown, prefix = '') {
    if (value && typeof value === 'object' && Object.keys(value).length) {
      for (const [key, child] of Object.entries(value)) {
        if (key === 'authenticityScore') continue;
        const name = Array.isArray(value) ? '#' + (Number(key) + 1) : key.replace(/([A-Z])/g, ' $1').toLowerCase();
        fields(child, prefix ? prefix + ' / ' + name : name);
      }
    } else {
      line(prefix + '   ' + (value == null || typeof value === 'object' ? 'None' : String(value)));
    }
  }
  header();
  line('Automated checks cannot establish authenticity. Review the original evidence and custody history.');
  for (const [title, data] of Object.entries(report)) {
    y += 4;
    if (y > 271) { pdf.addPage(); header(); }
    line(title.replace(/([A-Z])/g, ' $1').toUpperCase(), true);
    fields(data);
  }
  return pdf;
}
