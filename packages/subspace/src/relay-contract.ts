import { z } from "zod";

export const RELAY_CLOSE_CODE = {
  UNAUTHORIZED: 4401,
  HOST_NOT_FOUND: 4404,
  TIMEOUT: 4408,
  HOST_OWNED_BY_OTHER: 4409,
  RATE_LIMITED: 4429,
  AUTH_UNAVAILABLE: 4503,
} as const;

export const RELAY_PATHS = {
  HOST_CONTROL: "/v1/host/control",
  HOST_DATA: "/v1/host/data",
  CLIENT_CONNECT: "/v1/client/connect",
} as const;

export const RelayHostIdSchema = z.string().regex(/^[A-Za-z0-9_-]{8,32}$/);
export const Sha256HexSchema = z.string().regex(/^[0-9a-f]{64}$/);

export const HostHelloSchema = z.object({
  type: z.literal("host_hello"),
  v: z.literal(1),
  relayHostId: RelayHostIdSchema,
  hostPublicKeyB64: z.string().min(1).max(256),
  hostName: z.string().trim().min(1).max(120),
  devices: z
    .array(
      z.object({
        grantId: z.string().min(1).max(64),
        tokenHash: Sha256HexSchema,
        clientName: z.string().trim().min(1).max(120),
      }),
    )
    .max(512)
    .optional(),
  revokedGrantIds: z.array(z.string().min(1).max(64)).max(512).optional(),
  hasMoreDevices: z.boolean().optional(),
});

export const HostChallengeSchema = z.object({
  type: z.literal("host_challenge"),
  challengeB64: z.string().min(1).max(256),
  relayEphPubB64: z.string().min(1).max(256),
  userId: z.string().min(1).max(256),
});

export const HostChallengeAckSchema = z.object({
  type: z.literal("host_challenge_ack"),
  proofB64: z.string().min(1).max(256),
});

export const HostHelloAckSchema = z.object({
  type: z.literal("host_hello_ack"),
  relayHostId: RelayHostIdSchema,
  userId: z.string().min(1).max(256),
});

export const InviteCreateSchema = z.object({
  type: z.literal("invite_create"),
  inviteId: z.string().min(1).max(64),
  ticketHash: Sha256HexSchema,
  expiresAt: z.number().int().positive(),
});

export const InviteCreatedSchema = z.object({
  type: z.literal("invite_created"),
  inviteId: z.string().min(1).max(64),
});

export const InviteRevokeSchema = z.object({
  type: z.literal("invite_revoke"),
  inviteId: z.string().min(1).max(64),
});

export const InviteRevokedSchema = z.object({
  type: z.literal("invite_revoked"),
  inviteId: z.string().min(1).max(64),
});

export const DeviceInstallSchema = z.object({
  type: z.literal("device_install"),
  grantId: z.string().min(1).max(64),
  tokenHash: Sha256HexSchema,
  clientName: z.string().trim().min(1).max(120),
});

export const DeviceInstalledSchema = z.object({
  type: z.literal("device_installed"),
  grantId: z.string().min(1).max(64),
});

export const DeviceRevokeSchema = z.object({
  type: z.literal("device_revoke"),
  grantId: z.string().min(1).max(64),
});

export const DeviceRevokedSchema = z.object({
  type: z.literal("device_revoked"),
  grantId: z.string().min(1).max(64),
});

export const HostSyncReadySchema = z.object({
  type: z.literal("host_sync_ready"),
});

export const ConnectionOpenSchema = z.object({
  type: z.literal("connection_open"),
  sessionId: z.string().min(1).max(64),
  grantId: z.string().min(1).max(64).nullable(),
});

/** Why the Relay didn't hand a push to Apple or Google, or why they refused it. */
export const PUSH_FAILURES = [
  "unconfigured",
  "unregistered",
  "rejected",
  "rate-limited",
  "failed",
] as const;

/** APNs caps a notification's whole body at 4 KiB, FCM a data message at the same. */
export const PUSH_SEALED_MAX_CHARS = 3072;

/** An APNs device token: hex, as it is a path segment of the Relay's request to Apple. */
export const APNS_DEVICE_TOKEN = /^[0-9a-f]{2,200}$/i;

export const PushSendSchema = z.object({
  type: z.literal("push_send"),
  id: z.string().min(1).max(64),
  grantId: z.string().min(1).max(64),
  platform: z.enum(["ios", "android"]),
  token: z.string().min(1).max(4096),
  environment: z.enum(["sandbox", "production"]).optional(),
  e: z.string().min(1).max(PUSH_SEALED_MAX_CHARS),
});

export const PushResultSchema = z.object({
  type: z.literal("push_result"),
  id: z.string().min(1).max(64),
  ok: z.boolean(),
  reason: z.enum(PUSH_FAILURES).optional(),
});

export const RelayHostControlInboundSchema = z.discriminatedUnion("type", [
  HostHelloSchema,
  HostChallengeAckSchema,
  InviteCreateSchema,
  InviteRevokeSchema,
  DeviceInstallSchema,
  DeviceRevokeSchema,
  HostSyncReadySchema,
  PushSendSchema,
]);

export const RelayHostControlOutboundSchema = z.discriminatedUnion("type", [
  HostChallengeSchema,
  HostHelloAckSchema,
  InviteCreatedSchema,
  InviteRevokedSchema,
  DeviceInstalledSchema,
  DeviceRevokedSchema,
  ConnectionOpenSchema,
  PushResultSchema,
]);

export const ClientAuthSchema = z.object({
  type: z.literal("client_auth"),
  v: z.literal(1),
  relayHostId: RelayHostIdSchema,
  credential: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("invite"), relayTicket: Sha256HexSchema }),
    z.object({
      kind: z.literal("device"),
      grantId: z.string().min(1).max(64),
      relayToken: Sha256HexSchema,
    }),
  ]),
});

export const RelayReadySchema = z.object({
  type: z.literal("relay_ready"),
  sessionId: z.string().min(1).max(64),
});

export const HostDataAuthSchema = z.object({
  type: z.literal("host_data_auth"),
  v: z.literal(1),
  relayHostId: RelayHostIdSchema,
  sessionId: z.string().min(1).max(64),
});

export type RelayHostControlInbound = z.infer<typeof RelayHostControlInboundSchema>;
export type RelayHostControlOutbound = z.infer<typeof RelayHostControlOutboundSchema>;
export type PushSendMessage = z.infer<typeof PushSendSchema>;
export type PushResultMessage = z.infer<typeof PushResultSchema>;
export type PushFailure = (typeof PUSH_FAILURES)[number];
export type ClientAuthMessage = z.infer<typeof ClientAuthSchema>;
export type RelayReadyMessage = z.infer<typeof RelayReadySchema>;
export type HostDataAuthMessage = z.infer<typeof HostDataAuthSchema>;
