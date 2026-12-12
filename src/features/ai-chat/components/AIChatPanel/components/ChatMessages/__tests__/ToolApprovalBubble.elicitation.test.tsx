import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { LanguageProvider } from '@/shared/i18n/LanguageContext';
import { apiClient } from '@/shared/utils/apiClient';
import { ToolApprovalBubble } from '../ToolApprovalBubble';

vi.mock('@/shared/utils/apiClient', () => ({ apiClient: { post: vi.fn() } }));

const elicitation = {
  message: 'Create the file Marketing Plan?',
  requestedSchema: {
    type: 'object',
    properties: {
      approval_choice: {
        title: 'Allow GOD CRM to create this file?',
        enum: ['ALLOW_ONCE', 'DENY_ONCE'],
        enumNames: ['Allow once', "Don't allow"],
      },
    },
    required: ['approval_choice'],
  },
};

function mount(googleWrite = false) {
  return render(<LanguageProvider><ToolApprovalBubble
    toolName="google_drive__create_file"
    args={{ name: 'Marketing Plan' }}
    messageId={42}
    conversationId={1}
    approvalStatus="pending"
    googleWrite={googleWrite}
    googleElicitation={googleWrite ? undefined : elicitation}
  /></LanguageProvider>);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(apiClient.post).mockResolvedValue({ data: {} });
});

describe('Google elicitation approval UI', () => {
  it('renders the server question and submits its exact allow choice', async () => {
    mount();
    expect(screen.getByText('Create the file Marketing Plan?')).toBeInTheDocument();
    expect(screen.getByText('Allow GOD CRM to create this file?')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Allow once' }));
    await waitFor(() => expect(apiClient.post).toHaveBeenCalledWith('/chat/conversations/1/tools/42/approve', {
      alwaysAllow: false,
      elicitationResponse: { action: 'accept', content: { approval_choice: 'ALLOW_ONCE' } },
    }));
  });

  it('submits DENY_ONCE as a form response, not as an implicit approval', async () => {
    mount();
    fireEvent.click(screen.getByRole('button', { name: "Don't allow" }));
    await waitFor(() => expect(apiClient.post).toHaveBeenCalledWith('/chat/conversations/1/tools/42/approve', {
      alwaysAllow: false,
      elicitationResponse: { action: 'accept', content: { approval_choice: 'DENY_ONCE' } },
    }));
  });

  it('cancels without inventing a form value', async () => {
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(apiClient.post).toHaveBeenCalledWith('/chat/conversations/1/tools/42/reject', {
      elicitationResponse: { action: 'cancel' },
    }));
  });

  it('does not offer persistent Always Allow for a local Google write', async () => {
    mount(true);
    expect(screen.queryByRole('button', { name: 'Always Allow' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Allow' }));
    await waitFor(() => expect(apiClient.post).toHaveBeenCalledWith('/chat/conversations/1/tools/42/approve', { alwaysAllow: false }));
  });
});
