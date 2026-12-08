-- Facebook Messenger and Instagram direct messages join the reception inbox as
-- channels of their own. Meta delivers both to the WhatsApp Cloud webhook, so
-- the connection stays on the tenant's WHATSAPP ChannelIntegration row (page
-- id, page access token and Instagram account id in its config).
-- AlterEnum (one value per statement: PostgreSQL adds enum values one at a time)
ALTER TYPE "ChannelType" ADD VALUE 'MESSENGER';
ALTER TYPE "ChannelType" ADD VALUE 'INSTAGRAM';
