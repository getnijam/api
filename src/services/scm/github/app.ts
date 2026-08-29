import { App, type Octokit } from 'octokit';
import { HttpError } from '../../../lib/errors.js';

/**
 * GitHub App config + auth via the official Octokit SDK. The `App` signs the app
 * JWT and mints/caches per-installation access tokens for us, we just ask it for
 * an installation-scoped Octokit. Lazy + env-gated like `getSlackConfig()`: unset
 * env = 503 GITHUB_NOT_CONFIGURED, feature fully inert.
 */
export interface GitHubConfig {
  appId: string;
  privateKey: string;
  slug: string;
}

/** Allow the PEM to be provided with literal `\n` escapes (common in env stores). */
function normalizePem(raw: string): string {
  return raw.includes('\\n') ? raw.replace(/\\n/g, '\n') : raw;
}

export function getGitHubConfig(): GitHubConfig {
  const appId = process.env.GITHUB_APP_ID;
  const privateKey = process.env.GITHUB_APP_PRIVATE_KEY;
  const slug = process.env.GITHUB_APP_SLUG;
  if (!appId || !privateKey || !slug) throw new HttpError(503, 'GITHUB_NOT_CONFIGURED');
  return { appId, privateKey: normalizePem(privateKey), slug };
}

/** Cheap boolean check for status surfaces (never throws). */
export function githubConfigured(): boolean {
  return Boolean(
    process.env.GITHUB_APP_ID && process.env.GITHUB_APP_PRIVATE_KEY && process.env.GITHUB_APP_SLUG,
  );
}

// Memoized App, keyed by appId so a config change (rotation/tests) rebuilds it.
let cached: { appId: string; app: App } | null = null;
function getApp(): App {
  const { appId, privateKey } = getGitHubConfig();
  if (cached && cached.appId === appId) return cached.app;
  const app = new App({ appId, privateKey });
  cached = { appId, app };
  return app;
}

/**
 * An Octokit authenticated for a specific installation. Octokit handles the app
 * JWT → installation-token exchange and caches the token until it expires.
 */
export async function getInstallationOctokit(installationId: string): Promise<Octokit> {
  return getApp().getInstallationOctokit(Number(installationId));
}

/** Read an installation's account identity (login + type) using the app JWT. */
export async function fetchInstallation(
  installationId: string,
): Promise<{ accountLogin: string; accountType: 'Organization' | 'User' }> {
  const { data } = await getApp().octokit.rest.apps.getInstallation({
    installation_id: Number(installationId),
  });
  const account = data.account;
  return {
    accountLogin: account && 'login' in account ? account.login : 'unknown',
    accountType: account && 'type' in account && account.type === 'User' ? 'User' : 'Organization',
  };
}

/** Build the GitHub App installation URL (carries our signed `state`). */
export function buildInstallUrl(state: string): string {
  const { slug } = getGitHubConfig();
  return `https://github.com/apps/${slug}/installations/new?state=${encodeURIComponent(state)}`;
}
