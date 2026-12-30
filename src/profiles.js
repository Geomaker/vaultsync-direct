/* Built-in and user-made interval profiles. */
import { profileSchedule } from "./scheduler.js";
const KEYS = ["editDelayMs", "pollIntervalMs", "fullIntervalMs"];
const pick = (schedule) => Object.fromEntries(KEYS.map((k) => [k, schedule[k]]));
const current = (settings) => settings.profiles.find((x) => x.id === settings.schedule.custom);
const selected = (settings) => current(settings) ? "custom:" + settings.schedule.custom : settings.schedule.profile;
/** choice: "automatic" | "economy" | "manual" | "custom:<id>". */
function scheduleFor(settings, choice, mobile) {
  const own = choice.startsWith("custom:") && settings.profiles.find((x) => x.id === choice.slice(7));
  if (own) return { ...profileSchedule("automatic", mobile), ...own.values, custom: own.id };
  return profileSchedule(choice.startsWith("custom:") ? "automatic" : choice, mobile);
}
/** A new profile keeps the values it was created with for "reset". */
function createProfile(settings, name, mobile) {
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const values = pick(settings.schedule);
  settings.profiles.push({ id, name, values, initial: { ...values } });
  settings.schedule = scheduleFor(settings, "custom:" + id, mobile);
}
function resetProfile(settings, mobile) {
  const own = current(settings);
  if (own) own.values = { ...own.initial };
  settings.schedule = scheduleFor(settings, selected(settings), mobile);
}
function deleteProfile(settings, mobile) {
  const own = current(settings);
  if (!own) return;
  settings.profiles = settings.profiles.filter((x) => x !== own);
  settings.schedule = scheduleFor(settings, "automatic", mobile);
}
function setInterval_(settings, key, value) {
  settings.schedule[key] = value;
  const own = current(settings);
  if (own) own.values[key] = value;
}
const validValues = (v) => !!v && KEYS.every((k) => Number.isFinite(v[k]) && v[k] >= 1e3);
const validProfile = (x) => !!x && typeof x.id === "string" && typeof x.name === "string" && validValues(x.values) && validValues(x.initial);
export { current, selected, scheduleFor, createProfile, resetProfile, deleteProfile, setInterval_, validProfile };
