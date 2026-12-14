'use strict';

const storageKey = 'driving-practice-planner-v1';
const zone = 'Europe/Moscow';
const day = 24 * 60 * 60 * 1000;
const format = new Intl.DateTimeFormat('ru-RU', {
  timeZone: zone, weekday: 'long', day: 'numeric', month: 'long',
  year: 'numeric', hour: '2-digit', minute: '2-digit'
});
const dateFormat = new Intl.DateTimeFormat('ru-RU', {
  timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric'
});
const monthFormat = new Intl.DateTimeFormat('ru-RU', {
  timeZone: 'UTC', month: 'long', year: 'numeric'
});
const moscowDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit'
});
const defaultDuration = 60;
const states = { pending: 'Ждёт подтверждения', confirmed: 'Подтверждено', cancelled: 'Отменено' };
const attendanceStates = { attended: 'Посетил', missed: 'Пропустил' };
const form = document.querySelector('#lesson-form');
const date = document.querySelector('#date');
const time = document.querySelector('#time');
const duration = document.querySelector('#duration');
const repeatOptions = document.querySelector('#repeat-options');
const frequency = document.querySelector('#frequency');
const repeatCount = document.querySelector('#repeat-count');
const repeatCountLabel = document.querySelector('#repeat-count-label');
const add = document.querySelector('#add');
const title = document.querySelector('#form-title');
const save = document.querySelector('#save');
const closeForm = document.querySelector('#close-form');
const schedule = document.querySelector('#schedule');
const completedLessons = document.querySelector('#completed-lessons');
const reminders = document.querySelector('#reminders');
const reminderList = document.querySelector('#reminder-list');
let refreshTimer;
const message = document.querySelector('#message');
const calendar = document.querySelector('#calendar');
const monthTitle = document.querySelector('#schedule-title');
const selectedTitle = document.querySelector('#selected-title');
let editing = null;
let lessons = [];
let readable = true;
let selected = todayInMoscow();

function todayInMoscow() {
  return moscowDate.format(Date.now());
}

function validDuration(value) {
  return Number.isInteger(value) && value >= 1 && value <= 1440;
}

function validStart(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return false;
  const iso = new Date(value + ':00Z');
  return Number.isFinite(iso.getTime()) && iso.toISOString().slice(0, 16) === value;
}

function normalizeSlot(slot) {
  const { start, duration = defaultDuration } = typeof slot === 'string' ? { start: slot } : slot;
  if (!validStart(start) || !validDuration(duration)) throw new Error('Invalid lesson time');
  return { start, duration };
}

function normalizeLesson(lesson) {
  if (typeof lesson.id !== 'string' || !lesson.id || !Object.hasOwn(states, lesson.status)
    || !Array.isArray(lesson.history)) throw new Error('Invalid lesson');
  if (lesson.attendance != null && !Object.hasOwn(attendanceStates, lesson.attendance)) {
    throw new Error('Invalid attendance');
  }
  return { ...lesson, ...normalizeSlot(lesson), history: lesson.history.map(normalizeSlot) };
}

function read() {
  try {
    const stored = JSON.parse(localStorage.getItem(storageKey) ?? '[]');
    if (!Array.isArray(stored)) throw new Error('Invalid schedule');
    const parsed = stored.map(normalizeLesson);
    if (new Set(parsed.map(({ id }) => id)).size !== parsed.length) throw new Error('Duplicate lesson');
    lessons = parsed;
    readable = true;
    add.disabled = save.disabled = false;
    return true;
  } catch {
    readable = false;
    add.disabled = save.disabled = true;
    message.textContent = 'Не удалось открыть расписание из хранилища браузера.';
    return false;
  }
}

function update(change) {
  if (!read()) return false;
  try {
    const next = change(lessons);
    if (next === null) return false;
    localStorage.setItem(storageKey, JSON.stringify(next));
    lessons = next;
    return true;
  } catch {
    message.textContent = 'Не удалось сохранить изменения в браузере.';
    return false;
  }
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  return node;
}

function button(text, action) {
  const node = element('button', text);
  node.type = 'button';
  node.addEventListener('click', action);
  return node;
}

function display(start) {
  return format.format(new Date(start + ':00+03:00'));
}

function startMillis(start) {
  return Date.parse(start + ':00+03:00');
}

function endMillis(lesson) {
  return startMillis(lesson.start) + lesson.duration * 60_000;
}

function revise(id, change) {
  return update((items) => {
    const current = items.find((item) => item.id === id);
    if (!current || current.status === 'cancelled' || startMillis(current.start) <= Date.now()) {
      message.textContent = 'Занятие уже началось, отменено или недоступно.';
      return null;
    }
    const revised = change(current, items);
    return revised === null ? null : items.map((item) => item.id === id ? revised : item);
  });
}

function endEdit() {
  editing = null;
  form.reset();
  date.disabled = time.disabled = false;
  title.textContent = 'Занятие';
  form.hidden = true;
  add.hidden = false;
}

function openForm(start, durationMinutes) {
  [date.value, time.value] = start.split('T');
  duration.value = durationMinutes;
  repeatOptions.hidden = editing !== null;
  renderRepeatOptions();
  message.textContent = '';
  add.hidden = true;
  form.hidden = false;
  date.focus();
}

function renderRepeatOptions() {
  const repeating = !repeatOptions.hidden && frequency.value === 'weekly';
  repeatCountLabel.hidden = !repeating;
  repeatCount.disabled = !repeating;
}

function addLessons(start, durationMinutes) {
  const count = repeatCount.disabled ? 1 : repeatCount.valueAsNumber;
  if (!repeatCount.disabled && (!Number.isInteger(count) || count < 2 || count > 52)) {
    message.textContent = 'Укажите от 2 до 52 занятий.';
    return 0;
  }

  // Step through the Moscow wall-clock dates without using the browser's time zone.
  const first = Date.parse(start + ':00Z');
  const starts = Array.from({ length: count }, (_, index) =>
    new Date(first + index * 7 * day).toISOString().slice(0, 16));
  if (!starts.every(validStart)) {
    message.textContent = 'Последнее занятие выходит за пределы допустимых дат.';
    return 0;
  }

  const saved = update((items) => {
    const occupied = new Set(items.filter((lesson) => lesson.status !== 'cancelled').map((lesson) => lesson.start));
    const conflict = starts.find((time) => occupied.has(time));
    if (conflict) {
      message.textContent = 'На ' + display(conflict) + ' (МСК) уже запланировано занятие.';
      return null;
    }
    const additions = starts.map((start) => ({
      id: crypto.randomUUID(), start, duration: durationMinutes, status: 'pending', history: []
    }));
    return [...items, ...additions];
  });
  return saved ? count : 0;
}

function changeStatus(lesson, status) {
  if (status === 'cancelled' && !window.confirm('Отменить занятие?')) return;
  if (!revise(lesson.id, (item) => ({ ...item, status }))) return;
  if (editing?.id === lesson.id) endEdit();
  message.textContent = status === 'confirmed'
    ? 'Занятие подтверждено.'
    : 'Занятие отменено.';
  render();
}

function edit(lesson, durationOnly = false) {
  if (startMillis(lesson.start) <= Date.now()) {
    render();
    return;
  }
  editing = { ...lesson, durationOnly };
  date.disabled = time.disabled = durationOnly;
  title.textContent = durationOnly ? 'Исправление длительности' : 'Перенос занятия';
  save.textContent = durationOnly ? 'Сохранить длительность' : 'Сохранить перенос';
  openForm(lesson.start, lesson.duration);
}

function moveMonth(offset) {
  const first = new Date(selected.slice(0, 7) + '-01');
  first.setUTCMonth(first.getUTCMonth() + offset);
  selected = first.toISOString().slice(0, 10);
  render();
}

function distinctSlots() {
  const slots = new Map();
  const priority = { cancelled: 0, pending: 1, confirmed: 2 };
  for (const lesson of lessons) {
    const existing = slots.get(lesson.start);
    if (!existing || priority[lesson.status] > priority[existing.status]) slots.set(lesson.start, lesson);
  }
  return [...slots.values()];
}

function renderCalendar(slots) {
  const today = todayInMoscow();
  const month = selected.slice(0, 7);
  const first = new Date(month + '-01');
  const cursor = new Date(first);
  const counts = new Map();
  if (readable) {
    for (const { start } of slots) {
      const key = start.slice(0, 10);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  monthTitle.textContent = monthFormat.format(first);
  selectedTitle.textContent = dateFormat.format(new Date(selected));
  const days = document.createDocumentFragment();
  const leading = (first.getUTCDay() + 6) % 7;
  for (let i = 0; i < leading; i++) days.append(element('span', ''));
  while (cursor.getUTCMonth() === first.getUTCMonth()) {
    const key = cursor.toISOString().slice(0, 10);
    const count = counts.get(key) ?? 0;
    const cell = button(String(cursor.getUTCDate()), () => {
      selected = key;
      render();
      calendar.querySelector('[aria-pressed="true"]').focus();
    });
    cell.dataset.date = key;
    cell.setAttribute('aria-label', dateFormat.format(cursor) + (count ? ', занятий: ' + count : ''));
    cell.setAttribute('aria-pressed', String(key === selected));
    if (key === today) cell.setAttribute('aria-current', 'date');
    if (count) cell.append(element('span', String(count), 'day-count'));
    days.append(cell);
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  calendar.replaceChildren(days);
}

function lessonActions(lesson) {
  const actions = element('div', '', 'actions');
  if (lesson.status === 'pending') {
    const confirm = button('Подтвердить', () => changeStatus(lesson, 'confirmed'));
    confirm.className = 'primary';
    actions.append(confirm);
  }
  actions.append(button('Перенести', () => edit(lesson)));
  actions.append(button('Отменить занятие', () => changeStatus(lesson, 'cancelled')));
  actions.append(button('Исправить длительность', () => edit(lesson, true)));
  return actions;
}

function renderReminders(slots, now) {
  const due = slots.filter((lesson) => {
    const remaining = startMillis(lesson.start) - now;
    return lesson.status === 'pending' && remaining > 0 && remaining <= day;
  }).sort((a, b) => a.start.localeCompare(b.start));
  reminderList.replaceChildren();
  reminders.hidden = !due.length;
  for (const lesson of due) {
    const card = element('article', '', 'reminder');
    card.append(element('h3', display(lesson.start) + ' (МСК). Занятие состоится?'), lessonActions(lesson));
    reminderList.append(card);
  }
}

function refreshAtNextBoundary(slots, now) {
  clearTimeout(refreshTimer);
  let delay = Infinity;
  for (const lesson of slots) {
    const remaining = startMillis(lesson.start) - now;
    const untilEnd = endMillis(lesson) - now;
    if (untilEnd > 0) delay = Math.min(delay, untilEnd);
    if (lesson.status === 'cancelled' || remaining <= 0) continue;
    const untilChange = lesson.status === 'pending' && remaining > day ? remaining - day : remaining;
    delay = Math.min(delay, untilChange);
  }
  if (Number.isFinite(delay)) refreshTimer = setTimeout(render, Math.min(delay, day));
}

function setAttendance(lesson, attendance) {
  if (!update((items) => {
    const current = items.find((item) => item.id === lesson.id);
    if (!current || current.status === 'cancelled' || endMillis(current) > Date.now()) return null;
    return items.map((item) => item.id === current.id ? { ...item, attendance } : item);
  })) return;
  render();
}

function attendanceActions(lesson) {
  const details = element('details', '');
  const actions = element('div', '', 'actions');
  for (const [value, label] of Object.entries(attendanceStates)) {
    actions.append(button(label, () => setAttendance(lesson, value)));
  }
  if (lesson.attendance) actions.append(button('Снять отметку', () => setAttendance(lesson, null)));
  details.append(element('summary', lesson.attendance ? 'Изменить отметку' : 'Отметить посещение'), actions);
  return details;
}

function lessonCard(lesson, now) {
  const cancelled = lesson.status === 'cancelled';
  const started = startMillis(lesson.start) <= now;
  const ended = endMillis(lesson) <= now;
  let state = states[lesson.status];
  if (!cancelled && started) state = ended
    ? 'Завершилось · ' + (attendanceStates[lesson.attendance] ?? 'посещение не отмечено')
    : 'Идёт по расписанию';

  const card = element('article', '', 'lesson ' + lesson.status);
  const heading = element('div', '', 'lesson-head');
  const start = element('time', display(lesson.start) + ' (МСК)');
  start.dateTime = lesson.start + ':00+03:00';
  const headingText = element('h3', '');
  headingText.append(start);
  heading.append(headingText, element('span', state, 'state'));
  card.append(heading, element('p', lesson.duration + ' мин', 'lesson-duration'));

  if (!cancelled && !started) card.append(lessonActions(lesson));
  if (!cancelled && ended) {
    card.append(element('p', lesson.status === 'confirmed' ? 'Было подтверждено' : 'Подтверждения не было'));
    card.append(attendanceActions(lesson));
  }
  if (lesson.history.length) {
    const history = element('details', '');
    const list = element('ul', '');
    for (const previous of lesson.history.toReversed()) {
      list.append(element('li', display(previous.start) + ' (МСК), ' + previous.duration + ' мин'));
    }
    history.append(element('summary', 'Прежние даты и время'), list);
    card.append(history);
  }
  return card;
}

function render() {
  const slots = readable ? distinctSlots() : [];
  const now = Date.now();
  renderReminders(slots, now);
  refreshAtNextBoundary(slots, now);
  renderCalendar(slots);
  schedule.replaceChildren();
  completedLessons.replaceChildren();
  if (!readable) return;
  const visible = slots.filter(({ start }) => start.slice(0, 10) === selected)
    .sort((a, b) => a.start.localeCompare(b.start));
  if (!visible.length) schedule.append(element('p', 'На этот день занятий нет', 'empty'));
  for (const lesson of visible) schedule.append(lessonCard(lesson, now));
  const completed = slots.filter((lesson) => endMillis(lesson) <= now)
    .sort((a, b) => b.start.localeCompare(a.start));
  if (!completed.length) completedLessons.append(element('p', 'Завершившихся занятий пока нет.'));
  for (const lesson of completed) completedLessons.append(lessonCard(lesson, now));
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  if (form.hidden) return;
  const start = date.value + 'T' + time.value;
  const durationMinutes = duration.valueAsNumber;
  if (!validStart(start) || !(startMillis(start) > Date.now())) {
    message.textContent = 'Укажите будущие дату и время по Москве.';
    return;
  }
  if (!validDuration(durationMinutes)) {
    message.textContent = 'Укажите целую длительность от 1 до 1440 минут.';
    return;
  }

  const edited = editing;
  let added = 0;
  if (edited) {
    if (!edited.durationOnly && edited.start === start) {
      message.textContent = 'Укажите новую дату или время.';
      return;
    }
    if (!revise(edited.id, (item, items) => {
      if (item.start !== edited.start || item.duration !== edited.duration) {
        message.textContent = 'Занятие уже изменилось. Откройте форму заново.';
        return null;
      }
      if (edited.durationOnly) return { ...item, duration: durationMinutes };
      if (items.some((other) => other.id !== item.id && other.status !== 'cancelled' && other.start === start)) {
        message.textContent = 'На это время уже запланировано занятие.';
        return null;
      }
      return {
        ...item, start, duration: durationMinutes, status: 'pending',
        history: [...item.history, { start: item.start, duration: item.duration }]
      };
    })) return;
  } else {
    added = addLessons(start, durationMinutes);
    if (!added) return;
  }

  endEdit();
  selected = start.slice(0, 10);
  message.textContent = edited
    ? (edited.durationOnly ? 'Новое время окончания: ' + format.format(endMillis({ start, duration: durationMinutes })) + ' (МСК).' : 'Перенос сохранён.')
    : added === 1
      ? 'Занятие добавлено.'
      : 'Занятий добавлено: ' + added + '.';
  render();
  add.focus();
});

add.addEventListener('click', () => {
  title.textContent = 'Новое занятие';
  save.textContent = 'Сохранить занятие';
  openForm(selected + 'T', defaultDuration);
});
frequency.addEventListener('change', renderRepeatOptions);
closeForm.addEventListener('click', () => {
  endEdit();
  message.textContent = '';
  add.focus();
});
document.querySelector('#previous-month').addEventListener('click', () => moveMonth(-1));
document.querySelector('#next-month').addEventListener('click', () => moveMonth(1));
document.querySelector('#today').addEventListener('click', () => {
  selected = todayInMoscow();
  render();
});
window.addEventListener('storage', (event) => {
  if (event.key === storageKey || event.key === null) {
    read();
    render();
  }
});

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) render();
});

read();
render();
