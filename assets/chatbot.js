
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

      // Render Markdown securely
      if (window.marked && window.DOMPurify) {

        try {
          body.innerHTML = window.DOMPurify.sanitize(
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
          body.textContent = content;
        }

      } else {

        // Fallback if Markdown libraries are unavailable
        body.textContent = content;
      }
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

    const citedIds = new Set(
      [...answer.matchAll(
        /\[(\d+(?:\s*,\s*\d+)*)\]/g
      )]
        .flatMap(match => match[1].split(","))
        .map(value => Number(value.trim()))
    );

    return citedIds;
  }


  // ==========================================
  // DISPLAY ONLY CITED RAG SOURCES
  // ==========================================

  function appendSources(article, sources, answer) {

    if (!Array.isArray(sources) || !sources.length) {
      return;
    }

    // Extract source IDs actually cited by the LLM
    const citedIds = extractCitedIds(answer);

    if (!citedIds.size) {
      return;
    }

    // Keep only sources referenced in the answer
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
  // SUBMIT QUESTION TO RAG API
  // ==========================================

  async function submit(event) {
    event.preventDefault();

    const question = input.value.trim();

    if (busy || !question || question.length > 2000) {
      return;
    }

    busy = true;
    send.disabled = true;
    input.readOnly = true;

    suggestions.forEach(button => {
      button.disabled = true;
    });

    let timer;

    try {

      status.textContent = "Generating an answer…";

      const controller = new AbortController();

      timer = setTimeout(
        () => controller.abort(),
        90000
      );


      // ======================================
      // CALL CLOUDFLARE WORKER API
      // ======================================

      const response = await fetch(API, {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ question }),
        signal: controller.signal,
        credentials: "omit"
      });

      const data = await response.json().catch(() => null);


      // ======================================
      // HANDLE RATE LIMITING
      // ======================================

      if (response.status === 429) {
        throw new Error(
          "Too many requests. Please try again in a minute."
        );
      }


      // ======================================
      // VALIDATE API RESPONSE
      // ======================================

      if (
        !response.ok ||
        !data?.success ||
        typeof data.answer !== "string" ||
        !data.answer.trim()
      ) {
        throw new Error(
          "The assistant is temporarily unavailable. Please try again later."
        );
      }


      // ======================================
      // DISPLAY QUESTION AND ANSWER
      // ======================================

      appendMessage("You", question, true);

      const answer = data.answer.trim();

      const assistantMessage = appendMessage(
        "AI portfolio assistant",
        answer
      );


      // ======================================
      // DISPLAY ONLY CITED SOURCES
      // ======================================

      appendSources(
        assistantMessage,
        data.sources,
        answer
      );


      // Clear input
      input.value = "";

      status.textContent =
        data.finish_reason === "length"
          ? "Answer reached the generation limit. Try a more focused question."
          : "";

    } catch (error) {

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
