import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applicationPageUrl,
  applicationReceiptEvidence,
  observeApplicationPage,
  receiptMatchesPosting,
} from './applicationCapture';

describe('applicationReceiptEvidence', () => {
  let prevDocLocation: PropertyDescriptor | undefined;
  let prevWinLocation: PropertyDescriptor | undefined;
  let prevHref = 'http://localhost:3000/';

  beforeEach(() => {
    document.body.innerHTML = '';
    prevHref = document.location?.href ?? 'http://localhost:3000/';
    prevDocLocation = Object.getOwnPropertyDescriptor(document, 'location');
    prevWinLocation = Object.getOwnPropertyDescriptor(window, 'location');
    vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([
      { width: 100, height: 20 },
    ] as unknown as DOMRectList);
  });

  afterEach(() => {
    if (prevDocLocation) Object.defineProperty(document, 'location', prevDocLocation);
    else delete (document as { location?: unknown }).location;
    if (prevWinLocation) Object.defineProperty(window, 'location', prevWinLocation);
    else delete (window as { location?: unknown }).location;
    if (document.location?.href !== prevHref && typeof history?.replaceState === 'function') {
      try {
        history.replaceState(null, '', prevHref);
      } catch {
        // ignore cross-origin restore failure in teardown
      }
    }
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

  it('detects open Shadow DOM confirmations, multilingual banners, and overlay alerts inside outer forms', () => {
    const host = document.createElement('div');
    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = `<h2>Your application has been submitted!</h2>`;
    document.body.appendChild(host);
    expect(applicationReceiptEvidence(document)).toMatch(/application has been submitted/i);

    document.body.innerHTML = `
      <form>
        <input type="text" name="search" />
        <div role="status">Tu solicitud ha sido enviada.</div>
      </form>
    `;
    expect(applicationReceiptEvidence(document)).toMatch(/solicitud ha sido enviada/i);

    document.body.innerHTML = `<div class="toast-banner" role="alert">Votre candidature a été envoyée.</div>`;
    expect(applicationReceiptEvidence(document)).toMatch(/candidature a [ée]t[ée] envoy[ée]e/i);
  });

  it('captures inline Greenhouse confirmation paragraphs and LinkedIn Easy Apply confirmation company on job search pages', () => {
    document.body.innerHTML = `<div id="application_confirmation"><p>Thank you for applying. Your application has been received.</p></div>`;
    expect(applicationReceiptEvidence(document)).toMatch(/thank you for applying/i);

    const linkedinUrl = new URL('https://www.linkedin.com/jobs/search/?currentJobId=432109876');
    Object.defineProperty(document, 'location', {
      configurable: true,
      value: linkedinUrl,
    });
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: linkedinUrl,
    });
    document.title = 'Software Engineer | LinkedIn';
    document.body.innerHTML = `
      <main><h1>Software Engineer, Full Stack</h1></main>
      <div class="artdeco-modal" role="dialog"><h2>Your application was sent to CORA!</h2></div>
    `;
    const observed = observeApplicationPage(document);
    expect(observed.url).toBe('https://www.linkedin.com/jobs/view/432109876');
    expect(observed.companyName).toBe('CORA');
    expect(observed.evidence).toBe('Your application was sent');
    expect(observed.portalSource).toBe('LinkedIn');
    expect(observed.isJobPosting).toBe(true);
  });

  it('aligns client receiptMatchesPosting with server URL canonicalization', () => {
    const original = 'https://boards.greenhouse.io/acme/jobs/123456?gh_jid=123456';
    const receipt = {
      url: 'https://job-boards.greenhouse.io/acme/confirmation',
      jobUrl: 'https://job-boards.greenhouse.io/acme',
      evidence: 'Thank you for applying',
    };
    expect(receiptMatchesPosting(receipt, original)).toBe(true);
    expect(applicationPageUrl(original, true)).toBe('https://boards.greenhouse.io/acme/jobs/123456?gh_jid=123456');
  });
});
