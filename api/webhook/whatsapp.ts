import type { VercelRequest, VercelResponse } from '@vercel/node';

export default function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method === 'GET') {
    const verify_token = process.env.WHATSAPP_VERIFY_TOKEN || "kemet_ai_secret_token";
    const mode = req.query["hub.mode"];
    const token = req.query["hub.verify_token"];
    const challenge = req.query["hub.challenge"];
    if (mode === "subscribe" && token === verify_token) {
      return res.status(200).send(challenge);
    }
    return res.status(403).send("Forbidden");
  }
  if (req.method === 'POST') {
    return res.status(200).send("EVENT_RECEIVED");
  }
  return res.status(405).send("Method not allowed");
}
