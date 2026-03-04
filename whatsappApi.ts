// WhatsApp Cloud API Utilities
// Handles sending messages and webhook signature verification.

import crypto from "crypto";

const WHATSAPP_API_BASE = "https://graph.facebook.com/v21.0";

/**
 * Send a text message via WhatsApp Cloud API.
 */
export async function sendWhatsAppMessage(
    phoneNumberId: string,
    accessToken: string,
    to: string,
    message: string
): Promise<boolean> {
    try {
        // WhatsApp has a 4096 char limit per message, split if needed
        const chunks = splitMessage(message, 4000);

        for (const chunk of chunks) {
            const url = `${WHATSAPP_API_BASE}/${phoneNumberId}/messages`;
            const response = await fetch(url, {
                method: "POST",
                headers: {
                    Authorization: `Bearer ${accessToken}`,
                    "Content-Type": "application/json",
                },
                body: JSON.stringify({
                    messaging_product: "whatsapp",
                    recipient_type: "individual",
                    to: to,
                    type: "text",
                    text: { body: chunk },
                }),
            });

            if (!response.ok) {
                const errorData = await response.json();
                console.error("WhatsApp API Error:", JSON.stringify(errorData, null, 2));
                return false;
            }
        }

        return true;
    } catch (error: any) {
        console.error("Failed to send WhatsApp message:", error.message);
        return false;
    }
}

/**
 * Mark a message as "read" (blue ticks) in WhatsApp.
 */
export async function markMessageAsRead(
    phoneNumberId: string,
    accessToken: string,
    messageId: string
): Promise<void> {
    try {
        const url = `${WHATSAPP_API_BASE}/${phoneNumberId}/messages`;
        await fetch(url, {
            method: "POST",
            headers: {
                Authorization: `Bearer ${accessToken}`,
                "Content-Type": "application/json",
            },
            body: JSON.stringify({
                messaging_product: "whatsapp",
                status: "read",
                message_id: messageId,
            }),
        });
    } catch (error) {
        // Non-critical, just log
        console.warn("Failed to mark message as read");
    }
}

/**
 * Verify the webhook signature from Meta to ensure authenticity.
 */
export function verifyWebhookSignature(
    rawBody: string | Buffer,
    signature: string | undefined,
    appSecret: string
): boolean {
    if (!signature) return false;

    const expectedSignature = crypto
        .createHmac("sha256", appSecret)
        .update(rawBody)
        .digest("hex");

    return `sha256=${expectedSignature}` === signature;
}

/**
 * Split a long message into smaller chunks.
 */
function splitMessage(text: string, maxLen: number): string[] {
    if (text.length <= maxLen) return [text];

    const chunks: string[] = [];
    let remaining = text;

    while (remaining.length > 0) {
        if (remaining.length <= maxLen) {
            chunks.push(remaining);
            break;
        }

        // Try to split at a newline or space
        let splitIdx = remaining.lastIndexOf("\n", maxLen);
        if (splitIdx === -1 || splitIdx < maxLen / 2) {
            splitIdx = remaining.lastIndexOf(" ", maxLen);
        }
        if (splitIdx === -1 || splitIdx < maxLen / 2) {
            splitIdx = maxLen;
        }

        chunks.push(remaining.substring(0, splitIdx));
        remaining = remaining.substring(splitIdx).trimStart();
    }

    return chunks;
}
