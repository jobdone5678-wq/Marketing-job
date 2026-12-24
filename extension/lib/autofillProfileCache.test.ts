import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  AUTOFILL_PROFILE_CACHE_KEY,
  autofillTokenKey,
  clearAutofillCache,
  readAutofillCache,
  writeAutofillCache,
  type StoredAutofill,
} from './autofillProfileCache';
import type { AutofillProfile } from './nextkinhr';

const profile: AutofillProfile = {
  full_name: 'Ada Lovelace',
  first_name: 'Ada',
  last_name: 'Lovelace',
  email: 'ada@example.com',
  phone: '',
  location: '',
  linkedin: '',
  github: '',
  portfolio: '',
  authorized_countries: '',
  visa_sponsorship_needed: '',
  desired_salary: '',
  notice_period: '',
  willing_to_relocate: '',
  age_18_or_older: '',
};

const entry = (overrides: Partial<StoredAutofill> = {}): StoredAutofill => ({
  tokenKey: '',
  etag: '"v2"',
  body: { data: profile, meta: { candidateId: 'candidate-1', profileRevision: 2 } },
  savedAt: 1_700_000_000_000,
  revision: 2,
  ...overrides,
});

describe('autofillTokenKey', () => {
  it('is deterministic, differs between tokens, and does not contain the token', () => {
    const a = autofillTokenKey('secret-token-a');
    expect(autofillTokenKey('secret-token-a')).toBe(a);
    expect(autofillTokenKey('secret-token-b')).not.toBe(a);
    expect(a).not.toContain('secret-token-a');
  });
});

describe('autofillProfileCache in-memory fallback', () => {
  beforeEach(async () => {
    Reflect.deleteProperty(globalThis, 'chrome');
    Reflect.deleteProperty(globalThis, 'browser');
    await clearAutofillCache();
  });

  afterEach(async () => {
    await clearAutofillCache();
  });

  it('round-trips a write and read without chrome.storage.local', async () => {
    await writeAutofillCache('token-a', entry());
    const cached = await readAutofillCache('token-a');
    expect(cached).toMatchObject({
      etag: '"v2"',
      body: entry().body,
      savedAt: 1_700_000_000_000,
      revision: 2,
    });
    expect(cached?.tokenKey).toBe(autofillTokenKey('token-a'));
  });

  it('treats a different token as a miss', async () => {
    await writeAutofillCache('token-a', entry());
    await expect(readAutofillCache('token-b')).resolves.toBeNull();
  });

  it('clears the cached entry', async () => {
    await writeAutofillCache('token-a', entry());
    await clearAutofillCache();
    await expect(readAutofillCache('token-a')).resolves.toBeNull();
  });
});

describe('autofillProfileCache persistent storage', () => {
  const store = new Map<string, unknown>();
  let chromeStub: { storage: { local: { get: (key: string) => Promise<Record<string, unknown>>; set: (items: Record<string, unknown>) => Promise<void>; remove: (key: string) => Promise<void> } } };

  beforeEach(async () => {
    store.clear();
    chromeStub = {
      storage: {
        local: {
          get: async (key) => ({ [key]: store.get(key) }),
          set: async (items) => {
            for (const [key, value] of Object.entries(items)) store.set(key, value);
          },
          remove: async (key) => {
            store.delete(key);
          },
        },
      },
    };
    Reflect.set(globalThis, 'chrome', chromeStub);
    await clearAutofillCache();
  });

  afterEach(async () => {
    await clearAutofillCache();
    Reflect.deleteProperty(globalThis, 'chrome');
  });

  it('persists under one key with a token fingerprint, never the raw token', async () => {
    await writeAutofillCache('secret-token-a', entry());
    const persisted = store.get(AUTOFILL_PROFILE_CACHE_KEY) as StoredAutofill;
    expect(persisted).toBeDefined();
    expect(persisted.tokenKey).toBe(autofillTokenKey('secret-token-a'));
    expect(JSON.stringify(persisted)).not.toContain('secret-token-a');

    await expect(readAutofillCache('secret-token-a')).resolves.toMatchObject({ etag: '"v2"' });
    await expect(readAutofillCache('secret-token-b')).resolves.toBeNull();

    await clearAutofillCache();
    expect(store.has(AUTOFILL_PROFILE_CACHE_KEY)).toBe(false);
  });
});
