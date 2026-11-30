import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { diagnoseForm, renderDiagnosis } from './diagnose';

/**
 * Field-recognition diagnostic runner.
 *
 *   • Point it at one captured portal page:
 *       DIAGNOSE_FIXTURE=workday-apply.html pnpm test diagnose
 *     Drop the saved HTML in lib/fixtures/ first (see diagnose-capture.js). The
 *     report prints every extracted question, its matched profile key, any
 *     UNFILLABLE labels, and the EXCLUDED controls — including the
 *     `unsupported-widget` layer-1 gaps we're hunting.
 *
 *   • With no DIAGNOSE_FIXTURE it sweeps every *.html fixture and prints each
 *     report, and separately checks the detector on a constructed DOM so the
 *     harness itself can't silently rot.
 */

function load(name: string): Document {
  const html = readFileSync(resolve(process.cwd(), 'lib/fixtures', name), 'utf8');
  document.documentElement.innerHTML = html;
  return document;
}

const target = process.env.DIAGNOSE_FIXTURE;

if (target) {
  describe(`diagnose ${target}`, () => {
    it('prints the recognition report', () => {
      const d = diagnoseForm(load(target));
      console.log(renderDiagnosis(target, d));
      expect(d.summary.questions + d.summary.excluded).toBeGreaterThan(0);
    });
  });
} else {
  const fixtures = readdirSync(resolve(process.cwd(), 'lib/fixtures')).filter((f) => f.endsWith('.html'));

  describe('diagnose: fixture sweep', () => {
    for (const file of fixtures) {
      it(`reports ${file}`, () => {
        console.log(renderDiagnosis(file, diagnoseForm(load(file))));
      });
    }

    // The clean, fully-semantic German fixtures use native controls only, so the
    // detector must report no layer-1 widget gap on them. A non-tautological
    // guard: this fails if the superset scan starts spuriously flagging natives.
    it.each(['personio-de.html', 'softgarden-de.html'])('%s reports no unsupported-widget gap', (file) => {
      expect(diagnoseForm(load(file)).summary.unsupportedWidgets).toBe(0);
    });
  });

  // The detector's real job is to catch the controls collectFillable never
  // returns. This is a constructed DOM, not a real portal — it proves the
  // EXCLUDED/UNFILLABLE buckets actually fire, which the old "covered" check
  // could not (it was empty by construction).
  describe('diagnose: layer-1 gap detection', () => {
    function build(html: string): Document {
      document.documentElement.innerHTML = `<body><form>${html}</form></body>`;
      return document;
    }

    it('recognises a contenteditable editor (collectFillable covers EDITOR)', () => {
      // form.ts now includes contenteditable in collectFillable, so an editor is
      // extracted as a question, not a layer-1 gap. Guards against regressing
      // that support, and against the harness mislabelling a covered editor.
      const d = diagnoseForm(
        build('<label for="e">Cover letter</label><div id="e" contenteditable="true" aria-label="Cover letter"></div>'),
      );
      expect(d.excluded.some((e) => e.reason === 'unsupported-widget')).toBe(false);
      expect(d.summary.questions).toBeGreaterThanOrEqual(1);
    });

    it('flags an ARIA textbox (not contenteditable) as an unsupported-widget gap', () => {
      const d = diagnoseForm(build('<div role="textbox" aria-label="Years of experience"></div>'));
      expect(d.excluded.some((e) => e.reason === 'unsupported-widget' && /experience/i.test(e.guessLabel))).toBe(true);
    });

    it('marks a label-less control as UNFILLABLE', () => {
      // No label, placeholder, aria, name or id — extractLabel has nothing to
      // fall back to, so the question exists but cannot be addressed by label.
      const d = diagnoseForm(build('<input type="text">'));
      expect(d.fields.some((f) => f.unfillable === 'empty')).toBe(true);
    });

    it('marks two identically-labelled controls as UNFILLABLE duplicates', () => {
      const d = diagnoseForm(build('<input type="text" aria-label="Phone"><input type="text" aria-label="Phone">'));
      expect(d.fields.filter((f) => f.unfillable === 'duplicate').length).toBe(2);
    });
  });
}
