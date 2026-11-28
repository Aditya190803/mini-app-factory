export const E2E_OWNER_ID = 'user_owner';
export const E2E_EDITOR_ID = 'user_editor';

export const E2E_USERS = {
  [E2E_OWNER_ID]: { id: E2E_OWNER_ID, email: 'owner@e2e.test' },
  [E2E_EDITOR_ID]: { id: E2E_EDITOR_ID, email: 'editor@e2e.test' },
} as const;

export type E2EUserId = keyof typeof E2E_USERS;

export type E2EUserRecord = {
  id: E2EUserId;
  primaryEmail: string;
  primaryEmailVerified: true;
  getAccessToken: () => Promise<string>;
  signOut: () => Promise<void>;
};

export function isE2EUserId(value: string | null | undefined): value is E2EUserId {
  return value !== null && value !== undefined && Object.prototype.hasOwnProperty.call(E2E_USERS, value);
}

export function e2eUser(id: string | null | undefined): E2EUserRecord | null {
  if (!isE2EUserId(id)) return null;
  const record = E2E_USERS[id];
  return {
    id: record.id,
    primaryEmail: record.email,
    primaryEmailVerified: true,
    getAccessToken: () => Promise.resolve(`e2e:${record.id}`),
    signOut: () => Promise.resolve(),
  };
}

/** Token minted by {@link e2eUser}. Anonymous callers pass null. */
export function userIdFromE2eToken(token: string | null | undefined): E2EUserId | null {
  if (!token?.startsWith('e2e:')) return null;
  const id = token.slice(4);
  return isE2EUserId(id) ? id : null;
}
