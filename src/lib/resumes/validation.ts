import { strFromU8, unzipSync, zipSync } from 'fflate';

// Only these controlled validation messages may be shown to an uploader.
export class ResumeReadError extends Error {}
export const MAX_RESUME_BYTES = 10 * 1024 * 1024;
const MAX_DOCX_EXPANDED_BYTES = 20 * 1024 * 1024;
const MIN_SEARCHABLE_PDF_CHARS = 24;

export interface ReadResumeResult {
  text: string;
  pages: number | null;
  mime: string;
  needsOcr?: boolean;
  links?: string[];
}

export function hasPdfHeader(raw: Buffer): boolean {
  return raw.subarray(0, 1024).indexOf(Buffer.from('%PDF-')) >= 0;
}

type PdfTextToken = {
  str: string;
  x: number;
  y: number;
  width: number;
  hasEOL: boolean;
};

function assemblePdfLines(tokens: PdfTextToken[]): string {
  if (!tokens.length) return '';
  // Group tokens onto same visual line when Y coordinates sit within 3pt.
  const sorted = [...tokens].sort((a, b) => (Math.abs(b.y - a.y) > 3 ? b.y - a.y : a.x - b.x));
  const lines: PdfTextToken[][] = [];
  for (const token of sorted) {
    const prevLine = lines[lines.length - 1];
    if (prevLine && prevLine[0] && Math.abs(prevLine[0].y - token.y) <= 3) {
      prevLine.push(token);
    } else {
      lines.push([token]);
    }
  }
  return lines
    .map((line) => {
      line.sort((a, b) => a.x - b.x);
      let out = '';
      let prevRight = -Infinity;
      for (const tok of line) {
        if (out && prevRight !== -Infinity && tok.x - prevRight > 2.5) {
          out += ' ';
        }
        out += tok.str;
        prevRight = tok.x + Math.max(tok.width, tok.str.length * 3);
      }
      return out.trim();
    })
    .filter(Boolean)
    .join('\n');
}

/**
 * Extracts readable page text while handling 2-column resume layouts by separating
 * wide horizontal gutters so left-column text is not interleaved with right-column text.
 */
function formatPdfPageText(items: unknown[], pageWidth: number): string {
  const tokens: PdfTextToken[] = [];
  let hasCoords = false;
  for (const rawItem of items) {
    if (!rawItem || typeof rawItem !== 'object' || !('str' in rawItem)) continue;
    const item = rawItem as {
      str?: string;
      hasEOL?: boolean;
      width?: number;
      transform?: number[];
    };
    const str = item.str ?? '';
    if (!str.trim() && !item.hasEOL) continue;
    const tx = Array.isArray(item.transform) ? item.transform : null;
    const x = typeof tx?.[4] === 'number' && Number.isFinite(tx[4]) ? tx[4] : 0;
    const y = typeof tx?.[5] === 'number' && Number.isFinite(tx[5]) ? tx[5] : 0;
    if (tx && (x !== 0 || y !== 0)) hasCoords = true;
    tokens.push({
      str,
      x,
      y,
      width: typeof item.width === 'number' && Number.isFinite(item.width) ? item.width : 0,
      hasEOL: Boolean(item.hasEOL),
    });
  }

  if (!tokens.length) return '';
  if (!hasCoords || pageWidth <= 0) {
    return items
      .map((item) =>
        item && typeof item === 'object' && 'str' in item
          ? String((item as { str?: string }).str ?? '') + ((item as { hasEOL?: boolean }).hasEOL ? '\n' : ' ')
          : '',
      )
      .join('');
  }

  // Detect 2-column split: check whether a vertical gutter near the middle contains substantial text on both sides
  // that share overlapping vertical ranges.
  const midX = pageWidth * 0.48;
  const gutterHalf = Math.max(18, pageWidth * 0.04);
  const leftTokens = tokens.filter((t) => t.str.trim() && t.x + t.width * 0.5 < midX - gutterHalf);
  const rightTokens = tokens.filter((t) => t.str.trim() && t.x > midX + gutterHalf);

  if (leftTokens.length >= 6 && rightTokens.length >= 6) {
    const leftMinY = Math.min(...leftTokens.map((t) => t.y));
    const leftMaxY = Math.max(...leftTokens.map((t) => t.y));
    const rightMinY = Math.min(...rightTokens.map((t) => t.y));
    const rightMaxY = Math.max(...rightTokens.map((t) => t.y));
    const overlap = Math.min(leftMaxY, rightMaxY) - Math.max(leftMinY, rightMinY);
    if (overlap > 80) {
      // Split header/top-banner items spanning above both columns from the column body.
      const topY = Math.min(leftMaxY, rightMaxY) + 12;
      const headerTokens = tokens.filter((t) => t.y > topY);
      const bodyLeft = tokens.filter((t) => t.y <= topY && t.x + t.width * 0.5 < midX);
      const bodyRight = tokens.filter((t) => t.y <= topY && t.x + t.width * 0.5 >= midX);
      return [
        assemblePdfLines(headerTokens),
        assemblePdfLines(bodyLeft),
        assemblePdfLines(bodyRight),
      ]
        .filter(Boolean)
        .join('\n');
    }
  }

  return assemblePdfLines(tokens);
}

function decodeXmlText(xmlBytes: Uint8Array | undefined): string {
  if (!xmlBytes) return '';
  const xml = strFromU8(xmlBytes);
  const parts: string[] = [];
  const regex = /<w:t\b[^>]*>([\s\S]*?)<\/w:t>|<\/w:p>|<w:br\b[^>]*\/>/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(xml)) !== null) {
    if (match[1] !== undefined) {
      parts.push(
        match[1]
          .replace(/&amp;/g, '&')
          .replace(/&lt;/g, '<')
          .replace(/&gt;/g, '>')
          .replace(/&quot;/g, '"')
          .replace(/&#39;/g, "'"),
      );
    } else {
      parts.push('\n');
    }
  }
  return parts.join('').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

function extractDocxLinks(relsBytes: Uint8Array | undefined): string[] {
  if (!relsBytes) return [];
  const xml = strFromU8(relsBytes);
  const urls: string[] = [];
  const regex = /Target=["'](https?:\/\/[^"'\s<>]+|mailto:[^"'\s<>]+)["']/gi;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(xml)) !== null) {
    const raw = match[1]?.trim();
    if (raw && !urls.includes(raw)) urls.push(raw);
  }
  return urls;
}

export async function readResume(raw: Buffer, filename: string): Promise<ReadResumeResult> {
  if (raw.length > MAX_RESUME_BYTES) throw new ResumeReadError('Resume must be at most 10 MiB.');

  if (/\.pdf$/i.test(filename)) {
    if (!hasPdfHeader(raw)) {
      throw new ResumeReadError(
        'The selected file does not contain a PDF header. Choose a valid PDF file.',
      );
    }
    let document:
      | {
          numPages: number;
          getPage: (n: number) => Promise<{
            getViewport: (opts: { scale: number }) => { width: number };
            getTextContent: () => Promise<{ items: unknown[] }>;
            getAnnotations?: () => Promise<Array<{ url?: string; unsafeUrl?: string }>>;
          }>;
        }
      | undefined;
    let loadingTask: { promise: Promise<typeof document>; destroy: () => Promise<void> } | undefined;
    try {
      const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
      loadingTask = getDocument({
        data: new Uint8Array(raw),
        useWorkerFetch: false,
        disableFontFace: true,
        stopAtErrors: false,
        verbosity: 0,
      }) as unknown as typeof loadingTask;
      document = await loadingTask!.promise;
      if (!document) throw new Error('Empty PDF document');
      if (document.numPages > 20) {
        throw new ResumeReadError('Resume must contain at most 20 pages.');
      }

      const pages: string[] = [];
      const links: string[] = [];
      for (let number = 1; number <= document.numPages; number++) {
        try {
          const page = await document.getPage(number);
          const viewport = page.getViewport({ scale: 1.0 });
          const content = await page.getTextContent();
          const pageText = formatPdfPageText(content.items, viewport.width);
          pages.push(pageText);
          if (typeof page.getAnnotations === 'function') {
            const annots = await page.getAnnotations().catch(() => []);
            for (const annot of annots) {
              const url = (annot.url || annot.unsafeUrl || '').trim();
              if (/^(?:https?:\/\/|mailto:)/i.test(url) && !links.includes(url)) {
                links.push(url);
              }
            }
          }
        } catch (pageError) {
          console.warn(`[readResume] Warning extracting page ${number}:`, pageError);
          pages.push('');
        }
      }

      let text = pages.join('\n');
      const uncoveredLinks = links.filter((url) => {
        const clean = url.replace(/^mailto:/i, '');
        return clean && !text.toLowerCase().includes(clean.toLowerCase());
      });
      if (uncoveredLinks.length > 0 && text.trim().length > 0) {
        text = `${text}\n\nHyperlinks:\n${uncoveredLinks.join('\n')}`;
      }
      if (text.length > 500000) {
        throw new ResumeReadError('Resume text exceeds the processing limit.');
      }
      const nonWhitespaceChars = text.replace(/\s+/g, '').length;
      return {
        text,
        pages: document.numPages,
        mime: 'application/pdf',
        ...(nonWhitespaceChars < MIN_SEARCHABLE_PDF_CHARS ? { needsOcr: true } : {}),
        ...(links.length ? { links } : {}),
      };
    } catch (error: unknown) {
      if (error instanceof ResumeReadError) throw error;
      const message = error instanceof Error ? error.message : '';
      const name = error instanceof Error ? error.name : '';
      const isPassword = name === 'PasswordException' || /password/i.test(message);
      if (isPassword) {
        throw new ResumeReadError('Upload a valid PDF without password protection.');
      }
      console.error('[readResume] PDF parse error:', error);
      throw new ResumeReadError(
        'This PDF could not be read. Re-save or print it as a new PDF, then upload the new copy.',
      );
    } finally {
      // Cleanup must not replace a useful parser error or discard successfully extracted text.
      try {
        await loadingTask?.destroy();
      } catch {}
    }
  }

  if (/\.docx$/i.test(filename)) {
    if (raw.subarray(0, 4).toString('hex') !== '504b0304') {
      throw new ResumeReadError('Upload a valid DOCX.');
    }
    try {
      // Inspect every ZIP entry's declared size before allowing mammoth to decompress it.
      let expanded = 0;
      const entries = unzipSync(raw, {
        filter: (file) => {
          expanded += file.originalSize;
          if (expanded > MAX_DOCX_EXPANDED_BYTES) {
            throw new Error('DOCX expanded size exceeds the processing limit.');
          }
          return (
            file.name === '[Content_Types].xml' ||
            file.name === 'word/document.xml' ||
            /^word\/(?:header|footer)\d*\.xml$/i.test(file.name) ||
            file.name === 'word/_rels/document.xml.rels'
          );
        },
      });
      if (!entries['[Content_Types].xml'] || !entries['word/document.xml']) {
        throw new Error('Not a Word document.');
      }
      if (Object.values(entries).some((entry) => entry.length > MAX_DOCX_EXPANDED_BYTES)) {
        throw new Error('Expanded size limit.');
      }
      const coreDocEntries: Record<string, Uint8Array> = {
        '[Content_Types].xml': entries['[Content_Types].xml'],
        'word/document.xml': entries['word/document.xml'],
      };
      const { default: mammoth } = await import('mammoth');
      const { value: bodyText } = await mammoth.extractRawText({
        buffer: Buffer.from(zipSync(coreDocEntries)),
      });
      const headerFooterParts = Object.entries(entries)
        .filter(([name]) => /^word\/(?:header|footer)\d*\.xml$/i.test(name))
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([, bytes]) => decodeXmlText(bytes))
        .filter(Boolean);
      const links = extractDocxLinks(entries['word/_rels/document.xml.rels']);
      const segments = [...headerFooterParts, bodyText.trim()].filter(Boolean);
      let text = segments.join('\n');
      const uncoveredLinks = links.filter((url) => {
        const clean = url.replace(/^mailto:/i, '');
        return clean && !text.toLowerCase().includes(clean.toLowerCase());
      });
      if (uncoveredLinks.length > 0 && text.trim().length > 0) {
        text = `${text}\n\nHyperlinks:\n${uncoveredLinks.join('\n')}`;
      }
      if (!text.trim() || text.length > 500000) throw new Error('No readable document text.');
      return {
        text,
        pages: null,
        mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        ...(links.length ? { links } : {}),
      };
    } catch {
      throw new ResumeReadError(
        'Upload a valid DOCX with readable text and no more than 20 MiB of expanded content.',
      );
    }
  }

  throw new ResumeReadError('Upload a PDF or DOCX resume.');
}
