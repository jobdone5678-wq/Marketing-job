// The web app imports pure helpers from `extension/lib/*`. Those helpers read
// WXT-prefixed build-time variables through `import.meta.env`; the extension's
// own `env.d.ts` is outside this tsconfig, so declare the same keys here.
interface ImportMetaEnv {
  readonly WXT_HIRE_ORIGIN?: string;
  readonly WXT_APPLICATION_RECEIPT_WEBHOOK?: string;
  readonly WXT_ENABLE_JOB_CATALOG?: string;
  readonly WXT_GA_MEASUREMENT_ID?: string;
  readonly WXT_GA_API_SECRET?: string;
  readonly WXT_OTEL_ENVIRONMENT?: string;
  readonly WXT_OTEL_LOGS_ENDPOINT?: string;
  readonly WXT_RELEASE?: string;
}
