// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  executeMarketingSync: vi.fn(),
  logAutomationExecution: vi.fn(),
  updateAutomationRunStats: vi.fn(),
}));
vi.mock('../../../database/connection.js', () => ({ dbAll: vi.fn() }));
vi.mock('../../../utils/logger.js', () => ({ apiLogger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() } }));
vi.mock('../../BriefingService.js', () => ({ generateMorningBriefing: vi.fn(), generateEveningCheckin: vi.fn() }));
vi.mock('../cron.js', () => ({ matchesCron: vi.fn() }));
vi.mock('../logging.js', () => ({
  findAutomationTablesForSpace: vi.fn(),
  logAutomationExecution: mocks.logAutomationExecution,
  updateAutomationRunStats: mocks.updateAutomationRunStats,
}));
vi.mock('../action-executors.js', () => ({
  LOG_PREFIX: '[test]',
  executeFortuneWheel: vi.fn(), executeWebhook: vi.fn(), executeCreateRow: vi.fn(),
  executeNotification: vi.fn(), executeUpdateField: vi.fn(), executeDevReport: vi.fn(),
  executeRadarPush: vi.fn(), executeRadarMyTake: vi.fn(), executeRadarIngest: vi.fn(),
}));
vi.mock('../pipeline-executors.js', () => ({
  executeAgentHealthCheck: vi.fn(), executeDoraMetrics: vi.fn(), executeFailureAlerting: vi.fn(),
}));
vi.mock('../../marketing-sync/index.js', () => ({ executeMarketingSync: mocks.executeMarketingSync }));

const { default: ScheduleTriggerService } = await import('../service.js');

describe('scheduled marketing_sync', () => {
  it('passes the scheduler space to the sync and records its result', async () => {
    mocks.executeMarketingSync.mockResolvedValue({ success: true, rows_written: 3 });
    const service = new ScheduleTriggerService();
    const schedule = {
      rowId: 101,
      spaceId: 7820,
      logsTableId: 101035,
      name: 'Metrika',
      cronExpression: '30 7 * * *',
      action_type: 'marketing_sync',
      action_config: { provider: 'yandex_metrika' },
      trigger_config: {},
      _data: { run_count: 0 },
    };
    await service.executeScheduledAutomation(schedule, new Date('2026-12-08T07:30:00.000Z'));

    expect(mocks.executeMarketingSync).toHaveBeenCalledWith(schedule.action_config, { spaceId: 7820 });
    expect(mocks.logAutomationExecution).toHaveBeenCalledWith(101035, expect.objectContaining({
      automationId: 101, status: 'success', resultData: { success: true, rows_written: 3 },
    }));
  });
});
