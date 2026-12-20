// Ownership must be derived from a user returned by server-side Auth getUser,
// never from a client-supplied email or an asserted checkout account ID.
export function getVerifiedCheckoutAccountId(user: { id?: string; is_anonymous?: boolean } | null | undefined): string | null {
  if (!user || user.is_anonymous || typeof user.id !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(user.id)) return null;
  return user.id;
}
