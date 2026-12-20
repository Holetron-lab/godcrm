/** Shared backend agent-presence shape for message bubbles and pinned activity. */
export interface ProcessingActiveAgent {
  agent_user_id: number | null;
  agent_name: string;
  started_at: string | null;
  agent_slug?: string | null;
  inflight_status?: 'running' | 'paused' | 'failed';
  reason?: string | null;
  resume_at?: string | null;
}
