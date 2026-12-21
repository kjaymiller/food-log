"use strict";

const $ = (id) => document.getElementById(id);

const elements = {
  datePicker: $("date-picker"),
  previousDay: $("previous-day"),
  nextDay: $("next-day"),
  todayButton: $("today-button"),
  dayLabel: $("day-label"),
  dayStatus: $("day-status"),
  entryCount: $("entry-count"),
  entriesList: $("entries-list"),
  entryTemplate: $("entry-template"),
  form: $("entry-form"),
  time: $("entry-time"),
  meal: $("entry-meal"),
  description: $("entry-description"),
  saveEntry: $("save-entry"),
  cancelEdit: $("cancel-edit"),
  formMessage: $("form-message"),
  reviewButton: $("review-button"),
  reviewMessage: $("review-message"),
  reviewPlaceholder: $("review-placeholder"),
  reviewResult: $("review-result"),
  suggestions: $("food-suggestions"),
};

const defaultFoodPlaceholder = elements.description.placeholder;

const state = {
  date: localDateString(),
  entries: [],
  review: null,
  reviewStale: false,
  editingId: null,
  loading: false,
  reviewing: false,
};

let loadSequence = 0;

function pad(number) {
  return String(number).padStart(2, "0");
}

function localDateString(date = new Date()) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function currentTime() {
  const now = new Date();
  return `${pad(now.getHours())}:${pad(now.getMinutes())}`;
}

function shiftDate(dateString, days) {
  const date = new Date(`${dateString}T12:00:00`);
  date.setDate(date.getDate() + days);
  return localDateString(date);
}

function formatDay(dateString) {
  const date = new Date(`${dateString}T12:00:00`);
  const today = localDateString();
  const formatted = date.toLocaleDateString(undefined, {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: date.getFullYear() !== new Date().getFullYear() ? "numeric" : undefined,
  });
  if (dateString === today) return `Today · ${formatted}`;
  if (dateString === shiftDate(today, -1)) return `Yesterday · ${formatted}`;
  return formatted;
}

function formatTime(time) {
  const date = new Date(`2000-01-01T${time}:00`);
  return date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

function formatTimestamp(timestamp) {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function inferredMeal() {
  const hour = new Date().getHours();
  if (hour < 11) return "breakfast";
  if (hour < 15) return "lunch";
  if (hour < 21) return "dinner";
  return "snack";
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function setMessage(node, message, type = "") {
  node.textContent = message;
  node.className = `${node === elements.formMessage ? "form-message" : "review-message"}${type ? ` ${type}` : ""}`;
}

async function api(path, { method = "GET", body } = {}) {
  const options = { method, headers: { Accept: "application/json" } };
  if (body !== undefined) {
    options.headers["Content-Type"] = "application/json";
    options.body = JSON.stringify(body);
  }
  const response = await fetch(path, options);
  let data;
  try {
    data = await response.json();
  } catch {
    throw new Error("The server returned an unexpected response.");
  }
  if (!response.ok) {
    throw new Error(data.error || `Request failed (${response.status}).`);
  }
  return data;
}

function verdictLabel(verdict) {
  return {
    good: "Good day",
    mixed: "Mixed day",
    needs_attention: "Room to improve",
  }[verdict] || "Reviewed";
}

function renderEntries() {
  elements.entriesList.replaceChildren();
  elements.entryCount.textContent = String(state.entries.length);

  if (state.entries.length === 0) {
    const empty = element("div", "empty-state");
    empty.append(
      element("span", "", "🍽️"),
      element("p", "", "Nothing logged for this day yet. Add your first meal or snack above."),
    );
    elements.entriesList.append(empty);
    return;
  }

  for (const entry of state.entries) {
    const fragment = elements.entryTemplate.content.cloneNode(true);
    const article = fragment.querySelector(".entry");
    article.dataset.entryId = String(entry.id);

    const time = fragment.querySelector(".entry-time");
    if (entry.all_day) {
      article.classList.add("all-day");
      time.dateTime = entry.date;
      time.textContent = "All day";
      fragment.querySelector(".entry-meal").textContent = "End-of-day recap";
    } else {
      time.dateTime = `${entry.date}T${entry.time}`;
      time.textContent = formatTime(entry.time);
      fragment.querySelector(".entry-meal").textContent = entry.meal;
    }
    fragment.querySelector(".entry-description").textContent = entry.description;

    fragment.querySelector(".edit-entry").addEventListener("click", () => startEditing(entry));
    fragment.querySelector(".delete-entry").addEventListener("click", () => deleteEntry(entry));
    elements.entriesList.append(fragment);
  }
}

function addReviewList(container, title, items) {
  if (!Array.isArray(items) || items.length === 0) return;
  const section = element("section", "review-section");
  section.append(element("h4", "", title));
  const list = element("ul");
  for (const item of items) list.append(element("li", "", item));
  section.append(list);
  container.append(section);
}

function renderReview() {
  const review = state.review;
  const hasEntries = state.entries.length > 0;

  elements.dayStatus.className = "status-badge";
  if (!hasEntries) {
    elements.dayStatus.classList.add("neutral");
    elements.dayStatus.textContent = "No entries";
  } else if (!review) {
    elements.dayStatus.classList.add("neutral");
    elements.dayStatus.textContent = "Not reviewed";
  } else {
    elements.dayStatus.classList.add(review.verdict);
    elements.dayStatus.textContent = `${verdictLabel(review.verdict)}${state.reviewStale ? " · log changed" : ""}`;
  }

  elements.reviewButton.disabled = !hasEntries || state.reviewing;
  elements.reviewButton.classList.toggle("loading", state.reviewing);
  elements.reviewButton.querySelector(".button-label").textContent = state.reviewing
    ? "Assessing & writing advice…"
    : review
      ? "Assess my day again"
      : "Assess my day";
  elements.reviewButton.querySelector(".button-arrow").textContent = state.reviewing ? "•••" : "→";

  elements.reviewResult.replaceChildren();
  if (!review) {
    elements.reviewResult.hidden = true;
    elements.reviewPlaceholder.hidden = false;
    return;
  }

  elements.reviewPlaceholder.hidden = true;
  elements.reviewResult.hidden = false;

  if (state.reviewStale) {
    elements.reviewResult.append(
      element(
        "div",
        "stale-banner",
        "Your food log changed after this review. Review again for an up-to-date take.",
      ),
    );
  }

  const badge = element(
    "span",
    `status-badge ${review.verdict}`,
    `Jev · ${verdictLabel(review.verdict)}`,
  );
  elements.reviewResult.append(
    badge,
    element("h3", "", review.headline),
    element("p", "review-summary", review.summary),
    element("p", "advice-kicker", "ADVICE FROM THE MODEL"),
  );

  addReviewList(elements.reviewResult, "What worked", review.wins);
  addReviewList(elements.reviewResult, "Worth noticing", review.watchouts);
  addReviewList(elements.reviewResult, "A realistic next step", review.next_steps);

  if (review.carb_note) {
    elements.reviewResult.append(
      element("p", "carb-note", `Carbohydrate pattern: ${review.carb_note}`),
    );
  }

  const reviewedAt = formatTimestamp(review.created_at);
  const decision = review.decision || {};
  const decisionModel = decision.model || "Jev";
  const adviceModel = review.advice_model || review.model || "AI model";
  const knowledgeName = decision.knowledge_name || "Good Plate nutrition guide";
  const knowledgeVersion = decision.knowledge_version
    ? ` v${decision.knowledge_version}`
    : "";
  elements.reviewResult.append(
    element(
      "p",
      "review-byline",
      `Decision: ${decisionModel} using ${knowledgeName}${knowledgeVersion} · ` +
        `Advice: ${adviceModel} · ` +
        `${review.entry_count} ${review.entry_count === 1 ? "entry" : "entries"}` +
        `${reviewedAt ? ` · ${reviewedAt}` : ""}`,
    ),
  );
}

function render() {
  elements.datePicker.value = state.date;
  elements.dayLabel.textContent = formatDay(state.date);
  renderEntries();
  renderReview();
}

async function loadDay() {
  const sequence = ++loadSequence;
  state.loading = true;
  elements.dayStatus.className = "status-badge neutral";
  elements.dayStatus.textContent = "Loading…";
  try {
    const data = await api(`/api/day?date=${encodeURIComponent(state.date)}`);
    if (sequence !== loadSequence) return;
    state.entries = data.entries;
    state.review = data.review;
    state.reviewStale = data.review_stale;
    render();
  } catch (error) {
    if (sequence !== loadSequence) return;
    state.entries = [];
    state.review = null;
    state.reviewStale = false;
    render();
    setMessage(elements.formMessage, error.message, "error");
  } finally {
    if (sequence === loadSequence) state.loading = false;
  }
}

function toggleMealMode() {
  const allDay = elements.meal.value === "all_day";
  elements.time.disabled = allDay;
  elements.time.required = !allDay;
  elements.description.placeholder = allDay
    ? "Breakfast: eggs and toast\nLunch: chicken salad\nSnack: apple and peanut butter\nDinner: salmon, broccoli, and rice"
    : defaultFoodPlaceholder;
}

function resetEditor() {
  state.editingId = null;
  elements.form.reset();
  elements.time.value = currentTime();
  elements.meal.value = inferredMeal();
  toggleMealMode();
  hideSuggestions();
  elements.saveEntry.innerHTML = '<span aria-hidden="true">＋</span> Add to my day';
  elements.cancelEdit.hidden = true;
}

function startEditing(entry) {
  state.editingId = entry.id;
  elements.time.value = entry.all_day ? currentTime() : entry.time;
  elements.meal.value = entry.all_day ? "all_day" : entry.meal;
  elements.description.value = entry.description;
  toggleMealMode();
  elements.saveEntry.textContent = "Save changes";
  elements.cancelEdit.hidden = false;
  setMessage(elements.formMessage, "Editing this entry. Save when you’re done.");
  elements.form.scrollIntoView({ behavior: "smooth", block: "center" });
  elements.description.focus({ preventScroll: true });
}

async function saveEntry(event) {
  event.preventDefault();
  const allDay = elements.meal.value === "all_day";
  const body = {
    date: state.date,
    all_day: allDay,
    time: allDay ? "00:00" : elements.time.value,
    meal: allDay ? "other" : elements.meal.value,
    description: elements.description.value,
  };
  const editing = state.editingId !== null;
  elements.saveEntry.disabled = true;
  setMessage(elements.formMessage, editing ? "Saving changes…" : "Adding to your day…");
  try {
    await api(editing ? `/api/entries/${state.editingId}` : "/api/entries", {
      method: editing ? "PATCH" : "POST",
      body,
    });
    suggest.cache.clear();
    resetEditor();
    await loadDay();
    setMessage(
      elements.formMessage,
      editing ? "Entry updated." : "Added. Your food log is saved.",
      "success",
    );
  } catch (error) {
    setMessage(elements.formMessage, error.message, "error");
  } finally {
    elements.saveEntry.disabled = false;
  }
}

async function deleteEntry(entry) {
  if (!window.confirm(`Remove “${entry.description.slice(0, 100)}” from this day?`)) return;
  try {
    await api(`/api/entries/${entry.id}`, { method: "DELETE" });
    suggest.cache.clear();
    if (state.editingId === entry.id) resetEditor();
    await loadDay();
    setMessage(elements.formMessage, "Entry removed.", "success");
  } catch (error) {
    setMessage(elements.formMessage, error.message, "error");
  }
}

async function reviewDay() {
  if (state.entries.length === 0 || state.reviewing) return;
  const reviewDate = state.date;
  state.reviewing = true;
  setMessage(elements.reviewMessage, "Jev is assessing your day; the model is writing advice…");
  renderReview();
  try {
    await api("/api/review", {
      method: "POST",
      body: { date: reviewDate },
    });
    if (state.date === reviewDate) {
      setMessage(elements.reviewMessage, "");
      await loadDay();
      elements.reviewResult.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  } catch (error) {
    if (state.date === reviewDate) {
      setMessage(elements.reviewMessage, error.message, "error");
    }
  } finally {
    state.reviewing = false;
    renderReview();
  }
}

function changeDate(date) {
  if (!date) return;
  state.date = date;
  resetEditor();
  setMessage(elements.formMessage, "");
  setMessage(elements.reviewMessage, "");
  loadDay();
}

// Search-as-you-type suggestions from foods logged before.
// Mirrors ITEM_PREFIX_RE in app.py: bullets, list numbers, meal labels, "and".
const ITEM_PREFIX_RE =
  /^(?:[-*\u2022\u00b7\u2013]+\s*|\d+[.)]\s+)?(?:(?:breakfast|brunch|lunch|dinner|supper|snacks?|dessert|drinks?|other)(?:\s*:\s*|\s+[-\u2013]\s+))?(?:and\s+|&\s*|\+\s*)?/i;
const MIN_QUERY_LENGTH = 2;

const suggest = {
  items: [],
  active: -1,
  start: 0,
  end: 0,
  timer: 0,
  controller: null,
  cache: new Map(),
};

// The food item being typed: text after the last comma, semicolon, or line
// break, minus any label. Returns null unless the caret ends that item.
function currentFragment() {
  const textarea = elements.description;
  if (textarea.selectionStart !== textarea.selectionEnd) return null;
  const caret = textarea.selectionStart;
  const before = textarea.value.slice(0, caret);
  const itemStart =
    Math.max(before.lastIndexOf("\n"), before.lastIndexOf(","), before.lastIndexOf(";")) + 1;
  const raw = before.slice(itemStart);
  const trimmed = raw.trimStart();
  const start = itemStart + (raw.length - trimmed.length) + trimmed.match(ITEM_PREFIX_RE)[0].length;
  const after = textarea.value.slice(caret).match(/^[^\n,;]*/)[0];
  if (after.trim()) return null;
  return { start, end: caret + after.length, query: textarea.value.slice(start, caret).trim() };
}

function hideSuggestions() {
  clearTimeout(suggest.timer);
  suggest.items = [];
  suggest.active = -1;
  elements.suggestions.hidden = true;
  elements.suggestions.replaceChildren();
  elements.description.setAttribute("aria-expanded", "false");
  elements.description.removeAttribute("aria-activedescendant");
}

function highlightMatch(text, query) {
  const wrapper = element("span");
  const lower = text.toLowerCase();
  const needle = query.toLowerCase();
  let index = lower.search(new RegExp(`(^|\\W)${needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
  if (index > 0 && /\W/.test(lower[index])) index += 1;
  if (index < 0) index = lower.indexOf(needle);
  if (index < 0) {
    wrapper.textContent = text;
    return wrapper;
  }
  wrapper.append(
    text.slice(0, index),
    element("mark", "", text.slice(index, index + needle.length)),
    text.slice(index + needle.length),
  );
  return wrapper;
}

function showSuggestions(fragment, items) {
  if (items.length === 0) {
    hideSuggestions();
    return;
  }
  suggest.items = items;
  suggest.active = -1;
  suggest.start = fragment.start;
  suggest.end = fragment.end;
  elements.suggestions.replaceChildren();
  items.forEach((item, index) => {
    const option = element("li");
    option.id = `food-suggestion-${index}`;
    option.setAttribute("role", "option");
    option.setAttribute("aria-selected", "false");
    option.append(
      highlightMatch(item.text, fragment.query),
      element("span", "suggestion-meta", `${item.count}×`),
    );
    // Keep focus in the textarea so the caret position survives the click.
    option.addEventListener("mousedown", (event) => event.preventDefault());
    option.addEventListener("click", () => acceptSuggestion(index));
    elements.suggestions.append(option);
  });
  elements.suggestions.hidden = false;
  elements.description.setAttribute("aria-expanded", "true");
  elements.description.removeAttribute("aria-activedescendant");
}

async function fetchSuggestions(query) {
  suggest.controller?.abort();
  const controller = new AbortController();
  suggest.controller = controller;
  try {
    const response = await fetch(`/api/foods?q=${encodeURIComponent(query)}`, {
      headers: { Accept: "application/json" },
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`Suggestions failed (${response.status})`);
    const { suggestions } = await response.json();
    suggest.cache.set(query.toLowerCase(), suggestions);
    // Show only if the user is still typing the same item.
    const fragment = currentFragment();
    if (
      controller === suggest.controller &&
      document.activeElement === elements.description &&
      fragment?.query === query
    ) {
      showSuggestions(fragment, suggestions);
    }
  } catch {
    if (controller === suggest.controller) hideSuggestions();
  }
}

function updateSuggestions() {
  clearTimeout(suggest.timer);
  const fragment = currentFragment();
  if (!fragment || fragment.query.length < MIN_QUERY_LENGTH) {
    hideSuggestions();
    return;
  }
  const cached = suggest.cache.get(fragment.query.toLowerCase());
  if (cached) {
    showSuggestions(fragment, cached);
    return;
  }
  suggest.timer = setTimeout(() => fetchSuggestions(fragment.query), 120);
}

function setActiveSuggestion(index) {
  suggest.active = index;
  elements.suggestions.querySelectorAll("li").forEach((option, position) => {
    option.setAttribute("aria-selected", String(position === index));
  });
  if (index < 0) {
    elements.description.removeAttribute("aria-activedescendant");
    return;
  }
  const option = $(`food-suggestion-${index}`);
  elements.description.setAttribute("aria-activedescendant", option.id);
  option.scrollIntoView({ block: "nearest" });
}

function acceptSuggestion(index) {
  const item = suggest.items[index];
  if (!item) return;
  const textarea = elements.description;
  const before = textarea.value.slice(0, suggest.start);
  const after = textarea.value.slice(suggest.end);
  // At the end of the text, add a separator so the next food can follow.
  const separator = after.length === 0 ? ", " : "";
  textarea.value = before + item.text + separator + after;
  const caret = before.length + item.text.length + separator.length;
  textarea.focus();
  textarea.setSelectionRange(caret, caret);
  hideSuggestions();
}

function handleSuggestionKeys(event) {
  if (elements.suggestions.hidden || event.isComposing) return;
  const count = suggest.items.length;
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    let next = suggest.active + (event.key === "ArrowDown" ? 1 : -1);
    if (next < -1) next = count - 1;
    if (next >= count) next = -1;
    setActiveSuggestion(next);
  } else if (event.key === "Enter" && !event.shiftKey && suggest.active >= 0) {
    // Plain Enter still adds a new line unless a suggestion is highlighted.
    event.preventDefault();
    acceptSuggestion(suggest.active);
  } else if (event.key === "Tab" && !event.shiftKey) {
    event.preventDefault();
    acceptSuggestion(Math.max(suggest.active, 0));
  } else if (event.key === "Escape") {
    event.preventDefault();
    hideSuggestions();
  }
}

elements.description.addEventListener("input", updateSuggestions);
elements.description.addEventListener("click", updateSuggestions);
elements.description.addEventListener("keydown", handleSuggestionKeys);
elements.description.addEventListener("blur", () => setTimeout(hideSuggestions, 100));

elements.form.addEventListener("submit", saveEntry);
elements.meal.addEventListener("change", toggleMealMode);
elements.cancelEdit.addEventListener("click", () => {
  resetEditor();
  setMessage(elements.formMessage, "");
});
elements.reviewButton.addEventListener("click", reviewDay);
elements.datePicker.addEventListener("change", () => changeDate(elements.datePicker.value));
elements.previousDay.addEventListener("click", () => changeDate(shiftDate(state.date, -1)));
elements.nextDay.addEventListener("click", () => changeDate(shiftDate(state.date, 1)));
elements.todayButton.addEventListener("click", () => changeDate(localDateString()));

resetEditor();
render();
loadDay();
