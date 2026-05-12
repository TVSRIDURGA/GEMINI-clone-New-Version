let isRequestInFlight = false;
const conversationContents = [];

function fetchResults(event) {
    if (event) event.preventDefault();
    if (isRequestInFlight) return;

    const inputEl = document.getElementById("text-input");
    if (!inputEl) return;

    const chatInput = inputEl.value.trim();
    if (!chatInput) return;

    appendMessage("input-chat", chatInput);
    inputEl.value = "";
    fetchApiResponse(chatInput);
}

async function fetchApiResponse(chat) {
    isRequestInFlight = true;
    const sendBtn = document.getElementById("send-message-button");
    if (sendBtn) sendBtn.disabled = true;

    const loadingMessage = appendMessage("output-chat", "Loading Please Wait .....");

    try {
        const url = "http://localhost:3000/api/generate";
        const payload = {
            contents: [
                ...conversationContents,
                {
                    role: "user",
                    parts: [{ text: chat }],
                },
            ],
        };

        const resp = await fetch(url, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
        });

        if (!resp.ok) {
            const raw = await resp.text();
            console.error("API HTTP error", resp.status, raw);

            let detail = "";
            try {
                const parsed = JSON.parse(raw);
                detail = parsed?.detail || parsed?.error || "";
            } catch (_) {
                detail = raw;
            }

            if (resp.status === 429) {
                loadingMessage.textContent = detail
                    ? `API error 429: ${detail}`
                    : "API error 429: quota/rate limit reached. Wait 1-2 minutes and try again. If it continues, check your Google AI Studio quota/billing.";
                return;
            }

            loadingMessage.textContent = detail
                ? `API error ${resp.status}: ${detail}`
                : `API error: ${resp.status}`;
            return;
        }

        const response = await resp.json();
        const modelParts = response?.candidates?.[0]?.content?.parts || [];
        const modelText = modelParts.map((part) => part?.text || "").join("\n").trim();

        if (!modelText) {
            loadingMessage.textContent = "No response from API.";
            return;
        }

        loadingMessage.textContent = modelText;

        conversationContents.push(
            {
                role: "user",
                parts: [{ text: chat }],
            },
            {
                role: "model",
                parts: [{ text: modelText }],
            }
        );
    } catch (error) {
        const msg = error && error.message ? error.message : String(error);
        const hint = (msg === "Failed to fetch" || msg.includes("NetworkError"))
            ? "\nPossible cause: proxy not running or blocked. Start the proxy and open the page via http://localhost:3000 instead of file://."
            : "";
        loadingMessage.textContent = `Error fetching response: ${msg}${hint}`;
        console.error("Fetch error:", error);
    } finally {
        isRequestInFlight = false;
        if (sendBtn) sendBtn.disabled = false;
    }
}

function appendMessage(senderClass, chat) {
    const chatBox = document.getElementById("chat-area") || document.querySelector(".chat-area");
    if (!chatBox) return document.createElement("div");

    const msgElement = document.createElement("div");
    msgElement.className = senderClass;
    msgElement.textContent = chat;
    chatBox.appendChild(msgElement);
    chatBox.scrollTop = chatBox.scrollHeight;
    return msgElement;
}