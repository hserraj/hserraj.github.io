(() => {
  "use strict";
  const API = "https://portfolio-assistant.hserraj75.workers.dev/chat";
  const SITE_KEY = "0x4AAAAAAGi_Wlml57UXUSoW";
  const form = document.getElementById("portfolio-chat-form");
  if (!form) return;
  const input = document.getElementById("chat-question");
  const send = document.getElementById("chat-send");
  const log = document.getElementById("chat-log");
  const status = document.getElementById("chat-status");
  const verification = document.getElementById("chat-verification");
  const suggestions = [...document.querySelectorAll(".chat-suggestions button")];
  let busy = false;
  let widget = null;
  let loader;

  function loadTurnstile() {
    if (loader) return loader;
    loader = new Promise((resolve, reject) => {
      let script;
      const timer = setTimeout(() => {
        script?.remove();
        reject(new Error("Verification could not load. Please try again."));
      }, 15000);
      function ready() {
        if (!window.turnstile) {
          clearTimeout(timer);
          script?.remove();
          reject(new Error("Verification is unavailable."));
          return;
        }
        window.turnstile.ready(() => {
          clearTimeout(timer);
          resolve(window.turnstile);
        });
      }
      if (window.turnstile) { ready(); return; }
      script = document.createElement("script");
      script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
      script.async = true;
      script.onload = ready;
      script.onerror = () => {
        clearTimeout(timer);
        script.remove();
        reject(new Error("Verification could not load. Check your connection or browser settings."));
      };
      document.head.appendChild(script);
    }).catch(error => {
      loader = undefined;
      throw error;
    });
    return loader;
  }

  function removeWidget() {
    if (widget !== null && window.turnstile) {
      try { window.turnstile.remove(widget); }
      catch { verification.replaceChildren(); }
      widget = null;
    }
  }

  async function getToken() {
    const turnstile = await loadTurnstile();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => finish(null, "Verification timed out. Please try again."), 120000);
      function finish(token, message) {
        clearTimeout(timer);
        if (token) resolve(token);
        else reject(new Error(message));
      }
      try {
        widget = turnstile.render(verification, {
          sitekey: SITE_KEY,
          action: "chat",
          appearance: "interaction-only",
          size: "flexible",
          theme: "light",
          retry: "never",
          callback: token => finish(token),
          "error-callback": () => { finish(null, "Verification failed. Please try again."); return true; },
          "expired-callback": () => finish(null, "Verification expired. Please try again."),
          "timeout-callback": () => finish(null, "Verification timed out. Please try again.")
        });
        if (widget == null) finish(null, "Verification could not start.");
      } catch {
        finish(null, "Verification could not start.");
      }
    });
  }

  function appendMessage(label, content, user = false) {
    const article = document.createElement("article");
    article.className = "chat-message" + (user ? " user" : "");
    const heading = document.createElement("strong");
    heading.textContent = label;
    const body = document.createElement("p");
    // Model output is untrusted: render as text, never raw HTML.
    body.textContent = content;
    article.append(heading, body);
    log.append(article);
    while (log.children.length > 12) log.firstElementChild.remove();
    log.scrollTop = log.scrollHeight;
  }

  async function submit(event) {
    event.preventDefault();
    const question = input.value.trim();
    if (busy || !question || question.length > 2000) return;
    busy = true;
    send.disabled = true;
    input.readOnly = true;
    suggestions.forEach(button => { button.disabled = true; });
    status.textContent = "Verifying your request…";
    let timer;
    try {
      const turnstileToken = await getToken();
      status.textContent = "Generating an answer…";
      const controller = new AbortController();
      timer = setTimeout(() => controller.abort(), 90000);
      const response = await fetch(API, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question, turnstileToken }),
        signal: controller.signal,
        credentials: "omit"
      });
      const data = await response.json().catch(() => null);
      if (response.status === 429) throw new Error("Too many requests. Please try again in a minute.");
      if (response.status === 403) throw new Error("Verification was rejected. Please try again.");
      if (!response.ok || !data?.success || typeof data.answer !== "string" || !data.answer.trim()) {
        throw new Error("The assistant is temporarily unavailable. Please try again later.");
      }
      appendMessage("You", question, true);
      appendMessage("AI portfolio assistant", data.answer.trim());
      input.value = "";
      status.textContent = data.finish_reason === "length" ? "Answer reached the generation limit. Try a more focused question." : "";
    } catch (error) {
      status.textContent = error.name === "AbortError" ? "The request timed out. Please try again." : (error instanceof TypeError ? "Connection failed. Please try again." : error.message);
    } finally {
      clearTimeout(timer);
      removeWidget();
      busy = false;
      send.disabled = false;
      input.readOnly = false;
      suggestions.forEach(button => { button.disabled = false; });
    }
  }

  form.addEventListener("submit", submit);
  input.addEventListener("keydown", event => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      form.requestSubmit();
    }
  });
  suggestions.forEach(button => button.addEventListener("click", () => {
    input.value = button.textContent.trim();
    form.requestSubmit();
  }));
  send.disabled = false;
  suggestions.forEach(button => { button.disabled = false; });
})();
