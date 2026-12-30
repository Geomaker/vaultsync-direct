import * as obsidian from "obsidian";
var yandexRequest = async (request) => {
  const response = await obsidian.requestUrl({ ...request, throw: false });
  let json;
  try {
    json = response.json;
  } catch {
    json = void 0;
  }
  return { status: response.status, json };
};

var yandexDiskTransport = async (request) => {
  try {
    const response = await obsidian.requestUrl({ ...request, throw: false });
    let json;
    try {
      json = response.json;
    } catch {
    }
    return { status: response.status, json, body: response.arrayBuffer, retryAfter: Number(response.headers?.["retry-after"]) || 0 };
  } catch {
    throw new Error("Yandex network request failed.");
  }
};

var webdavTransport = async (request) => {
  const response = await obsidian.requestUrl({ ...request, throw: false });
  const headers = Object.fromEntries(Object.entries(response.headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
  return { status: response.status, headers, body: response.arrayBuffer, retryAfter: Number(headers["retry-after"]) || 0 };
};
var dropboxTransport = async (request) => {
  const response = await obsidian.requestUrl({ ...request, throw: false });
  const headers = Object.fromEntries(Object.entries(response.headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
  let json;
  try {
    json = response.json;
  } catch {
  }
  return { status: response.status, headers, json, body: response.arrayBuffer, retryAfter: Number(headers["retry-after"]) || 0 };
};
export { dropboxTransport, webdavTransport, yandexRequest, yandexDiskTransport };
