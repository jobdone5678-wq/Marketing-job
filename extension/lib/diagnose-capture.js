/* eslint-disable no-undef -- browser console snippet, pasted into a live page; never built or imported. */
/*
 * Capture a failing portal's application page as a fixture.
 *
 * We diagnose from saved HTML, so first grab the HTML from the real portal:
 *
 *   1. Open the job application page in Chrome and get it to the step whose
 *      fields aren't being recognised (so those controls are in the DOM).
 *   2. Open DevTools → Console and paste this whole file, then press Enter.
 *      IMPORTANT: outerHTML does NOT reach into iframes. If the form is inside
 *      one (iCIMS, Taleo, some Workday), pick that frame in the console's
 *      context dropdown (top-left of the Console tab) BEFORE pasting, so you
 *      capture the frame that actually holds the fields.
 *   3. It copies the page's full HTML to your clipboard and logs the size.
 *   4. Save it into extension/lib/fixtures/ with a portal-ish name, e.g.
 *      lib/fixtures/workday-acme-step2.html
 *   5. Run the diagnostic against it:
 *        cd extension
 *        DIAGNOSE_FIXTURE=workday-acme-step2.html pnpm test diagnose
 *
 * NOTE: the HTML will contain whatever you've typed into the form. Blank the
 * fields (or use a throwaway profile) before saving — fixtures get committed.
 * This snippet reads the page only; it fills nothing and submits nothing.
 */
(async () => {
  const html = '<!doctype html>\n' + document.documentElement.outerHTML;
  try {
    await navigator.clipboard.writeText(html);
    console.log(`[diagnose-capture] copied ${html.length} chars to clipboard — paste into a .html fixture`);
  } catch {
    // Clipboard can be blocked; fall back to a console dump to copy by hand.
    console.log('[diagnose-capture] clipboard blocked; full HTML below:');
    console.log(html);
  }
})();
