import { gmailConfiguration } from '@/lib/email-confirmations/config';
import {
  captureErrorResponse,
  checkDb,
  requireCaptureStaff,
} from '@/lib/email-confirmations/server';

const GMAIL_COMPOSE_SCOPE = 'https://www.googleapis.com/auth/gmail.compose';

export async function GET() {
  try {
    const { client } = await requireCaptureStaff();
    const { data, error } = await client
      .from('email_connections')
      .select(
        'id,provider,mailbox_email,status,sender_domains,last_synced_at,last_error,granted_scopes',
      )
      .order('created_at', { ascending: false });
    checkDb(error);
    const setup = gmailConfiguration();
    interface EmailConnectionDbRow {
      id: string;
      provider: string;
      mailbox_email: string;
      status: string;
      sender_domains: string[];
      last_synced_at: string | null;
      last_error: string | null;
      granted_scopes?: string[] | null;
    }
    const connections = ((data || []) as EmailConnectionDbRow[]).map((row) => {
      const grantedScopes = Array.isArray(row?.granted_scopes) ? row.granted_scopes : [];
      return {
        ...row,
        granted_scopes: grantedScopes,
        has_draft_permission:
          row?.status === 'connected' && grantedScopes.includes(GMAIL_COMPOSE_SCOPE),
      };
    });
    return Response.json({
      connections,
      gmailConfigured: setup.configured,
      gmailSetup: setup,
    });
  } catch (error) {
    return captureErrorResponse(error);
  }
}
