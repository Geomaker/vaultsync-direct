/*
 * Registry of clouds. A new one is a module here with the same fields, a store
 * (see storage.js) and a fake server in test/contract.js.
 */
import { yandex } from "./yandex.js";
import { webdav } from "./webdav.js";
import { dropbox } from "./dropbox.js";
const CLOUDS = { yandex, webdav, dropbox };
const cloudOf = (settings) => CLOUDS[settings.cloud] || yandex;
const cloudTitle = (cloud, testWord) => cloud.test ? cloud.title + " (" + testWord + ")" : cloud.title;
export { CLOUDS, cloudOf, cloudTitle };
