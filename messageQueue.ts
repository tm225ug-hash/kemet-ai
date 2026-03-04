// In-memory queue for processing WhatsApp messages asynchronously
// This ensures the webhook can respond with 200 OK immediately to Meta, preventing timeouts and bans.
// For a multi-server production environment, replace this with a Redis-based queue like BullMQ.

type AsyncFunction = () => Promise<void>;

const queue: { id: string; task: AsyncFunction }[] = [];
let isProcessing = false;

export function enqueueMessage(id: string, task: AsyncFunction) {
    queue.push({ id, task });
    console.log(`[Queue] Task added: ${id}. Queue length: ${queue.length}`);
    processQueue();
}

async function processQueue() {
    if (isProcessing) return;
    isProcessing = true;

    while (queue.length > 0) {
        const item = queue.shift();
        if (item) {
            try {
                console.log(`[Queue] Processing task: ${item.id}`);
                await item.task();
                console.log(`[Queue] Completed task: ${item.id}`);
            } catch (error: any) {
                console.error(`[Queue] Task failed: ${item.id}`, error.message);
            }
        }
    }

    isProcessing = false;
}
