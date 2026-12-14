import { describe, it, expect } from 'vitest';
import { createReportPdf } from './report-pdf';
import type { CourtReadyReport } from '../models/report.model';

describe('report PDF', () => {
  it('produces multipage PDF bytes for long custody histories', () => {
    const report = { reportMetadata: { evidenceId: 'example' },
      chainOfCustody: Array.from({ length: 100 }, (_, i) => ({ action: 'Event ' + i }))
    } as unknown as CourtReadyReport;
    const pdf = createReportPdf(report);
    expect(pdf.output().startsWith('%PDF-')).toBe(true);
    expect(pdf.getNumberOfPages()).toBeGreaterThan(1);
  });
});
