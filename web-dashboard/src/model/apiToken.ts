// Token responses expose only a masked prefix after creation.

export interface ApiTokenMetadata {
  id: string;
  displayName: string;
  maskedPrefix: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
  createdAt: string;
}
