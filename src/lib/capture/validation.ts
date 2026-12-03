import { applicationConfirmationPath, applicationUrlKey } from '../jobs/application-state';

const confirmationHeading =
  /^(?:(?:thank(?: you|s)) for (?:applying|your application|submitting your application|your interest(?: in (?:our company|[\w\s]+))?)|(?:your )?(?:job )?(?:applications?|submissions?) (?:has been |have been |was |is |were )?(?:(?:successfully )?(?:submitted|received|sent|confirmed)|successful)|(?:(?:you (?:have )?|you've )?successfully submitted|(?:you (?:have )?|you've )submitted) (?:your |the )?(?:job )?(?:applications?|submissions?)|submissions? (?:received|confirmed|successful)|(?:we(?: have|'ve)?) (?:successfully )?received (?:your |the )?(?:job )?(?:applications?|submissions?)|(?:you(?: have|'ve) )?successfully applied|(?:you (?:have )?|you've )?applied successfully|(?:a\s+sua\s+)?candidatura\s+(?:foi|est[áa])\s+(?:enviada|submetida|recebida)|(?:tu\s+)?solicitud\s+(?:fue|ha\s+sido)\s+(?:enviada|recibida|registrada)|(?:votre\s+)?candidature\s+a\s+[ée]t[ée]\s+(?:envoy[ée]e|re[çc]ue|soumise)|(?:ihre\s+)?bewerbung\s+wurde\s+(?:gesendet|verschickt|eingereicht|erhalten))(?=$|[.!,:]|\s+(?:to|for|at|with|and|by|on|in|we|successfully)\b)/i;
const receiptPhrase =
  /\b(?:(?:we(?: have|'ve)?) (?:successfully )?received (?:your |the )?(?:job )?(?:applications?|submissions?)|(?:your )?(?:job )?(?:applications?|submissions?) (?:has been|have been|was|is) (?:successfully )?(?:received|submitted|sent|confirmed)|(?:you(?: have|'ve) )?successfully (?:applied|submitted your (?:job )?application)|thank(?: you|s) for (?:applying|your application|submitting your application|your interest(?: in (?:our company|[\w\s]+))?)|(?:a\s+sua\s+)?candidatura\s+(?:foi|est[áa])\s+(?:enviada|submetida|recebida)|(?:tu\s+)?solicitud\s+(?:fue|ha\s+sido)\s+(?:enviada|recibida|registrada)|(?:votre\s+)?candidature\s+a\s+[ée]t[ée]\s+(?:envoy[ée]e|re[çc]ue|soumise)|(?:ihre\s+)?bewerbung\s+wurde\s+(?:gesendet|verschickt|eingereicht|erhalten))\b/i;
const uncertainReceiptText =
  /\b(?:if|once|after|when|before|until|unless)\b.{0,50}\b(?:application|submit(?:ted)?|receiv(?:e|ed))\b|\b(?:not (?:been )?(?:submitted|received|sent)|unable to submit|submission failed|not successful)\b/i;
const pathEvidencePrefix = 'URL confirmation path: ';

export function matchApplicationReceiptText(rawText: string): string | undefined {
  const normalized = rawText.replace(/\s+/g, ' ').trim();
  if (!normalized || uncertainReceiptText.test(normalized)) return undefined;
  const cleaned = normalized.replace(/^[^\p{L}\p{N}]+/u, '').trim();
  const headingMatch = cleaned.match(confirmationHeading);
  if (headingMatch?.[0]) return headingMatch[0];
  const phraseMatch = cleaned.match(receiptPhrase);
  return phraseMatch?.[0] || undefined;
}

function receiptPostingMatches(receipt: URL, posting: URL) {
  const pathId = posting.pathname.split('/').at(-1);
  return [...receipt.searchParams].every(([name, value]) => {
    const expected = posting.searchParams.getAll(name);
    return expected.length
      ? expected.every((id) => id === value)
      : !['for', 'token'].includes(name) && pathId === value && /\d/.test(value);
  });
}

function withoutRedundantPostingIds(key: string) {
  const url = new URL(key);
  if (!url.search || url.hash) return key;
  const postingId = url.pathname.split('/').at(-1);
  if (!postingId || !/^[\w-]*\d[\w-]*$/.test(postingId)) return key;
  const params = url.searchParams;
  for (const name of new Set(params.keys())) {
    if (name !== 'for' && name !== 'token' && params.getAll(name).every((id) => id === postingId))
      params.delete(name);
  }
  return url.origin + url.pathname + url.search;
}

export function allowedCaptureUrl(
  observed: string,
  application: string,
  status?: string,
  evidence = ''
) {
  try {
    const current = new URL(observed),
      expected = new URL(application);
    if (
      current.protocol !== 'https:' ||
      expected.protocol !== 'https:' ||
      current.username ||
      current.password
    )
      return false;
    if (
      evidence.startsWith(pathEvidencePrefix) &&
      evidence.slice(pathEvidencePrefix.length) !== current.pathname.toLowerCase()
    )
      return false;
    const observedKey = applicationUrlKey(observed),
      expectedKey = applicationUrlKey(application);
    if (!observedKey || !expectedKey) return false;
    if (withoutRedundantPostingIds(observedKey) === withoutRedundantPostingIds(expectedKey))
      return true;

    // Some ATSs show a shared receipt on the same site and omit the posting ID.
    // Require a success message there, and keep any board prefix tied to the launch URL.
    if (
      new URL(observedKey).origin !== new URL(expectedKey).origin ||
      new URL(expectedKey).hash ||
      new URL(observedKey).hash ||
      !['confirmed', 'submitted'].includes(status || '') ||
      !matchApplicationReceiptText(evidence) ||
      !applicationConfirmationPath.test(current.pathname) ||
      !receiptPostingMatches(new URL(observedKey), new URL(expectedKey))
    )
      return false;
    const receiptPrefix = current.pathname.replace(applicationConfirmationPath, '');
    const postingPath = new URL(expectedKey).pathname;
    return !receiptPrefix || postingPath.startsWith(receiptPrefix + '/');
  } catch {
    return false;
  }
}

export function validateObservation(status: string, evidence: string) {
  if (status === 'started') return false;
  if (status === 'submitted' || status === 'confirmed') {
    const text = evidence.replace(/\s+/g, ' ').trim();
    if (uncertainReceiptText.test(text)) return false;
    if (matchApplicationReceiptText(text)) return true;
    if (
      text.startsWith(pathEvidencePrefix) &&
      applicationConfirmationPath.test(text.slice(pathEvidencePrefix.length))
    )
      return true;
    return false;
  }
  if (status === 'failed')
    return /required|invalid|unable to submit|submission failed|error/i.test(evidence);
  return ['in_progress', 'submit_attempted'].includes(status);
}
