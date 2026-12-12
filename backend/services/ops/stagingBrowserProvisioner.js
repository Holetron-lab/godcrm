import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { z } from 'zod';
import { dbGet, withTransactionAsync } from '../../database/connection.js';
import { OpsDenied, loadAgentIdentity } from './opsBroker.js';
import { BROWSER_SUITES } from './stagingBrowserContract.js';
import { browserInstallation } from './stagingBrowserChannel.js';
import { apiLogger } from '../../utils/logger.js';

const log = apiLogger.child({ module: 'staging_browser_provisioner' });
const CLEAN_ENV = { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8', HOME: '/nonexistent',
  GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
const ACCEPTANCE_PROBE = "import json,sys;sys.path.insert(0,'/opt/godcrm-staging-browser');from acceptance import accepted;accepted(json.load(sys.stdin))";
const jobIdSchema = z.number().int().positive().max(2147483647);

export const browserGrantRequestSchema = z.object({
  job_id: jobIdSchema,
  suite_ids: z.array(z.enum(Object.keys(BROWSER_SUITES))).min(1).max(5)
    .refine(ids => new Set(ids).size === ids.length),
  ttl_seconds: z.number().int().positive().max(3600).optional(),
  deadline_seconds: z.number().int().positive().max(300).optional(),
}).strict();

export async function loadBrowserGrantJob(jobId) {
  const parsed = jobIdSchema.safeParse(jobId);
  if (!parsed.success) throw new OpsDenied('invalid_job_id', 400);
  const job = await dbGet(`SELECT j.id, j.agent_row_id, j.status, j.worker_pid, c.space_id
    FROM agent_jobs j JOIN conversations c ON c.id = j.conversation_id WHERE j.id = ?`, [parsed.data]);
  if (!job) throw new OpsDenied('job_not_found', 404);
  return job;
}

const CANONICAL_REPO = '/root/production/business-crm';
const LIVE_CHAT_CWD = '/srv/godcrm/live';

function requireRunningJob(job) {
  if (job.status !== 'running' && job.status !== 'processing') throw new OpsDenied('job_inactive', 409);
  if (job.space_id !== 11) throw new OpsDenied('space_denied', 403);
}

function resolveJobRepo(job) {
  try {
    if (!Number.isInteger(job.worker_pid) || job.worker_pid <= 0) throw new Error('worker');
    const cwd = fs.realpathSync(`/proc/${job.worker_pid}/cwd`);
    const repo = cwd === LIVE_CHAT_CWD ? CANONICAL_REPO : cwd;
    if (repo !== CANONICAL_REPO && !/^\/root\/wt-[A-Za-z0-9._-]+$/.test(repo)) throw new Error('repo');
    const git = (...args) => execFileSync('/usr/bin/git', ['-C', repo, ...args], {
      env: CLEAN_ENV, encoding: 'utf8', timeout: 5000, maxBuffer: 65536,
    }).trim();
    const top = git('rev-parse', '--show-toplevel');
    const candidateSha = git('rev-parse', 'HEAD');
    const dirty = git('status', '--porcelain=v1', '--untracked-files=no', '--', '.', ':(exclude).mcp.json');
    if (top !== repo || !/^[a-f0-9]{40}$/.test(candidateSha) || dirty) throw new Error('git');
    return { repo, candidateSha };
  } catch {
    throw new OpsDenied('repo_invalid', 409);
  }
}

function requireInstalledAcceptance(candidateSha, pins) {
  try {
    execFileSync('/usr/bin/python3', ['-I', '-B', '-c', ACCEPTANCE_PROBE], {
      input: JSON.stringify({ op: 'provision', candidate_sha: candidateSha, pins }),
      env: CLEAN_ENV, timeout: 5000, maxBuffer: 4096, stdio: ['pipe', 'pipe', 'pipe'],
    });
  } catch {
    throw new OpsDenied('acceptance_denied', 409);
  }
}

export async function provisionBrowserGrant({ actorUserId, request }) {
  const parsed = browserGrantRequestSchema.safeParse(request);
  if (!parsed.success || !Number.isInteger(actorUserId) || actorUserId <= 0) {
    throw new OpsDenied('invalid_request', 400);
  }
  const input = parsed.data;
  const job = await loadBrowserGrantJob(input.job_id);
  requireRunningJob(job);
  const identity = await loadAgentIdentity(job.agent_row_id);
  if (!identity) throw new OpsDenied('agent_not_found', 404);
  if (identity.status !== 'active') throw new OpsDenied('agent_inactive', 409);
  if (identity.slug !== 'sysadmin') throw new OpsDenied('role_denied', 403);
  const resolved = resolveJobRepo(job);
  const { pins } = browserInstallation();
  requireInstalledAcceptance(resolved.candidateSha, pins);

  const row = await withTransactionAsync(async trx => {
    const fresh = await trx.get(`SELECT j.id, j.agent_row_id, j.status, j.worker_pid, c.space_id
      FROM agent_jobs j JOIN conversations c ON c.id = j.conversation_id WHERE j.id = ? FOR UPDATE OF j`, [job.id]);
    if (!fresh) throw new OpsDenied('job_not_found', 404);
    requireRunningJob(fresh);
    if (fresh.agent_row_id !== job.agent_row_id || fresh.worker_pid !== job.worker_pid) {
      throw new OpsDenied('job_changed', 409);
    }
    const current = resolveJobRepo(fresh);
    if (current.repo !== resolved.repo || current.candidateSha !== resolved.candidateSha) {
      throw new OpsDenied('candidate_changed', 409);
    }
    await trx.run(`UPDATE ops_browser_grants SET revoked_at = now()
      WHERE job_id = ? AND agent_id = ? AND space_id = ? AND revoked_at IS NULL`,
    [String(job.id), job.agent_row_id, job.space_id]);
    return trx.get(`INSERT INTO ops_browser_grants
      (job_id, agent_id, space_id, role, repo, candidate_sha, suite_ids, pins, issued_by, deadline_seconds, expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?::jsonb, ?::jsonb, ?, ?, now() + make_interval(secs => ?)) RETURNING *`,
    [String(job.id), job.agent_row_id, job.space_id, identity.slug, resolved.repo, resolved.candidateSha,
      JSON.stringify(input.suite_ids), JSON.stringify(pins), actorUserId, input.deadline_seconds ?? 180,
      input.ttl_seconds ?? 3600]);
  });
  log.info({ grant_id: row.id, job_id: job.id, agent_id: job.agent_row_id, actor: actorUserId }, 'browser grant provisioned');
  return row;
}

export async function revokeBrowserGrant(id) {
  const parsed = jobIdSchema.safeParse(id);
  if (!parsed.success) throw new OpsDenied('invalid_grant_id', 400);
  return dbGet(`UPDATE ops_browser_grants SET revoked_at = now()
    WHERE id = ? AND revoked_at IS NULL RETURNING *`, [parsed.data]);
}
