/**
 * The foreign-mail rule, matching the native app: the first recipient that
 * matches one of this browser's accounts wins. Matching ignores case and
 * surrounding whitespace. Every other message is dropped.
 */
export interface AccountAddress {
  id: number;
  address: string;
}

export interface MatchedAccount {
  accountId: number;
  address: string;
  recipients: string[];
}

export function selectAccount(
  recipients: readonly string[],
  accounts: readonly AccountAddress[],
): MatchedAccount | null {
  const byAddress = new Map<string, number>();
  for (const account of accounts) {
    byAddress.set(account.address.trim().toLowerCase(), account.id);
  }

  for (const raw of recipients) {
    const key = raw.trim().toLowerCase();
    const accountId = byAddress.get(key);
    if (accountId !== undefined) {
      return { accountId, address: key, recipients: [...recipients] };
    }
  }
  return null;
}