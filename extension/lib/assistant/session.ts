/**
 * Shape of a persisted conversation reference remembered for a job posting page.
 */
export interface StoredSession {
  id: string;
  /** The page key the conversation was started on. */
  pageKey: string;
}
