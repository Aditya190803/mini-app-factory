import { z } from 'zod';
import { stackServerApp } from '@/stack/server';
import { getIntegrationTokens } from '@/lib/integrations';
import { GitHubApiError, githubRequest } from '@/lib/github';
import { apiError } from '@/lib/api-route';

const orgSchema = z.array(z.object({ login: z.string() }).passthrough());

export async function GET() {
  const user = await stackServerApp.getUser();
  if (!user) return apiError(401, 'Unauthorized', 'UNAUTHORIZED');

  const integrations = await getIntegrationTokens();
  if (!integrations?.githubAccessToken) return apiError(400, 'GitHub not connected', 'GITHUB_NOT_CONNECTED');

  try {
    const orgs = await githubRequest('/user/orgs', integrations.githubAccessToken, undefined, orgSchema);
    return Response.json({ orgs: orgs.map((org) => org.login) });
  } catch (error) {
    if (error instanceof GitHubApiError) return apiError(502, 'GitHub org lookup failed', 'UPSTREAM_UNAVAILABLE');
    throw error;
  }
}
