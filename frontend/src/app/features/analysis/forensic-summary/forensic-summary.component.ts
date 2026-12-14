import { Component, Input, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { MatCardModule } from '@angular/material/card';
import { MatIconModule } from '@angular/material/icon';
import { MatChipsModule } from '@angular/material/chips';
import { MatTooltipModule } from '@angular/material/tooltip';

import { SummaryMetadata } from '../models/analysis.models';

/**
 * Represents a parsed section of a forensic summary.
 */
export interface ForensicSection {
  title: string;
  content: string;
}

/**
 * The five expected forensic summary section titles from the Groq provider.
 */
const SECTION_TITLES = [
  'Executive Summary',
  'Key Findings',
  'Integrity Assessment',
  'Risk Assessment',
  'Recommended Actions'
];

/**
 * Regex pattern to match section headers in the summary text.
 * Supports formats like:
 *   ## Executive Summary
 *   Executive Summary:
 *   **Executive Summary**
 */
const SECTION_HEADER_REGEX = /^(?:#{1,3}\s+|(?:\*\*))?(Executive Summary|Key Findings|Integrity Assessment|Risk Assessment|Recommended Actions)(?:\*\*)?:?\s*$/im;

@Component({
  selector: 'app-forensic-summary',
  standalone: true,
  imports: [
    CommonModule,
    MatCardModule,
    MatIconModule,
    MatChipsModule,
    MatTooltipModule
  ],
  templateUrl: './forensic-summary.component.html',
  styleUrl: './forensic-summary.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class ForensicSummaryComponent {
  @Input() summaryText: string = '';
  @Input() summaryMetadata: SummaryMetadata | null | undefined = null;

  /**
   * Returns parsed sections if section markers are found, otherwise null
   * to indicate plain-text fallback rendering.
   */
  get sections(): ForensicSection[] | null {
    if (!this.summaryText) {
      return null;
    }

    const parsed = this.parseSections(this.summaryText);
    return parsed.length > 0 ? parsed : null;
  }

  /**
   * Whether to render in plain-text mode (no section markers found).
   */
  get isPlainText(): boolean {
    return this.sections === null;
  }

  /**
   * Returns a user-friendly label for the provider badge.
   */
  get providerLabel(): string {
    if (!this.summaryMetadata) return '';
    return this.summaryMetadata.provider === 'groq' ? 'Groq AI' : 'Template';
  }

  /**
   * Returns an icon for the provider badge.
   */
  get providerIcon(): string {
    if (!this.summaryMetadata) return 'smart_toy';
    return this.summaryMetadata.provider === 'groq' ? 'psychology' : 'description';
  }

  /**
   * Formats the generation timestamp for display.
   */
  get formattedTimestamp(): string {
    if (!this.summaryMetadata?.generatedAt) return '';
    try {
      const date = new Date(this.summaryMetadata.generatedAt);
      if (isNaN(date.getTime())) return this.summaryMetadata.generatedAt;
      return date.toLocaleString();
    } catch {
      return this.summaryMetadata.generatedAt;
    }
  }

  /**
   * Returns an icon for each section based on its title.
   */
  getSectionIcon(title: string): string {
    switch (title) {
      case 'Executive Summary': return 'summarize';
      case 'Key Findings': return 'find_in_page';
      case 'Integrity Assessment': return 'verified_user';
      case 'Risk Assessment': return 'warning';
      case 'Recommended Actions': return 'checklist';
      default: return 'article';
    }
  }

  /**
   * Parses the summary text into labeled sections.
   * Supports markdown-style headers (## Title), colon-style (Title:),
   * and bold-style (**Title**).
   */
  private parseSections(text: string): ForensicSection[] {
    const lines = text.split('\n');
    const sections: ForensicSection[] = [];
    let currentTitle: string | null = null;
    let currentContent: string[] = [];

    for (const line of lines) {
      const matchedTitle = this.matchSectionHeader(line);
      if (matchedTitle) {
        // Save the previous section if any
        if (currentTitle) {
          sections.push({
            title: currentTitle,
            content: currentContent.join('\n').trim()
          });
        }
        currentTitle = matchedTitle;
        currentContent = [];
      } else if (currentTitle) {
        currentContent.push(line);
      }
    }

    // Save the last section
    if (currentTitle) {
      sections.push({
        title: currentTitle,
        content: currentContent.join('\n').trim()
      });
    }

    return sections;
  }

  /**
   * Checks if a line matches a known section header format.
   * Returns the matched section title or null.
   */
  private matchSectionHeader(line: string): string | null {
    const trimmed = line.trim();
    if (!trimmed) return null;

    for (const title of SECTION_TITLES) {
      // Match: ## Executive Summary, ### Executive Summary, # Executive Summary
      if (/^#{1,3}\s+/.test(trimmed)) {
        const headerText = trimmed.replace(/^#{1,3}\s+/, '').trim();
        if (headerText.toLowerCase() === title.toLowerCase()) {
          return title;
        }
      }

      // Match: Executive Summary: (with colon)
      if (trimmed.toLowerCase() === `${title.toLowerCase()}:` ||
          trimmed.toLowerCase() === title.toLowerCase()) {
        // Only match bare title if it's on its own line (not part of a sentence)
        if (trimmed.length <= title.length + 1) {
          return title;
        }
      }

      // Match: **Executive Summary** or **Executive Summary**:
      const boldPattern = new RegExp(`^\\*\\*${this.escapeRegex(title)}\\*\\*:?\\s*$`, 'i');
      if (boldPattern.test(trimmed)) {
        return title;
      }
    }

    return null;
  }

  private escapeRegex(str: string): string {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  trackByIndex(index: number): number {
    return index;
  }
}
