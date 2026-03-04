import { GoogleGenAI } from "@google/genai";
import OpenAI from "openai";
import Anthropic from "@anthropic-ai/sdk";

// -------------------------------------------------
// Types
// -------------------------------------------------
interface KnowledgeItem {
    type: string;
    title: string;
    content: string;
    price?: number;
}

export interface ChatMessage {
    role: "user" | "assistant";
    content: string;
}

interface AIRequest {
    model: string;
    persona: string;
    knowledge: KnowledgeItem[];
    userMessage: string;
    messageHistory?: ChatMessage[];
    apiKeys?: {
        geminiKey?: string;
        openaiKey?: string;
        claudeKey?: string;
    };
}

// -------------------------------------------------
// RAG: Lightweight Keyword-based Semantic Search
// -------------------------------------------------
function filterRelevantKnowledge(knowledge: KnowledgeItem[], userMessage: string, maxItems: number = 5): KnowledgeItem[] {
    if (knowledge.length <= maxItems) return knowledge;

    const stopWords = new Set(["في", "من", "على", "هل", "ما", "كم", "بكم", "كيف", "اين", "متى", "اريد", "عايز", "لو", "سمحت", "السلام", "عليكم", "مرحبا", "ممكن", "تفاصيل", "سعر", "اسعار"]);
    const keywords = userMessage.toLowerCase().split(/\s+/).filter(w => !stopWords.has(w) && w.length > 2);

    if (keywords.length === 0) return knowledge.slice(0, maxItems);

    const scored = knowledge.map(item => {
        let score = 0;
        const searchableText = `${item.title} ${item.content}`.toLowerCase();
        for (const kw of keywords) {
            if (searchableText.includes(kw)) {
                score += 1;
                if (item.title.toLowerCase().includes(kw)) score += 2; // Extra weight for title matches
            }
        }
        return { item, score };
    });

    // Sort descending by score
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, maxItems).map(s => s.item);
}

// -------------------------------------------------
// Prompt Builder
// -------------------------------------------------
export function buildPrompt(persona: string, knowledge: KnowledgeItem[], userMessage?: string): string {
    let knowledgeContext = "";

    // Apply RAG filter if userMessage is provided
    const relevantKnowledge = userMessage ? filterRelevantKnowledge(knowledge, userMessage) : knowledge;

    if (relevantKnowledge.length > 0) {
        knowledgeContext = "\n\n--- قاعدة المعرفة (Knowledge Base) ---\n";
        relevantKnowledge.forEach((item, idx) => {
            knowledgeContext += `\n[${idx + 1}] ${item.title}`;
            if (item.type === "product" && item.price) {
                knowledgeContext += ` — السعر: ${item.price} ج.م`;
            }
            knowledgeContext += `\n${item.content}\n`;
        });
        knowledgeContext += "\n--- نهاية قاعدة المعرفة ---\n";
    }

    const systemPrompt = `${persona}${knowledgeContext}

تعليمات إضافية مهمة:
- أجب دائماً باللغة التي يتحدث بها العميل.
- استخدم المعلومات من قاعدة المعرفة أعلاه للرد بدقة.
- إذا لم تجد إجابة في قاعدة المعرفة، أخبر العميل بلطف أنك ستحول سؤاله للفريق المختص.
- كن مهنياً ولطيفاً دائماً.
- لا تذكر أنك ذكاء اصطناعي أو بوت إلا إذا سُئلت مباشرة.`;

    return systemPrompt;
}

// -------------------------------------------------
// Gemini
// -------------------------------------------------
async function callGemini(systemPrompt: string, userMessage: string, messageHistory: ChatMessage[], apiKey: string): Promise<string> {
    const ai = new GoogleGenAI({ apiKey });

    // Format history for Gemini
    const contents: any[] = [];
    for (const msg of messageHistory) {
        contents.push({
            role: msg.role === 'assistant' ? 'model' : 'user',
            parts: [{ text: msg.content }]
        });
    }
    // Add current message
    contents.push({
        role: 'user',
        parts: [{ text: userMessage }]
    });

    const response = await ai.models.generateContent({
        model: "gemini-2.0-flash",
        contents: contents,
        config: {
            systemInstruction: systemPrompt,
            maxOutputTokens: 1024,
            temperature: 0.7,
        },
    });

    return response.text || "عذراً، لم أتمكن من الرد حالياً. يرجى المحاولة مرة أخرى.";
}

// -------------------------------------------------
// OpenAI
// -------------------------------------------------
async function callOpenAI(systemPrompt: string, userMessage: string, messageHistory: ChatMessage[], apiKey: string): Promise<string> {
    const openai = new OpenAI({ apiKey });

    const messages: any[] = [
        { role: "system", content: systemPrompt }
    ];

    for (const msg of messageHistory) {
        messages.push({ role: msg.role, content: msg.content });
    }

    messages.push({ role: "user", content: userMessage });

    const completion = await openai.chat.completions.create({
        model: "gpt-4o-mini",
        messages: messages,
        max_tokens: 1024,
        temperature: 0.7,
    });

    return completion.choices[0]?.message?.content || "عذراً، لم أتمكن من الرد حالياً.";
}

// -------------------------------------------------
// Claude (Anthropic)
// -------------------------------------------------
async function callClaude(systemPrompt: string, userMessage: string, messageHistory: ChatMessage[], apiKey: string): Promise<string> {
    const anthropic = new Anthropic({ apiKey });

    const messages: any[] = [];
    for (const msg of messageHistory) {
        messages.push({ role: msg.role, content: msg.content });
    }
    messages.push({ role: "user", content: userMessage });

    const message = await anthropic.messages.create({
        model: "claude-sonnet-4-20250514",
        max_tokens: 1024,
        system: systemPrompt,
        messages: messages,
    });

    const textBlock = message.content.find((block) => block.type === "text");
    return textBlock ? textBlock.text : "عذراً، لم أتمكن من الرد حالياً.";
}

// -------------------------------------------------
// Router — picks the right AI based on model name
// -------------------------------------------------
export async function getAIResponse(req: AIRequest): Promise<string> {
    // Pass persona, knowledge, and userMessage to prompt builder for RAG filtering
    const systemPrompt = buildPrompt(req.persona, req.knowledge, req.userMessage);
    const model = req.model.toLowerCase();
    const history = req.messageHistory || [];

    try {
        if (model.startsWith("gemini")) {
            const key = req.apiKeys?.geminiKey || process.env.GEMINI_API_KEY;
            if (!key) throw new Error("Gemini API key not configured");
            return await callGemini(systemPrompt, req.userMessage, history, key);
        }

        if (model.startsWith("gpt")) {
            const key = req.apiKeys?.openaiKey;
            if (!key) throw new Error("OpenAI API key not configured");
            return await callOpenAI(systemPrompt, req.userMessage, history, key);
        }

        if (model.startsWith("claude")) {
            const key = req.apiKeys?.claudeKey;
            if (!key) throw new Error("Claude API key not configured");
            return await callClaude(systemPrompt, req.userMessage, history, key);
        }

        // Default to Gemini if model not recognized
        const key = req.apiKeys?.geminiKey || process.env.GEMINI_API_KEY;
        if (!key) throw new Error("No API key available");
        return await callGemini(systemPrompt, req.userMessage, history, key);

    } catch (error: any) {
        console.error("AI Provider Error:", error.message);
        return "عذراً، حدث خطأ أثناء معالجة رسالتك. يرجى المحاولة لاحقاً. 🙏";
    }
}
