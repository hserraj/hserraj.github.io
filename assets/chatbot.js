
(() => {
  "use strict";

  const API =
    "https://portfolio-assistant.hserraj75.workers.dev/chat";

  const PORTFOLIO_ORIGIN =
    "https://hserraj.github.io";

  const form = document.getElementById("portfolio-chat-form");

  if (!form) return;

  const input = document.getElementById("chat-question");
  const send = document.getElementById("chat-send");
  const log = document.getElementById("chat-log");
  const status = document.getElementById("chat-status");

  const suggestions = [
    ...document.querySelectorAll(".chat-suggestions button")
  ];

  let busy = false;


  // ==========================================
  // SECURE MARKDOWN RENDERING
  // ==========================================

  function renderMarkdown(element, content) {

    if (window.marked && window.DOMPurify) {

      try {

        element.innerHTML = window.DOMPurify.sanitize(
          window.marked.parse(content),
          {
            USE_PROFILES: { html: true },

            FORBID_TAGS: [
              "img",
              "form",
              "iframe",
              "style",
              "script",
              "input",
              "button",
              "object",
              "embed"
            ],

            FORBID_ATTR: ["style"]
          }
        );

      } catch {
        element.textContent = content;
      }

    } else {

      // Fallback if Markdown libraries are unavailable
      element.textContent = content;
    }
  }


  // ==========================================
  // DISPLAY CHAT MESSAGES
  // ==========================================

  function appendMessage(label, content, user = false) {

    const article = document.createElement("article");

    article.className =
      "chat-message" + (user ? " user" : "");

    const heading = document.createElement("strong");
    heading.textContent = label;

    const body = document.createElement("div");

    if (user) {

      // User messages are always plain text
      body.textContent = content;

    } else {

      body.className = "chat-answer";

      renderMarkdown(body, content);
    }

    article.append(heading, body);
    log.append(article);

    // Keep only the latest 12 messages
    while (log.children.length > 12) {
      log.firstElementChild.remove();
    }

    log.scrollTop = log.scrollHeight;

    return article;
  }


  // ==========================================
  // EXTRACT CITATIONS FROM THE ANSWER
  // ==========================================

  function extractCitedIds(answer) {

    if (typeof answer !== "string") {
      return new Set();
    }

    return new Set(
      [...answer.matchAll(
        /\[(\d+(?:\s*,\s*\d+)*)\]/g
      )]
        .flatMap(match => match[1].split(","))
        .map(value => Number(value.trim()))
    );
  }


  // ==========================================
  // DISPLAY ONLY CITED RAG SOURCES
  // ==========================================

  function appendSources(article, sources, answer) {

    if (!Array.isArray(sources) || !sources.length) {
      return;
    }

    const citedIds = extractCitedIds(answer);

    if (!citedIds.size) {
      return;
    }

    const citedSources = sources.filter(
      source =>
        source &&
        citedIds.has(source.id)
    );

    if (!citedSources.length) {
      return;
    }

    const sourceBox = document.createElement("div");
    sourceBox.className = "chat-sources";

    const label = document.createElement("strong");
    label.textContent = "Sources";

    sourceBox.append(label);

    const seenUrls = new Set();

    for (const source of citedSources) {

      if (!source || typeof source.url !== "string") {
        continue;
      }

      let url;

      try {
        url = new URL(source.url);
      } catch {
        continue;
      }

      // Only allow links to the portfolio
      if (url.origin !== PORTFOLIO_ORIGIN) {
        continue;
      }

      // Avoid duplicate source links
      if (seenUrls.has(url.href)) {
        continue;
      }

      seenUrls.add(url.href);

      const link = document.createElement("a");

      link.href = url.href;

      const title =
        typeof source.title === "string"
          ? source.title
          : "Portfolio";

      const sourceId =
        Number.isInteger(source.id)
          ? `[${source.id}] `
          : "";

      link.textContent = `${sourceId}${title}`;

      link.target = "_blank";
      link.rel = "noopener noreferrer";

      sourceBox.append(link);
    }

    // Only display the section if valid links exist
    if (seenUrls.size > 0) {

      article.append(sourceBox);

      log.scrollTop = log.scrollHeight;
    }
  }


  // ==========================================
  // READ SERVER-SENT EVENTS (SSE)
  // ==========================================

  async function readStream(response, onDelta) {

    const reader = response.body.getReader();
    const decoder = new TextDecoder();

    let buffer = "";
    let answer = "";
    let finishReason = null;
    let completed = false;


    // Process a single SSE event
    function processEvent(event) {

      const data = event
        .split(/\r?\n/)
        .filter(line => line.startsWith("data:"))
        .map(line => line.slice(5).trimStart())
        .join("\n");

      if (!data) return;


      // End-of-stream marker
      if (data.trim() === "[DONE]") {

        completed = true;

        return;
      }


      // Parse the streamed JSON chunk
      const chunk = JSON.parse(data);

      if (chunk.error) {

        throw new Error("Model streaming failed.");
      }

      const choice = chunk.choices?.[0];


      // Support OpenAI-compatible and Workers AI formats
      const delta =
        choice?.delta?.content ??
        chunk.response ??
        "";


      // Capture generation finish reason
      if (choice?.finish_reason) {

        finishReason = choice.finish_reason;
      }


      // Accumulate generated text
      if (typeof delta === "string" && delta) {

        answer += delta;

        onDelta(answer);
      }
    }


    try {

      while (!completed) {

        const { done, value } = await reader.read();

        buffer += done
          ? decoder.decode()
          : decoder.decode(value, { stream: true });

        let separator;


        // Process complete SSE events
        while (
          !completed &&
          (separator = buffer.match(/\r?\n\r?\n/))
        ) {

          const event = buffer.slice(
            0,
            separator.index
          );

          buffer = buffer.slice(
            separator.index + separator[0].length
          );

          processEvent(event);
        }


        // Process remaining buffered data
        if (done) {

          if (buffer.trim() && !completed) {

            processEvent(buffer);
          }

          break;
        }
      }


      // Detect interrupted streams
      if (!completed && !finishReason) {

        throw new Error(
          "The response stream was interrupted."
        );
      }

      return {
        answer,
        finishReason
      };

    } finally {

      await reader.cancel().catch(() => {});

      reader.releaseLock();
    }
  }


  // ==========================================
  // SUBMIT QUESTION TO STREAMING RAG API
  // ==========================================

  async function submit(event) {

    event.preventDefault();

    const question = input.value.trim();

    if (busy || !question || question.length > 2000) {

      return;
    }


    // Disable controls during generation
    busy = true;
    send.disabled = true;
    input.readOnly = true;

    suggestions.forEach(button => {

      button.disabled = true;
    });

    let timer;
    let assistantMessage = null;


    try {

      status.textContent = "Generating an answer…";

      const controller = new AbortController();


      // Maximum request duration: 90 seconds
      timer = setTimeout(
        () => controller.abort(),
        90000
      );


      // ======================================
      // CALL STREAMING CLOUDFLARE WORKER API
      // ======================================

      const response = await fetch(API, {

        method: "POST",

        headers: {
          "Content-Type": "application/json",
          "Accept": "text/event-stream"
        },

        body: JSON.stringify({
          question,
          stream: true
        }),

        signal: controller.signal,

        credentials: "omit"
      });


      // ======================================
      // HANDLE RATE LIMITING
      // ======================================

      if (response.status === 429) {

        throw new Error(
          "Too many requests. Please try again in a minute."
        );
      }


      // ======================================
      // VALIDATE STREAMING RESPONSE
      // ======================================

      const contentType =
        response.headers.get("Content-Type") || "";

      if (
        !response.ok ||
        !response.body ||
        !contentType.toLowerCase().includes("text/event-stream")
      ) {

        throw new Error(
          "The assistant is temporarily unavailable. Please try again later."
        );
      }


      // ======================================
      // EXTRACT RAG SOURCES FROM HEADERS
      // ======================================

      let sources = [];

      try {

        const encodedSources =
          response.headers.get("X-RAG-Sources");

        if (encodedSources) {

          const parsedSources = JSON.parse(
            decodeURIComponent(encodedSources)
          );

          if (Array.isArray(parsedSources)) {

            sources = parsedSources;
          }
        }

      } catch {

        sources = [];
      }


      // ======================================
      // DISPLAY QUESTION IMMEDIATELY
      // ======================================

      appendMessage("You", question, true);


      // Create an empty assistant message
      assistantMessage = appendMessage(
        "AI portfolio assistant",
        ""
      );

      const answerBody =
        assistantMessage.querySelector(".chat-answer");

      let lastRender = -Infinity;


      // ======================================
      // PROGRESSIVELY DISPLAY GENERATED TEXT
      // ======================================

      const { answer, finishReason } = await readStream(

        response,

        partialAnswer => {

          const now = performance.now();


          // Limit DOM updates to once every 80 ms
          if (now - lastRender < 80) {

            return;
          }

          lastRender = now;

          status.textContent = "Generating…";


          // Render the partial Markdown answer securely
          renderMarkdown(
            answerBody,
            partialAnswer
          );

          log.scrollTop = log.scrollHeight;
        }
      );


      // ======================================
      // VALIDATE COMPLETE ANSWER
      // ======================================

      if (!answer.trim()) {

        throw new Error("Empty model response.");
      }


      // ======================================
      // RENDER FINAL MARKDOWN ANSWER
      // ======================================

      renderMarkdown(
        answerBody,
        answer.trim()
      );


      // ======================================
      // DISPLAY ONLY CITED SOURCES
      // ======================================

      appendSources(
        assistantMessage,
        sources,
        answer
      );


      // Mark the response as successfully completed
      assistantMessage = null;


      // Clear input
      input.value = "";

      log.scrollTop = log.scrollHeight;


      // Display generation-limit warning if necessary
      status.textContent =
        finishReason === "length"
          ? "Answer reached the generation limit. Try a more focused question."
          : "";


    } catch (error) {

      // Remove incomplete or empty assistant messages
      if (assistantMessage) {

        assistantMessage.remove();
      }


      // Display appropriate error message
      status.textContent =
        error.name === "AbortError"
          ? "The request timed out. Please try again."
          : error instanceof TypeError
            ? "Connection failed. Please try again."
            : error.message;


    } finally {

      clearTimeout(timer);

      busy = false;
      send.disabled = false;
      input.readOnly = false;

      suggestions.forEach(button => {

        button.disabled = false;
      });
    }
  }


  // ==========================================
  // EVENT LISTENERS
  // ==========================================

  form.addEventListener("submit", submit);


  // Submit on Enter
  input.addEventListener("keydown", event => {

    if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.isComposing
    ) {

      event.preventDefault();

      form.requestSubmit();
    }
  });


  // Suggested questions
  suggestions.forEach(button => {

    button.addEventListener("click", () => {

      input.value = button.textContent.trim();

      form.requestSubmit();
    });
  });


  // ==========================================
  // INITIALIZE CHATBOT
  // ==========================================

  send.disabled = false;

  suggestions.forEach(button => {

    button.disabled = false;
  });

})();
