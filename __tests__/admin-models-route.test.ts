import { beforeEach, describe, expect, test, vi } from 'vitest';
import { DEFAULT_AI_ADMIN_CONFIG } from '@/lib/ai-admin-config';

vi.mock('server-only', () => ({}));
vi.mock('@/stack/server', () => ({ stackServerApp: { getUser: vi.fn() } }));
vi.mock('@/lib/ai-settings-store', () => ({ getGlobalAdminModelConfig: vi.fn() }));
vi.mock('@/lib/gateway-models', () => ({ fetchGatewayModels: vi.fn() }));
vi.mock('@/lib/opencode-models', () => ({ fetchOpenCodeFreeModels: vi.fn() }));

const { stackServerApp } = await import('@/stack/server');
const { getGlobalAdminModelConfig } = await import('@/lib/ai-settings-store');
const { fetchGatewayModels } = await import('@/lib/gateway-models');
const { fetchOpenCodeFreeModels } = await import('@/lib/opencode-models');

const admin = { id: 'admin-1', primaryEmail: 'admin@example.com', primaryEmailVerified: true };

beforeEach(() => {
  vi.clearAllMocks();
  process.env.MAF_ADMIN_EMAILS = 'admin@example.com';
  (stackServerApp.getUser as ReturnType<typeof vi.fn>).mockResolvedValue(admin);
  (getGlobalAdminModelConfig as ReturnType<typeof vi.fn>).mockResolvedValue({
    ...DEFAULT_AI_ADMIN_CONFIG,
    providers: {
      gateway: {
        enabled: true,
        defaultModel: 'claude-sonnet-4-6',
        customModels: ['custom-model'],
        visibleModels: ['claude-sonnet-4-6', 'custom-model'],
      },
      opencode: DEFAULT_AI_ADMIN_CONFIG.providers.opencode,
    },
  });
  (fetchGatewayModels as ReturnType<typeof vi.fn>).mockResolvedValue([
    { id: 'claude-sonnet-4-6', name: 'Sonnet' },
    { id: 'tab_hidden', name: 'Tab' },
    { id: 'other-model', name: 'Other' },
  ]);
  (fetchOpenCodeFreeModels as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('discovery down'));
});

describe('GET /api/admin/models', () => {
  test('hides the catalog from anyone who is not a verified admin', async () => {
    const { GET } = await import('@/app/api/admin/models/route');
    (stackServerApp.getUser as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      ...admin,
      primaryEmailVerified: false,
    });
    expect((await GET(new Request('https://factory.example/api/admin/models'))).status).toBe(403);
    expect(fetchGatewayModels).not.toHaveBeenCalled();
  });

  test('lists allowed models, marks ones outside the visible list, and survives discovery failure', async () => {
    const { GET } = await import('@/app/api/admin/models/route');
    const response = await GET(new Request('https://factory.example/api/admin/models'));
    expect(response.status).toBe(200);
    const body = await response.json() as {
      providers: Array<{ providerId: string; models: Array<{ id: string; hidden: boolean }> }>;
    };
    const gateway = body.providers.find((provider) => provider.providerId === 'gateway');
    const ids = gateway?.models.map((model) => model.id) ?? [];
    expect(ids).toContain('custom-model');
    expect(ids).toContain('other-model');
    expect(ids).not.toContain('tab_hidden');
    expect(gateway?.models.find((model) => model.id === 'other-model')?.hidden).toBe(true);
    expect(gateway?.models.find((model) => model.id === 'claude-sonnet-4-6')?.hidden).toBe(false);
    const opencode = body.providers.find((provider) => provider.providerId === 'opencode');
    expect(opencode?.models.map((model) => model.id)).toEqual(['deepseek-v4-flash-free']);
  });
});
