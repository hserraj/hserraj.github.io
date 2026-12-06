
(() => {
  "use strict";

  const API =
    "https://portfolio-assistant.hserraj75.workers.dev/chat";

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

  function appendMessage(label, content, user = false) {
    const article = document.createElement("article");

    article.className =
      "chat-message" + (user ? " user" : "");

    const heading = document.createElement("strong");
    heading.textContent = label;

    const body = document.createElement("p");
    body.textContent = content;

    article.append(heading, body);
    log.append(article);

    while (log.children.length > 12) {
      log.firstElementChild.remove();
    }

    log.scrollTop = log.scrollHeight;
  }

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

      if (response.status === 429) {
        throw new Error(
          "Too many requests. Please try again in a minute."
        );
      }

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

      appendMessage("You", question, true);
      appendMessage(
        "AI portfolio assistant",
        data.answer.trim()
      );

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

  send.disabled = false;

  suggestions.forEach(button => {
    button.disabled = false;
  });
})();
