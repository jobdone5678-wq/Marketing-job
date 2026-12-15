export type TaskKind =
  | 'resume_extract'
  | 'source_sync'
  | 'candidate_match'
  | 'packet_generate'
  | 'resume_tailor'
  | 'application_answers'
  | 'embed_answer_bank'
  | 'embed_experience_atom'
  | 'contact_discovery';
export interface BackgroundTask {
  id: string;
  actor_id: string;
  kind: TaskKind;
  payload: Record<string, unknown>;
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';
  attempts: number;
  lease_token: string;
  result: Record<string, unknown> | null;
  error: string | null;
}
