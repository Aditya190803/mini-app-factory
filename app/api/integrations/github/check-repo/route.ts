import { z } from 'zod';
import { stackServerApp } from '@/stack/server';
import { getIntegrationTokens } from '@/lib/integrations';
import { GitHubApiError, githubRequest } from '@/lib/github';
import { apiError } from '@/lib/api-route';

const ownerSchema = z.string().trim().min(1).max(39).regex(/^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9]))*$/);
const querySchema = z.object({
  name: z.string().trim().min(1).max(100).regex(/^[A-Za-z0-9._-]+$/),
  owner: ownerSchema.optional(),
});

export async function GET(req: Request) {
  const user = await stackServerApp.getUser();
  if (!user) return apiError(401, 'Unauthorized', 'UNAUTHORIZED');

  const url = new URL(req.url);
  const parsed = querySchema.safeParse({
    name: url.searchParams.get('name') ?? '',
    owner: url.searchParams.get('owner') || undefined,
  });
  if (!parsed.success) return apiError(400, 'Invalid repository name', 'INVALID_REQUEST');

  const integrations = await getIntegrationTokens();
  if (!integrations?.githubAccessToken) return apiError(400, 'GitHub connection required', 'GITHUB_NOT_CONNECTED');
  const token = integrations.githubAccessToken;

  try {
    let owner = parsed.data.owner;
    if (!owner) {
      const viewer = await githubRequest('/user', token, undefined, z.object({ login: ownerSchema }).passthrough());
      owner = viewer.login;
    }
    const repoPath = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(parsed.data.name)}`;
    try {
      await githubRequest(repoPath, token, undefined, z.object({ id: z.number() }).passthrough());
      return Response.json({ available: false, owner });
    } catch (error) {
      if (error instanceof GitHubApiError && error.status === 404) return Response.json({ available: true, owner });
      throw error;
    }
  } catch (error) {
    if (error instanceof GitHubApiError) return apiError(502, 'GitHub API error', 'UPSTREAM_UNAVAILABLE');
    throw error;
  }
}
