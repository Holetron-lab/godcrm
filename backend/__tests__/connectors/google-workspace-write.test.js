// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ get: vi.fn(), decrypt: vi.fn(), remote: vi.fn(), approve: vi.fn() }));
vi.mock('../../database/connection.js', () => ({ dbGet: mocks.get }));
vi.mock('../../services/connectors/CredentialVault.js', () => ({ default: { decrypt: mocks.decrypt } }));
vi.mock('../../services/connectors/remoteMcp.js', async (original) => ({
  ...await original(), runRemoteMcp: mocks.remote,
}));

import {
  approveGoogleWorkspaceTools,
  buildGoogleWorkspaceDefinition,
  executeGoogleWorkspaceTool,
  getGoogleWorkspaceTool,
  resolveGoogleWorkspaceSettings,
} from '../../services/connectors/googleWorkspaceMcp.js';

const driveReadonly = 'https://www.googleapis.com/auth/drive.readonly';
const driveWrite = 'https://www.googleapis.com/auth/drive.file';
const publicName = 'google_drive__create_file';
const complete = { resultType: 'complete', content: [{ type: 'text', text: 'done' }] };
const challenge = {
  resultType: 'input_required',
  requestState: '{"elicitationId":"opaque","requestBinding":"bound"}',
  inputRequests: {
    approval_choice: {
      method: 'elicitation/create',
      params: {
        mode: 'form',
        message: 'Create this file?',
        requestedSchema: {
          type: 'object',
          properties: {
            approval_choice: {
              title: 'Allow this action?',
              enum: ['ALLOW_ONCE', 'DENY_ONCE'],
              enumNames: ['Allow once', "Don't allow"],
            },
          },
          required: ['approval_choice'],
        },
      },
    },
  },
};

function interactiveDefinition() {
  const definition = buildGoogleWorkspaceDefinition({ product: 'drive', source_connector_id: 56, mode: 'interactive' });
  definition.allowed_tools = [publicName];
  definition.tool_catalog = [{
    public_name: publicName,
    upstream_name: 'drive.create_file',
    description: 'Create a file',
    inputSchema: { type: 'object' },
    annotations: { readOnlyHint: false },
    definition_hash: 'sha256:current',
    approved_definition_hash: 'sha256:current',
    discovery_state: 'active',
  }];
  return definition;
}

function interactiveRow() {
  return {
    id: 7, space_id: 11, type_slug: 'google_workspace_mcp', kind: 'mcp', status: 'active',
    custom_definition: interactiveDefinition(), encrypted_payload: {},
  };
}

function approvedLocal() {
  return { decision: 'approved' };
}

function acceptedElicitation(choice = 'ALLOW_ONCE') {
  return { decision: 'approved', response: { action: 'accept', content: { approval_choice: choice } } };
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.get.mockResolvedValue({
    id: 56, space_id: 11, type_slug: 'google_agent', status: 'active',
    scopes_granted: [driveReadonly, driveWrite], encrypted_payload: { v: 1 },
    expires_at: new Date(Date.now() + 60_000),
  });
  mocks.decrypt.mockReturnValue({ access_token: 'source-token' });
  mocks.approve.mockResolvedValueOnce(approvedLocal()).mockResolvedValueOnce(acceptedElicitation());
});

describe('WP3 interactive bindings and scopes', () => {
  it('uses /mcp/v1 only for explicit interactive mode and rejects People writes', () => {
    expect(interactiveDefinition()).toMatchObject({
      product: 'drive', mode: 'interactive', url: 'https://drivemcp.googleapis.com/mcp/v1',
    });
    expect(() => buildGoogleWorkspaceDefinition({ product: 'people', source_connector_id: 56, mode: 'interactive' }))
      .toThrow(/interactive/i);
  });

  it('requires both read-only and explicitly granted write scopes', async () => {
    await expect(resolveGoogleWorkspaceSettings(interactiveRow())).resolves.toEqual({
      url: 'https://drivemcp.googleapis.com/mcp/v1', bearer_token: 'source-token',
    });
    mocks.get.mockResolvedValue({
      id: 56, space_id: 11, type_slug: 'google_agent', status: 'active', encrypted_payload: { v: 1 },
      scopes_granted: [driveReadonly], expires_at: new Date(Date.now() + 60_000),
    });
    await expect(resolveGoogleWorkspaceSettings(interactiveRow())).rejects.toMatchObject({ code: 'google_scope_missing' });
  });

  it('approves a discovered write only in interactive mode', () => {
    const definition = interactiveDefinition();
    expect(getGoogleWorkspaceTool(definition, publicName)).toMatchObject({ upstream_name: 'drive.create_file' });
    expect(() => approveGoogleWorkspaceTools({ ...definition, mode: 'readonly' }, [publicName])).toThrow('read-only');
    expect(() => approveGoogleWorkspaceTools(definition, [publicName])).not.toThrow();
  });
});

describe('WP3 fail-closed local approval and stateless elicitation', () => {
  it('denies a write without an approval handler before transport', async () => {
    await expect(executeGoogleWorkspaceTool(interactiveRow(), publicName, { name: 'A' }, { run: mocks.remote }))
      .rejects.toMatchObject({ code: 'approval_required' });
    expect(mocks.remote).not.toHaveBeenCalled();
  });

  it('denies a write when local approval infrastructure fails', async () => {
    mocks.approve.mockReset().mockRejectedValue(new Error('database unavailable'));
    await expect(executeGoogleWorkspaceTool(interactiveRow(), publicName, { name: 'A' }, {
      run: mocks.remote, requestApproval: mocks.approve,
    })).rejects.toMatchObject({ code: 'approval_infrastructure_failed' });
    expect(mocks.remote).not.toHaveBeenCalled();
  });

  it('executes a self-write once after local approval', async () => {
    mocks.remote.mockResolvedValue(complete);
    await expect(executeGoogleWorkspaceTool(interactiveRow(), publicName, { name: 'A' }, {
      run: mocks.remote, requestApproval: mocks.approve,
    })).resolves.toEqual(complete);
    expect(mocks.remote).toHaveBeenCalledTimes(1);
    expect(mocks.approve).toHaveBeenCalledWith(expect.objectContaining({ stage: 'local', toolName: publicName }));
  });

  it('continues exactly once with identical arguments and unchanged requestState', async () => {
    mocks.remote.mockResolvedValueOnce(challenge).mockResolvedValueOnce(complete);
    await expect(executeGoogleWorkspaceTool(interactiveRow(), publicName, { name: 'A' }, {
      run: mocks.remote, requestApproval: mocks.approve,
    })).resolves.toEqual(complete);
    expect(mocks.remote).toHaveBeenCalledTimes(2);
    expect(mocks.remote.mock.calls[0][1]).toMatchObject({ name: 'drive.create_file', args: { name: 'A' }, google: true });
    expect(mocks.remote.mock.calls[1][1]).toMatchObject({
      name: 'drive.create_file', args: { name: 'A' }, google: true,
      requestState: challenge.requestState,
      inputResponses: { approval_choice: acceptedElicitation().response },
    });
    expect(mocks.approve).toHaveBeenCalledWith(expect.objectContaining({
      stage: 'elicitation', elicitation: expect.objectContaining({ message: 'Create this file?' }),
    }));
  });

  it('passes DENY_ONCE once and never substitutes another write', async () => {
    mocks.approve.mockReset().mockResolvedValueOnce(approvedLocal()).mockResolvedValueOnce(acceptedElicitation('DENY_ONCE'));
    mocks.remote.mockResolvedValueOnce(challenge).mockResolvedValueOnce({
      resultType: 'complete', isError: true,
      content: [{ type: 'text', text: 'Action canceled. The user declined the confirmation request.' }],
    });
    await expect(executeGoogleWorkspaceTool(interactiveRow(), publicName, { name: 'A' }, {
      run: mocks.remote, requestApproval: mocks.approve,
    })).rejects.toMatchObject({ code: 'approval_denied' });
    expect(mocks.remote).toHaveBeenCalledTimes(2);
    expect(mocks.remote.mock.calls[1][1].inputResponses.approval_choice.content.approval_choice).toBe('DENY_ONCE');
  });

  it.each(['rejected', 'timeout'])('stops after elicitation %s without a continuation', async (decision) => {
    mocks.approve.mockReset().mockResolvedValueOnce(approvedLocal()).mockResolvedValueOnce({ decision });
    mocks.remote.mockResolvedValueOnce(challenge);
    await expect(executeGoogleWorkspaceTool(interactiveRow(), publicName, { name: 'A' }, {
      run: mocks.remote, requestApproval: mocks.approve,
    })).rejects.toMatchObject({ code: decision === 'timeout' ? 'approval_timeout' : 'approval_denied' });
    expect(mocks.remote).toHaveBeenCalledTimes(1);
  });

  it('denies a repeated challenge as ambiguous without a third call', async () => {
    mocks.remote.mockResolvedValue(challenge);
    await expect(executeGoogleWorkspaceTool(interactiveRow(), publicName, { name: 'A' }, {
      run: mocks.remote, requestApproval: mocks.approve,
    })).rejects.toMatchObject({ code: 'approval_session_ambiguous' });
    expect(mocks.remote).toHaveBeenCalledTimes(2);
  });

  it('reports an uncertain continuation without retrying it', async () => {
    mocks.remote.mockResolvedValueOnce(challenge).mockRejectedValueOnce(new Error('connection lost'));
    await expect(executeGoogleWorkspaceTool(interactiveRow(), publicName, { name: 'A' }, {
      run: mocks.remote, requestApproval: mocks.approve,
    })).rejects.toMatchObject({ code: 'google_write_outcome_uncertain' });
    expect(mocks.remote).toHaveBeenCalledTimes(2);
  });
});
