/*
 * Browser sign-in shared by all clouds: authorization code with PKCE, so no client
 * secret is stored. provider: { name, clientId, authorizeUrl, tokenUrl }.
 */
function base64url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
const randomString = () => base64url(crypto.getRandomValues(new Uint8Array(32)));
async function createAuthorization(provider, redirectUri, params = {}) {
  if (!provider.clientId?.trim() || !redirectUri) throw new Error(provider.name + " OAuth application is not configured.");
  const verifier = randomString(), state = randomString();
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const query = new URLSearchParams({
    response_type: "code",
    client_id: provider.clientId,
    ...params,
    redirect_uri: redirectUri,
    state,
    code_challenge: base64url(new Uint8Array(digest)),
    code_challenge_method: "S256"
  });
  return { url: `${provider.authorizeUrl}?${query}`, attempt: { state, verifier, redirectUri, createdAt: Date.now() } };
}
function parseTokens(provider, data) {
  if (!data || typeof data.access_token !== "string" || !data.access_token || !Number.isFinite(data.expires_in) || data.expires_in <= 0)
    throw new Error("Invalid " + provider.name + " token response.");
  return {
    accessToken: data.access_token,
    refreshToken: typeof data.refresh_token === "string" ? data.refresh_token : void 0,
    expiresAt: Date.now() + data.expires_in * 1e3
  };
}
async function tokenRequest(request, provider, fields) {
  let response;
  try {
    response = await request({
      url: provider.tokenUrl,
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: provider.clientId, ...fields }).toString()
    });
  } catch {
    throw new Error("Could not contact " + provider.name + " OAuth.");
  }
  if (response.status !== 200) throw new Error(`${provider.name} OAuth failed (HTTP ${response.status}).`);
  return parseTokens(provider, response.json);
}
async function exchangeCode(request, provider, attempt, code, state) {
  if (!code || !state || state !== attempt.state || Date.now() - attempt.createdAt > 10 * 6e4)
    throw new Error("Invalid or expired " + provider.name + " authorization callback.");
  return tokenRequest(request, provider, { grant_type: "authorization_code", redirect_uri: attempt.redirectUri, code, code_verifier: attempt.verifier });
}
async function refreshTokens(request, provider, refreshToken) {
  const tokens = await tokenRequest(request, provider, { grant_type: "refresh_token", refresh_token: refreshToken });
  return { ...tokens, refreshToken: tokens.refreshToken ?? refreshToken };
}
export { base64url, randomString, createAuthorization, parseTokens, exchangeCode, refreshTokens };
