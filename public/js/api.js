// Talks to the server. Failures throw an Error with the server's `code`,
// `hint` and `details` on it.

const OFFLINE = { code: 'offline', message: "Media Downloader isn't running.", hint: 'Open the app again, then reload this page.' };

const failure = (info) => Object.assign(new Error(info.message), info);

async function request(method, path, body, signal) {
  const init = { method, signal };
  if (method !== 'GET') Object.assign(init, { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) });

  let res;
  try {
    res = await fetch(path, init);
  } catch {
    signal?.throwIfAborted();
    throw failure(OFFLINE);
  }
  if (res.status === 204) return null;
  const data = await res.json().catch(() => null);
  if (!res.ok) throw failure(data?.error ?? { message: `Request failed (${res.status}).` });
  return data;
}

export const api = {
  get: (path) => request('GET', path),
  post: (path, body, signal) => request('POST', path, body, signal),
  put: (path, body) => request('PUT', path, body),
  delete: (path) => request('DELETE', path),
};
