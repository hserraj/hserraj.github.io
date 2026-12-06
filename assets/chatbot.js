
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
  body.textContent = content;
} else {
  body.className = "chat-answer";

  if (window.marked && window.DOMPurify) {
    body.innerHTML = DOMPurify.sanitize(
      marked.parse(content),
      {
        USE_PROFILES: { html: true },
        FORBID_TAGS: ["img", "form", "iframe", "style"]
      }
    );
  } else {
    body.textContent = content;
  }
}


    article.append(heading, body);
    log.append(article);

    while (log.children.length > 12) {
      log.firstElementChild.remove();
    }

    log.scrollTop = log.scrollHeight;

    return article;
  }


  // ==========================================
  // DISPLAY CLICKABLE RAG SOURCES
  // ==========================================

  function appendSources(article, sources) {
    if (!Array.isArray(sources) || !sources.length) {
      return;
    }

    const sourceBox = document.createElement("div");
    sourceBox.className = "chat-sources";

    const label = document.createElement("strong");
    label.textContent = "Retrieved sources";

    sourceBox.append(label);

    const seenUrls = new Set();

    for (const source of sources) {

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


      // Handle rate limiting
      if (response.status === 429) {
        throw new Error(
          "Too many requests. Please try again in a minute."
        );
      }


      // Validate API response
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


      // Display the user's question
      appendMessage("You", question, true);


      // Display the AI-generated answer
      const assistantMessage = appendMessage(
        "AI portfolio assistant",
        data.answer.trim()
      );


      // Display clickable retrieved sources
      appendSources(
        assistantMessage,
        data.sources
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
