import { beforeEach, describe, expect, it, vi } from 'vitest';
import { applicationReceiptEvidence } from './applicationCapture';

describe('applicationReceiptEvidence', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([{ width: 100, height: 20 }] as unknown as DOMRectList);
  });

  it('detects common ATS post-submit confirmation banners outside active forms', () => {
    document.body.innerHTML = `<main><h1>Thank you for your interest in Acme Corp!</h1></main>`;
    expect(applicationReceiptEvidence(document)).toMatch(/thank you for your interest/i);

    document.body.innerHTML = `<div role="status">Your application has been submitted.</div>`;
    expect(applicationReceiptEvidence(document)).toMatch(/application has been submitted/i);
  });

  it('detects in-place confirmation replacing inputs inside an empty form while ignoring active forms', () => {
    document.body.innerHTML = `
      <form>
        <input type="text" name="email" />
        <h2>Thank you for applying</h2>
      </form>
    `;
    expect(applicationReceiptEvidence(document)).toBeUndefined();

    document.body.innerHTML = `
      <form>
        <h2>Application submitted successfully</h2>
      </form>
    `;
    expect(applicationReceiptEvidence(document)).toMatch(/application submitted/i);
  });
});
