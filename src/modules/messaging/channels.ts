import type { ChannelType } from "@prisma/client";
import type { ChannelKey } from "@/modules/crm/shared";

/**
 * What the messaging module knows about Meta's two direct-message channels,
 * MESSENGER and INSTAGRAM: they arrive through the WhatsApp Cloud webhook,
 * are answered through the same Meta app and Page access token, carry a
 * page-scoped sender id instead of a phone number, and accept a free-form
 * reply only inside Meta's 24-hour messaging window. Free of server imports
 * (the Prisma import is type-only) so client components can use it.
 */
export const META_DM_CHANNELS = ["MESSENGER", "INSTAGRAM"] as const satisfies readonly ChannelType[];
export type MetaDmChannel = (typeof META_DM_CHANNELS)[number];

/** Compile-time only: fails when Prisma's ChannelType gains a value that modules/crm/shared.ts's CHANNELS does not list. */
type ListsEveryChannel<T extends ChannelKey> = T;
export type _CrmChannelsComplete = ListsEveryChannel<ChannelType>;

export const META_DM_LABELS: Record<MetaDmChannel, string> = { MESSENGER: "Messenger", INSTAGRAM: "Instagram" };

export function isMetaDmChannel(channel: string | null | undefined): channel is MetaDmChannel {
  return channel === "MESSENGER" || channel === "INSTAGRAM";
}

/** The ChannelIntegration row that carries a channel's connection: Messenger and Instagram ride on the WhatsApp (Meta app) row. */
export function integrationChannelFor(channel: ChannelType): ChannelType {
  return isMetaDmChannel(channel) ? "WHATSAPP" : channel;
}

/** What an unnamed Messenger / Instagram sender is called until the desk links or names them: the platform and the end of their id. */
export function metaDmContactName(channel: MetaDmChannel, senderId: string): string {
  const tail = senderId.slice(-4);
  return tail ? `${META_DM_LABELS[channel]} contact ${tail}` : `${META_DM_LABELS[channel]} contact`;
}

/**
 * Meta accepts a free-form Messenger or Instagram reply for this long after the
 * person's last message (the "standard messaging window"); after it, only tagged
 * messages, which the inbox does not send.
 */
export const META_DM_WINDOW_HOURS = 24;

/** True when `lastInboundAt` is missing or older than the messaging window at `now`. */
export function metaDmWindowClosed(lastInboundAt: Date | string | null | undefined, now: Date = new Date()): boolean {
  if (!lastInboundAt) return true;
  const at = typeof lastInboundAt === "string" ? new Date(lastInboundAt) : lastInboundAt;
  return now.getTime() - at.getTime() > META_DM_WINDOW_HOURS * 3_600_000;
}

/** The plain refusal shown when a reply falls outside the window. */
export function metaDmWindowClosedReason(channel: MetaDmChannel): string {
  return `${META_DM_LABELS[channel]} allows replies within ${META_DM_WINDOW_HOURS} hours of the patient's last message`;
}
