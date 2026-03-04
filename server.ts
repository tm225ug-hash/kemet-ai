import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import { createServer as createViteServer } from "vite";
import { initializeApp, cert, getApps } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { getAuth } from "firebase-admin/auth";
import { getAIResponse, buildPrompt } from "./aiProviders.js";
import { sendWhatsAppMessage, markMessageAsRead, verifyWebhookSignature } from "./whatsappApi.js";
import { encrypt, decrypt } from "./encryption.js";
import { enqueueMessage } from "./messageQueue.js";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config();

// Firebase admin initialization below

// ==========================================
// Firebase Admin Initialization
// ==========================================
let adminDb: FirebaseFirestore.Firestore;

try {
  if (getApps().length === 0) {
    // Use service account if provided, otherwise use application default credentials
    const serviceAccountPath = process.env.FIREBASE_SERVICE_ACCOUNT;
    if (serviceAccountPath) {
      const serviceAccount = require(serviceAccountPath);
      initializeApp({ credential: cert(serviceAccount) });
    } else {
      // For development, use project ID directly
      initializeApp({ projectId: "al-rwqa-algarbia" });
    }
  }
  adminDb = getFirestore();
  console.log("✅ Firebase Admin initialized successfully");
} catch (error: any) {
  console.warn("⚠️ Firebase Admin not initialized:", error.message);
  console.warn("   Backend WhatsApp features will not work until Firebase Admin is configured.");
}

// ==========================================
// Helper: Find user by Phone Number ID
// ==========================================
async function findUserByPhoneNumberId(phoneNumberId: string) {
  try {
    const usersRef = adminDb.collection("users");
    const snapshot = await usersRef
      .where("config.whatsappPhoneNumberId", "==", phoneNumberId)
      .limit(1)
      .get();

    if (snapshot.empty) {
      console.warn(`No user found for phoneNumberId: ${phoneNumberId}`);
      return null;
    }

    const userDoc = snapshot.docs[0];
    return { uid: userDoc.id, ...userDoc.data() };
  } catch (error: any) {
    console.error("Error finding user:", error.message);
    return null;
  }
}

// ==========================================
// Helper: Update Analytics for a user
// ==========================================
async function updateAnalytics(userId: string) {
  try {
    const docRef = adminDb.collection("users").doc(userId);
    const doc = await docRef.get();
    const data = doc.data();
    const currentAnalytics = data?.config?.analytics || { totalMessages: 0, totalConversations: 0 };

    await docRef.update({
      "config.analytics.totalMessages": currentAnalytics.totalMessages + 1,
      "config.analytics.totalConversations": currentAnalytics.totalConversations + 1,
      "config.analytics.lastMessageAt": new Date().toISOString(),
    });
  } catch (error) {
    console.warn("Failed to update analytics:", error);
  }
}

// ==========================================
// Helper: Get Conversation History
// ==========================================
async function getConversationHistory(userId: string, fromNumber: string, limitCount: number = 10) {
  try {
    const messagesRef = adminDb
      .collection("users").doc(userId)
      .collection("conversations").doc(fromNumber)
      .collection("messages");

    const snapshot = await messagesRef.orderBy("timestamp", "desc").limit(limitCount).get();
    if (snapshot.empty) return [];

    const messages = snapshot.docs.map(doc => {
      const data = doc.data();
      return { role: data.role as 'user' | 'assistant', content: data.content };
    });
    return messages.reverse();
  } catch (error: any) {
    console.error("Error getting history:", error.message);
    return [];
  }
}

// ==========================================
// Helper: Save Message to History
// ==========================================
async function saveMessageToHistory(userId: string, fromNumber: string, role: "user" | "assistant", content: string) {
  try {
    const convRef = adminDb.collection("users").doc(userId).collection("conversations").doc(fromNumber);
    await convRef.collection("messages").add({
      role,
      content,
      timestamp: new Date().toISOString()
    });
    await convRef.set({
      lastMessageAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    }, { merge: true });
  } catch (error: any) {
    console.error("Error saving message:", error.message);
  }
}

// ==========================================
// Start Server
// ==========================================
async function startServer() {
  const app = express();
  const PORT = Number(process.env.PORT) || 3000;

  // Security Middlewares
  app.use(helmet({
    contentSecurityPolicy: false, // Don't block our own frontend Vite serving in some cases
  }));
  app.use(cors());

  // Rate Limiting (Basic Protection)
  const apiLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutes
    max: 100, // Limit each IP to 100 requests per windowMs
    message: "Too many requests from this IP, please try again after 15 minutes",
    standardHeaders: true,
    legacyHeaders: false,
  });

  // Apply rate limiting to critical endpoints
  app.use("/api/", apiLimiter);

  // Setup JSON parser with rawBody for webhook signature verification
  app.use(express.json({
    verify: (req, _res, buf) => {
      (req as any).rawBody = buf;
    }
  }));

  // ==========================================
  // API Routes (Backend)
  // ==========================================

  // Health check
  app.get("/api/health", (_req, res) => {
    res.json({
      status: "ok",
      message: "Kemet AI Server is running! 🚀",
      version: "1.0.0",
      timestamp: new Date().toISOString(),
    });
  });

  // ------------------------------------------
  // WhatsApp Webhook - Verification (GET)
  // ------------------------------------------
  app.get("/api/webhook/whatsapp", (req, res) => {
    const verify_token = process.env.WHATSAPP_VERIFY_TOKEN || "kemet_ai_secret_token";

    const mode = req.query["hub.mode"];
    const token = req.query["hub.verify_token"];
    const challenge = req.query["hub.challenge"];

    if (mode && token) {
      if (mode === "subscribe" && token === verify_token) {
        console.log("✅ WEBHOOK_VERIFIED");
        res.status(200).send(challenge);
      } else {
        res.sendStatus(403);
      }
    } else {
      res.status(400).send("Missing parameters");
    }
  });

  // ------------------------------------------
  // WhatsApp Webhook - Receive Messages (POST)
  // ------------------------------------------
  app.post("/api/webhook/whatsapp", async (req, res) => {
    // 0. Verify Signature
    const signature = req.headers["x-hub-signature-256"] as string;
    const appSecret = process.env.META_APP_SECRET;

    if (appSecret && signature && (req as any).rawBody) {
      if (!verifyWebhookSignature((req as any).rawBody, signature, appSecret)) {
        console.error("❌ Webhook Signature Verification Failed");
        return res.status(403).send("Invalid signature");
      }
    }

    // Acknowledge immediately (Meta requires 200 within 5 seconds)
    res.sendStatus(200);

    const body = req.body;
    if (!body.object) return;

    try {
      const entry = body.entry?.[0];
      const changes = entry?.changes?.[0];
      const value = changes?.value;

      // Check if this is a message (not a status update)
      if (!value?.messages?.[0]) return;

      const phoneNumberId = value.metadata.phone_number_id;
      const message = value.messages[0];
      const from = message.from;
      const messageId = message.id;

      // Only handle text messages for now
      if (message.type !== "text") {
        console.log(`Received non-text message type: ${message.type} from ${from}`);
        return;
      }

      const msgBody = message.text.body;
      console.log(`📩 Message from ${from} → phoneNumberId ${phoneNumberId}: "${msgBody}"`);

      // Process in the background queue so Meta gets a 200 OK immediately
      enqueueMessage(messageId, async () => {
        // 1. Find the user who owns this phone number
        const userData = await findUserByPhoneNumberId(phoneNumberId);
        if (!userData) {
          console.error(`❌ No user found for phone number ID: ${phoneNumberId}`);
          return;
        }

        const config = (userData as any).config;
        if (!config) {
          console.error(`❌ User ${(userData as any).uid} has no config`);
          return;
        }

        // ---------------------------------------------------------
        // Phase 9.4 Billing & Limits Check
        // ---------------------------------------------------------
        const analytics = config.analytics || { totalMessages: 0 };
        const plan = config.plan || 'free';

        if (plan === 'free' && analytics.totalMessages >= 50) {
          console.log(`🚫 User ${(userData as any).uid} exceeded free plan limits.`);
          if (config.whatsappAccessToken) {
            await sendWhatsAppMessage(
              phoneNumberId,
              config.whatsappAccessToken,
              from,
              "عفواً، لقد استنفد المتجر باقته المجانية للردود (50 رسالة). يرجى التواصل مع الإدارة. 🙏"
            );
          }
          return; // Stop processing this message
        }

        // 2. Mark message as read (blue ticks)
        if (config.whatsappAccessToken) {
          await markMessageAsRead(phoneNumberId, config.whatsappAccessToken, messageId);
        }

        // 3. Manage Conversation Context (Memory)
        const messageHistory = await getConversationHistory((userData as any).uid, from, 10);

        // Save the incoming text message from the user
        await saveMessageToHistory((userData as any).uid, from, "user", msgBody);

        // Decrypt API keys if they exist in config
        const decryptedKeys = config.apiKeys ? {
          geminiKey: config.apiKeys.geminiKey ? decrypt(config.apiKeys.geminiKey) : undefined,
          openaiKey: config.apiKeys.openaiKey ? decrypt(config.apiKeys.openaiKey) : undefined,
          claudeKey: config.apiKeys.claudeKey ? decrypt(config.apiKeys.claudeKey) : undefined,
        } : undefined;

        // 4. Get AI response with context
        const aiResponse = await getAIResponse({
          model: config.model || "gemini-3-flash",
          persona: config.persona || "أنت مساعد ذكي ومفيد.",
          knowledge: config.knowledge || [],
          userMessage: msgBody,
          messageHistory,
          apiKeys: decryptedKeys,
        });

        console.log(`🤖 AI Response: "${aiResponse.substring(0, 100)}..."`);

        // Save the AI's response to history
        await saveMessageToHistory((userData as any).uid, from, "assistant", aiResponse);

        // 4. Send response back via WhatsApp
        if (config.whatsappAccessToken) {
          const sent = await sendWhatsAppMessage(
            phoneNumberId,
            config.whatsappAccessToken,
            from,
            aiResponse
          );

          if (sent) {
            console.log(`✅ Reply sent to ${from}`);
            // 5. Update analytics
            await updateAnalytics((userData as any).uid);
          } else {
            console.error(`❌ Failed to send reply to ${from}`);
          }
        }
      });
    } catch (error: any) {
      console.error("Webhook processing error:", error.message);
    }
  });

  // ------------------------------------------
  // Test Chat Endpoint (for frontend testing)
  // ------------------------------------------
  app.post("/api/test-chat", async (req, res) => {
    try {
      const { message, config, messageHistory } = req.body;

      if (!message || !config) {
        return res.status(400).json({ error: "Missing message or config" });
      }

      // Decrypt API keys if they exist in config
      const decryptedKeys = config.apiKeys ? {
        geminiKey: config.apiKeys.geminiKey ? decrypt(config.apiKeys.geminiKey) : undefined,
        openaiKey: config.apiKeys.openaiKey ? decrypt(config.apiKeys.openaiKey) : undefined,
        claudeKey: config.apiKeys.claudeKey ? decrypt(config.apiKeys.claudeKey) : undefined,
      } : undefined;

      const aiResponse = await getAIResponse({
        model: config.model || "gemini-3-flash",
        persona: config.persona || "أنت مساعد ذكي ومفيد.",
        knowledge: config.knowledge || [],
        userMessage: message,
        messageHistory: messageHistory || [],
        apiKeys: decryptedKeys,
      });

      res.json({ response: aiResponse });
    } catch (error: any) {
      console.error("Test chat error:", error.message);
      res.status(500).json({ error: "خطأ في معالجة الرسالة" });
    }
  });

  // ------------------------------------------
  // WhatsApp Embedded Signup - Token Exchange
  // ------------------------------------------
  app.post("/api/whatsapp/exchange-token", async (req, res) => {
    try {
      const { code, idToken } = req.body;
      if (!code || !idToken) {
        return res.status(400).json({ error: "Missing authorization code or idToken" });
      }

      // Verify user
      const decodedToken = await getAuth().verifyIdToken(idToken);
      const uid = decodedToken.uid;

      const appId = process.env.META_APP_ID;
      const appSecret = process.env.META_APP_SECRET;

      if (!appId || !appSecret) {
        return res.status(500).json({ error: "Meta App credentials not configured" });
      }

      // 1. Exchange short-lived code for long-lived token
      const tokenResponse = await fetch(
        `https://graph.facebook.com/v21.0/oauth/access_token?` +
        `client_id=${appId}&client_secret=${appSecret}&code=${code}`
      );

      const tokenData = await tokenResponse.json();

      if (tokenData.error) {
        console.error("Token exchange error:", tokenData.error);
        return res.status(400).json({ error: tokenData.error.message });
      }

      const accessToken = tokenData.access_token;
      let wabaId = "";
      let phoneNumberId = "";

      // 2. Fetch WABA ID and Phone Number ID from Meta API
      console.log("➡️ Fetching connected WhatsApp accounts...");

      const accountsUrl = `https://graph.facebook.com/v21.0/me?fields=id,name,businesses{whatsapp_business_accounts{id}}&access_token=${accessToken}`;

      try {
        const accountsResponse = await fetch(accountsUrl);
        const accountsData = await accountsResponse.json();

        if (accountsData.businesses?.data?.[0]?.whatsapp_business_accounts?.data?.[0]?.id) {
          wabaId = accountsData.businesses.data[0].whatsapp_business_accounts.data[0].id;

          // Get the Phone Numbers for this WABA
          const phonesUrl = `https://graph.facebook.com/v21.0/${wabaId}/phone_numbers?access_token=${accessToken}`;
          const phonesResponse = await fetch(phonesUrl);
          const phonesData = await phonesResponse.json();

          if (phonesData.data?.[0]?.id) {
            phoneNumberId = phonesData.data[0].id;
            console.log(`✅ Found Phone Number ID: ${phoneNumberId} for WABA: ${wabaId}`);
          }
        }
      } catch (err) {
        console.error("⚠️ Failed to automatically detect WABA/Phone ID:", err);
      }

      // 3. Save to Firestore
      const userRef = adminDb.collection("users").doc(uid);
      const updateData: any = {
        metaAccessToken: accessToken,
        "config.whatsappEnabled": true,
      };

      if (wabaId) updateData["config.wabaId"] = wabaId;
      if (phoneNumberId) updateData["config.whatsappPhoneNumberId"] = phoneNumberId;

      await userRef.set(updateData, { merge: true });

      res.status(200).json({
        success: true,
        wabaId,
        phoneNumberId,
        message: "WhatsApp connected successfully."
      });
    } catch (error: any) {
      console.error("Token exchange failed:", error.message);
      res.status(500).json({ error: "Token exchange failed" });
    }
  });

  // ------------------------------------------
  // Save Encrypted API Keys
  // ------------------------------------------
  app.post("/api/user/keys", async (req, res) => {
    try {
      const authHeader = req.headers.authorization;
      if (!authHeader?.startsWith("Bearer ")) {
        return res.status(401).json({ error: "Missing authorization token" });
      }

      const idToken = authHeader.split("Bearer ")[1];
      const decodedToken = await getAuth().verifyIdToken(idToken);
      const uid = decodedToken.uid;

      const { geminiKey, openaiKey, claudeKey } = req.body;

      // Encrypt the keys (only save if provided, otherwise undefined)
      const encryptedKeys = {
        geminiKey: geminiKey ? encrypt(geminiKey) : undefined,
        openaiKey: openaiKey ? encrypt(openaiKey) : undefined,
        claudeKey: claudeKey ? encrypt(claudeKey) : undefined,
      };

      // Remove undefined fields
      Object.keys(encryptedKeys).forEach(key =>
        (encryptedKeys as any)[key] === undefined && delete (encryptedKeys as any)[key]
      );

      // Save to Firestore
      await adminDb.collection("users").doc(uid).set({
        config: { apiKeys: encryptedKeys }
      }, { merge: true });

      res.json({ success: true, message: "Keys encrypted and saved securely." });
    } catch (error: any) {
      console.error("Error saving keys:", error.message);
      res.status(500).json({ error: "Failed to encrypt and save keys" });
    }
  });

  // ==========================================
  // Vite Middleware for Frontend (Development)
  // ==========================================
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    // Production: serve static build files
    app.use(express.static(path.resolve(__dirname, "dist")));
    app.get("*", (req, res) => {
      res.sendFile(path.resolve(__dirname, "dist", "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`
╔═══════════════════════════════════════════╗
║          🏛️  Kemet AI Server              ║
║  Running on http://localhost:${PORT}         ║
║  Status: Ready ✅                          ║
╚═══════════════════════════════════════════╝
    `);
  });
}

startServer();
